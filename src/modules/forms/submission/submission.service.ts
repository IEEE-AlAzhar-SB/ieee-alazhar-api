import { FormModel } from "../form/form.model.js";
import { SYSTEM_EMAIL_KEY } from "../form/form.types.js";
import { buildFormZodSchema } from "../form/form.schema.js";
import { SubmissionModel } from "./submission.model.js";
import { UploadIntentService } from "../../uploads/upload-intent.service.js";
import {
  ConflictError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from "../../../errors/app.error.js";

// -----------------------------------------------------------------------
// Helper: compute registrationKey from form's identityFields and submission data
// -----------------------------------------------------------------------

/**
 * Given a form's uniqueness.identityFields array and the validated submission data,
 * produce a canonical string key that uniquely identifies the composite identity.
 * e.g. if identityFields = ["_email", "childName", "track"],
 * the key = "_email_value|childName_value|track_value"
 * (pipe-separated; values are trimmed/lowercased where appropriate).
 */
function computeRegistrationKey(
  identityFields: string[],
  data: Record<string, unknown>,
): string {
  const keyParts: string[] = [];

  for (const fieldKey of identityFields) {
    const value = data[fieldKey];

    if (typeof value === "string") {
      // Normalise email fields to lower case + trim
      if (fieldKey === SYSTEM_EMAIL_KEY) {
        keyParts.push(value.toLowerCase().trim());
      } else {
        keyParts.push(value.trim());
      }
    } else if (Array.isArray(value)) {
      // For select/radio/checkbox fields, join selected option values
      const sorted = value
        .sort()
        .map((v) => (typeof v === "string" ? v.trim() : String(v)));
      keyParts.push(sorted.join(","));
    } else if (value !== undefined && value !== null) {
      keyParts.push(String(value).trim());
    } else {
      // Missing field — use empty string so the key still reflects "present but empty"
      keyParts.push("");
    }
  }

  return keyParts.join("|");
}

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: unknown }).code === 11000
  );
}

function getImagePublicId(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const publicId = (value as { publicId?: unknown }).publicId;
  return typeof publicId === "string" && publicId.length > 0 ? publicId : null;
}

// -----------------------------------------------------------------------
// Input types
// Will be replaced by Zod inferred types once form.schema.ts is built.
// -----------------------------------------------------------------------

export interface SubmitFormInput {
  data: Record<string, unknown>;
}

// -----------------------------------------------------------------------
// Submission flow
// -----------------------------------------------------------------------

async function submit(slug: string, input: SubmitFormInput) {
  // �� 1. Fetch form ������������������������������������������������������
  // Deliberately a direct DB read - NOT the Redis cache.
  // submit() needs a fresh document for the atomic capacity check and the
  // current status/time window. The public GET /forms/:slug route serves the
  // cached copy; this endpoint is rate-limited at the router layer instead.
  const form = await FormModel.findOne({ slug }).lean();
  if (!form) throw new NotFoundError("Form");

  // �� 2. Status check ����������������������������������������������������
  if (form.status !== "active") {
    const message =
      form.status === "closed"
        ? "Registration for this event is closed"
        : "This form is not currently accepting submissions";
    // 410 Gone is more accurate than 403 - the resource existed but is no longer available
    throw new GoneError(message);
  }

  // �� 3. Time window check �����������������������������������������������
  const now = new Date();

  if (form.opensAt && form.opensAt > now) {
    throw new ForbiddenError("Registration has not opened yet");
  }

  if (form.closesAt && form.closesAt < now) {
    throw new GoneError("The registration deadline has passed");
  }

  // �� 4. Validate submission body ����������������������������������������
  // The compiler walks form.fields and builds a Zod object schema at runtime.
  // Field-level error messages from field.errorMessages are surfaced in the
  // ZodError. It propagates to the global error handler, which normalizes it
  // to a 400 ValidationError. Unknown keys are rejected by .strict().
  const validatedData = buildFormZodSchema(form.fields).parse(input.data);

  // Collect image field references from the validated payload. The Zod schema
  // already enforces the strict image value shape for image-typed fields.
  const imageFieldRefs = form.fields
    .filter((field) => field.type === "image")
    .flatMap((field) => {
      const value = validatedData[field.key];
      if (value === undefined) return [];
      const publicId = getImagePublicId(value);
      if (!publicId) {
        throw new ValidationError(
          `Image field "${field.key}" is missing a valid publicId`,
        );
      }
      return [{ fieldKey: field.key, publicId }];
    });

  // �� 5. Atomic capacity check + increment �������������������������������
  // The $or handles both cases in one atomic operation:
  //
  //   submissionLimit: null   "{ submissionLimit: null }" branch always matches  unlimited
  //   submissionLimit: 100    "$expr: $lt" branch matches only if count < 100
  //
  // Why not branch in application code?
  // If you do (submissionLimit === null ? skip check : check), you lose atomicity
  // for the null path - two concurrent requests on the last slot both pass
  // and you get an over-count. The $or keeps both paths inside a single
  // findOneAndUpdate so MongoDB's document-level locking covers both.
  const capacityUpdated = await FormModel.findOneAndUpdate(
    {
      _id: form._id,
      $or: [
        { submissionLimit: null },
        { $expr: { $lt: ["$currentSubmissionCount", "$submissionLimit"] } },
      ],
    },
    { $inc: { currentSubmissionCount: 1 } },
    { returnDocument: "after" },
  );

  if (!capacityUpdated) {
    // submissionLimit: null always matches, so null here means we have a
    // numeric limit and $expr came back false - the event is full.
    throw new ConflictError("Registration is full");
  }

  // �� 6. Extract submitter email �����������������������������������������
  // SYSTEM_EMAIL_KEY (_email) is always present and required - the Zod
  // compiler guarantees it is a valid email string. This check is purely
  // defensive; the capacity rollback keeps the count accurate if it ever
  // fires.
  const rawEmail = validatedData[SYSTEM_EMAIL_KEY];

  if (typeof rawEmail !== "string" || rawEmail.trim().length === 0) {
    // We incremented the count for a submission we are about to reject.
    // Roll back before throwing so capacity stays accurate.
    await FormModel.findByIdAndUpdate(form._id, {
      $inc: { currentSubmissionCount: -1 },
    });
    throw new UnprocessableEntityError(
      "Submission is missing the required email field",
    );
  }

  const submitterEmail = rawEmail.toLowerCase().trim();

  // �� 7. Compute registrationKey from the form's uniqueness configuration.
  // The form may declare additional identity fields (e.g. childName, track)
  // beyond the base "_email". The registrationKey is a canonical string that
  // enables per-form composite uniqueness.
  const uniqueness = form.uniqueness?.identityFields;
  const identityFields: string[] = uniqueness ?? [SYSTEM_EMAIL_KEY];
  // Validate that all identityFields exist on this form's field definitions.
  const formFieldKeys = form.fields.map((f) => f.key);
  const invalidFields = identityFields.filter(
    (k) => k !== SYSTEM_EMAIL_KEY && !formFieldKeys.includes(k),
  );
  if (invalidFields.length > 0) {
    throw new ValidationError(
      `Unrecognized identity field(s): ${invalidFields.join(", ")}. ` +
        `Must be form field keys.`,
    );
  }
  const registrationKey = computeRegistrationKey(identityFields, validatedData);

  // �� 8. Write submission + attach image uploads ������������������������
  // We do NOT do a pre-check read for duplicate registrationKey here.
  // A pre-check has a race window: two requests pass the read, both attempt
  // to write, one fails the unique index. The index is the hard guarantee.
  // We catch the duplicate key error and handle it explicitly below.
  //
  // Image uploads are attached after the submission is created because
  // markAttached() requires a real submissionId and performs the atomic
  // conditional transition (confirmed -> attached, matching
  // purpose/formSlug/fieldKey, not already attached). This prevents accepting
  // arbitrary Cloudinary publicIds. If any attachment fails, we compensate:
  // release attachments made in this request, delete the just-created
  // submission, and roll back capacity. Assets are released back to
  // confirmed/unattached (never deleted here) so orphan TTL can clean them up.
  const attachedImageRefs: Array<{ fieldKey: string; publicId: string }> = [];
  let createdSubmissionId: string | null = null;

  try {
    const submission = await SubmissionModel.create({
      formId: form._id,
      formSlug: form.slug,
      submitterEmail,
      registrationKey,
      data: validatedData,
    });
    const submissionId = String(submission._id);
    createdSubmissionId = submissionId;

    for (const ref of imageFieldRefs) {
      const attached = await UploadIntentService.markAttached(ref.publicId, {
        formSlug: form.slug,
        fieldKey: ref.fieldKey,
        submissionId,
      });

      if (!attached) {
        throw new ConflictError(
          `Image upload for field "${ref.fieldKey}" is invalid, expired, or already used`,
        );
      }

      attachedImageRefs.push(ref);
    }

    return submission;
  } catch (err: unknown) {
    if (!createdSubmissionId) {
      // Submission was not created; only capacity rollback is needed.
      if (isDuplicateKeyError(err)) {
        await FormModel.findByIdAndUpdate(form._id, {
          $inc: { currentSubmissionCount: -1 },
        });

        // Build a clear message from the identity fields that caused the clash.
        const conflictingFields = identityFields
          .map((k) => {
            const v = validatedData[k];
            if (typeof v === "string") {
              return `${k}: ${v.toLowerCase().trim()}`;
            }
            if (Array.isArray(v)) {
              const sorted = v
                .sort()
                .map((vv: unknown) => (typeof vv === "string" ? vv.trim() : String(vv)));
              return `${k}: [${sorted.join(", ")}]`;
            }
            return `${k}: ${String(v)}`;
          })
          .join(", ");

        throw new ConflictError(
          `A submission with these identity fields already exists (${conflictingFields}). ` +
            `Each ${identityFields.length} ${identityFields.length > 1 ? "identity" : "identity"} ` +
            `combination (email + selected fields) must be unique per form.`,
        );
      }

      // Unknown error - roll back and rethrow for the global error handler.
      await FormModel.findByIdAndUpdate(form._id, {
        $inc: { currentSubmissionCount: -1 },
      });

      throw err;
    }

    // Submission was created but a post-create step (image attachment) failed.
    // Compensate in reverse order of side effects.
    for (const ref of attachedImageRefs) {
      try {
        await UploadIntentService.releaseAttachment(ref.publicId, {
          formSlug: form.slug,
          fieldKey: ref.fieldKey,
          submissionId: createdSubmissionId,
        });
      } catch (releaseErr) {
        console.error("[submissions.submit] failed to release image attachment", {
          formSlug: form.slug,
          fieldKey: ref.fieldKey,
          publicId: ref.publicId,
          submissionId: createdSubmissionId,
          err: releaseErr,
        });
      }
    }

    try {
      await SubmissionModel.deleteOne({ _id: createdSubmissionId });
    } catch (deleteErr) {
      console.error(
        "[submissions.submit] failed to delete submission after image attach failure",
        {
          formSlug: form.slug,
          submissionId: createdSubmissionId,
          err: deleteErr,
        },
      );
    }

    try {
      await FormModel.findByIdAndUpdate(form._id, {
        $inc: { currentSubmissionCount: -1 },
      });
    } catch (rollbackErr) {
      console.error(
        "[submissions.submit] failed to roll back capacity after image attach failure",
        {
          formSlug: form.slug,
          formId: String(form._id),
          err: rollbackErr,
        },
      );
    }

    throw err;
  }
}

// -----------------------------------------------------------------------
// Admin queries
// -----------------------------------------------------------------------

async function getSubmissionsByForm(
  slug: string,
  page: number = 1,
  limit: number = 50,
) {
  // 404 for unknown slugs instead of an empty list - consistent with export.
  const formExists = await FormModel.exists({ slug });
  if (!formExists) throw new NotFoundError("Form");

  const skip = (page - 1) * limit;

  const [submissions, total] = await Promise.all([
    // formSlug is denormalized on every submission and indexed,
    // so we can query by the URL slug without resolving the formId first.
    SubmissionModel.find({ formSlug: slug })
      .sort({ submittedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SubmissionModel.countDocuments({ formSlug: slug }),
  ]);

  return {
    submissions,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

// Returns everything the admin needs to render a submissions table or generate a CSV.
// Columns come from the form's field definitions (ordered, labeled).
// Rows come from submission documents (keyed by field.key).
// The consumer pairs them: columns[n].key  row.data[columns[n].key]
async function exportSubmissions(slug: string) {
  // Fetch only the fields we need from the form - no need for the full document.
  const form = await FormModel.findOne(
    { slug },
    { title: 1, fields: 1 },
  ).lean();

  if (!form) throw new NotFoundError("Form");

  const submissions = await SubmissionModel.find({ formSlug: slug })
    .sort({ submittedAt: 1 }) // oldest first - natural reading order for a CSV
    .lean();

  // Build column headers from field definitions, sorted by render order.
  // key is what you look up in submission.data.
  // label is what you display as the column header.
  // isSystem flags the email column so the consumer can style it differently.
  const columns = [...form.fields]
    .sort((a, b) => a.order - b.order)
    .map((f) => ({ key: f.key, label: f.label, isSystem: f.isSystem }));

  return {
    formTitle: form.title,
    columns,
    submissions,
    total: submissions.length,
  };
}

// -----------------------------------------------------------------------
// Exports
// -----------------------------------------------------------------------

export const SubmissionService = {
  submit,
  getSubmissionsByForm,
  exportSubmissions,
} as const;
