import type { Types } from "mongoose";
import { FormModel } from "./form.model.js";
import { SubmissionModel } from "../submission/submission.model.js";
import {
  SYSTEM_EMAIL_KEY,
  type FieldOptionGroup,
  type FieldType,
  type IFieldDefinition,
  type IFieldValidation,
  type IFieldErrorMessages,
  type IForm,
  type FormStatus,
} from "./form.types.js";
import {
  getFieldValidationIssues,
  type CreateFormInput,
  type AddFieldInput,
  type UpdateFieldInput,
  type UpdateFormMetaInput,
} from "./form.schema.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from "../../../errors/app.error.js";

// -----------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Converts a human label into a stable field key.
// Leading underscores are stripped — they are reserved for system fields (_email).
// "University ID" → "university_id"
// "_ email"       → "email"  (can never collide with SYSTEM_EMAIL_KEY)
function labelToKey(label: string): string {
  return label
    .toLowerCase()
    .trim()
    .replace(/[^\w\s]/g, "")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+/, "");
}

// Validates option groups against the field's type and options.
// - optionGroups are only supported for select fields.
// - Each group's options must be members of the field's options.
// - Group titles must be unique.
function assertValidFieldOptionGroups(
  type: FieldType,
  options: string[],
  groups: FieldOptionGroup[] | undefined,
): void {
  if (groups === undefined || groups.length === 0) return;
  if (type !== "select") {
    throw new ValidationError(
      "optionGroups are only supported for select fields",
    );
  }
  const optionSet = new Set(options);
  const titles = new Set<string>();
  for (const group of groups) {
    if (titles.has(group.title)) {
      throw new ValidationError(`Duplicate group title "${group.title}"`);
    }
    titles.add(group.title);
    for (const opt of group.options) {
      if (!optionSet.has(opt)) {
        throw new ValidationError(
          `Group option "${opt}" is not in the field's options`,
        );
      }
    }
  }
}

// -----------------------------------------------------------------------
// Options
// -----------------------------------------------------------------------

export interface GetFormOptions {
  includePrivateData?: boolean;
}

// Public-safe field type — validation and errorMessages stripped
type PublicField = Omit<IFieldDefinition, "validation" | "errorMessages">;

// Public-safe form type — fields without validation/errorMessages
type PublicForm = Omit<IForm, "fields"> & { fields: PublicField[] };

// -----------------------------------------------------------------------
// State machine
// -----------------------------------------------------------------------

const ALLOWED_TRANSITIONS: Record<FormStatus, FormStatus[]> = {
  draft: ["active"],
  active: ["closed"],
  closed: [],
};

// -----------------------------------------------------------------------
// System email field — injected at creation, immutable, always order: 0
// -----------------------------------------------------------------------

const SYSTEM_EMAIL_FIELD: IFieldDefinition = {
  key: SYSTEM_EMAIL_KEY,
  type: "email",
  label: "Email Address",
  required: true,
  order: 0,
  options: [],
  validation: {},
  errorMessages: {
    required: "Email address is required",
    pattern: "Please enter a valid email address",
  },
  isSystem: true,
};

// -----------------------------------------------------------------------
// Form management
// -----------------------------------------------------------------------

async function createForm(input: CreateFormInput, createdBy: Types.ObjectId) {
  const slug = slugify(input.title);

  if (!slug) {
    throw new UnprocessableEntityError(
      "Title must contain at least one letter or number",
    );
  }

  const existing = await FormModel.findOne({ slug }).lean();
  if (existing) {
    throw new ConflictError(
      `A form with slug "${slug}" already exists. Adjust the title to generate a unique slug.`,
    );
  }

  return FormModel.create({
    slug,
    createdBy,
    status: "draft",
    currentSubmissionCount: 0,
    // The system email field is always injected here.
    // Admin-provided fields at creation are not supported —
    // they add fields after creation via addField().
    fields: [SYSTEM_EMAIL_FIELD],
    title: input.title,
    // Conditional spreads keep Zod's explicit `| undefined` optionals out of
    // the Mongoose payload (exactOptionalPropertyTypes rejects them).
    ...(input.sanityEventId !== undefined && {
      sanityEventId: input.sanityEventId,
    }),
    ...(input.description !== undefined && { description: input.description }),
    ...(input.opensAt !== undefined && { opensAt: input.opensAt }),
    ...(input.closesAt !== undefined && { closesAt: input.closesAt }),
    ...(input.submissionLimit !== undefined && {
      submissionLimit: input.submissionLimit,
    }),
  });
}

async function getFormBySlug(
  slug: string,
  options: { includePrivateData: true },
): Promise<IForm & { _id: Types.ObjectId }>;
async function getFormBySlug(
  slug: string,
  options?: GetFormOptions,
): Promise<IForm & { _id: Types.ObjectId } | PublicForm>;
async function getFormBySlug(
  slug: string,
  options?: GetFormOptions,
): Promise<IForm & { _id: Types.ObjectId } | PublicForm> {
  // Read-through caching lives in the router (getCachedData on form:${slug}).
  // Mutations emit FORM_UPDATED / FORM_DELETED events from the router,
  // which invalidate the cached copy — this function stays a pure DB read.
  const form = await FormModel.findOne({ slug }).lean();
  if (!form) throw new NotFoundError("Form");

  if (options?.includePrivateData) {
    return form;
  }

  // Public-safe: strip validation and errorMessages from fields.
  // These are internal to the server (used for submission validation)
  // and are never exposed to the public API.
  return {
    ...form,
    fields: form.fields.map(({ validation, errorMessages, ...rest }) => rest),
  };
}

async function listForms() {
  // Admin-only — returns all forms ordered by creation date, newest first.
  return FormModel.find().sort({ createdAt: -1 }).lean();
}

async function addField(slug: string, input: AddFieldInput) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  if (form.hasSubmissions) {
    throw new ConflictError(
      "Cannot add fields to a form that has already received submissions",
    );
  }

  const key = labelToKey(input.label);

  if (!key) {
    throw new UnprocessableEntityError(
      "Label must contain at least one letter or number",
    );
  }

  const keyExists = form.fields.some((f) => f.key === key);
  if (keyExists) {
    throw new ConflictError(
      `A field with key "${key}" already exists. Change the label to generate a different key.`,
    );
  }

  assertValidFieldOptionGroups(input.type, input.options ?? [], input.optionGroups);

  const newField: IFieldDefinition = {
    key,
    type: input.type,
    label: input.label,
    required: input.required ?? false,
    // Appended at end. Admin reorders separately via reorderFields().
    order: form.fields.length,
    options: input.options ?? [],
    // Zod-inferred optionals carry an explicit `| undefined`, which
    // exactOptionalPropertyTypes rejects against IFieldValidation.
    // Normalize to the clean optional shape the model expects.
    validation: (input.validation ?? {}) as IFieldValidation,
    errorMessages: (input.errorMessages ?? {}) as IFieldErrorMessages,
    isSystem: false,
    ...(input.placeholder !== undefined && { placeholder: input.placeholder }),
    ...(input.helpText !== undefined && { helpText: input.helpText }),
    ...(input.optionGroups !== undefined && {
      optionGroups: input.optionGroups,
    }),
  };

  form.fields.push(newField);
  return form.save();
}

async function removeField(slug: string, fieldKey: string) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  const field = form.fields.find((f) => f.key === fieldKey);
  if (!field) throw new NotFoundError("Field");

  if (field.isSystem) {
    throw new ForbiddenError("System fields cannot be removed");
  }

  if (form.hasSubmissions) {
    throw new ConflictError(
      "Cannot remove fields from a form that has already received submissions",
    );
  }

  const identityFields = form.uniqueness?.identityFields ?? [SYSTEM_EMAIL_KEY];
  if (identityFields.includes(fieldKey)) {
    throw new ConflictError(
      `Cannot remove field "${fieldKey}" because it is part of the form's uniqueness identity. Update the uniqueness settings first.`,
    );
  }

  // Remove and re-sequence order values so they stay contiguous from 0.
  // System field stays at 0, user fields follow in their relative order.
  const remaining = form.fields.filter((f) => f.key !== fieldKey);
  form.fields = remaining.map((f, i) => ({
    ...f,
    order: i,
  })) as typeof form.fields;

  return form.save();
}

async function reorderFields(slug: string, orderedKeys: string[]) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  // Validate that the input contains exactly the current full set of field keys
  // (including system fields like _email) — no extras, no omissions.
  const existingKeys = form.fields.map((f) => f.key).sort();
  const inputKeys = [...orderedKeys].sort();

  const match =
    existingKeys.length === inputKeys.length &&
    existingKeys.every((k, i) => k === inputKeys[i]);

  if (!match) {
    throw new UnprocessableEntityError(
      "Reorder payload must contain exactly the current set of field keys — no extras, no omissions",
    );
  }

  const fieldMap = new Map(form.fields.map((f) => [f.key, f]));

  form.fields = orderedKeys.map((key, index) => {
    const field = fieldMap.get(key);
    if (!field) throw new UnprocessableEntityError(`Unknown field key: "${key}"`);
    return { ...field, order: index };
  }) as typeof form.fields;

  return form.save();
}

// Display-only updates — always allowed even after submissions exist.
// Structural mutations (type, key, required toggling true→false) are not permitted here.
// System fields (_email) can have their sectionKey reassigned for organization,
// but cannot change label/placeholder/helpText/options/errorMessages/required/type/key.
async function updateField(
  slug: string,
  fieldKey: string,
  input: UpdateFieldInput,
) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  const fieldIndex = form.fields.findIndex((f) => f.key === fieldKey);
  if (fieldIndex === -1) throw new NotFoundError("Field");

  const field = form.fields[fieldIndex];
  // noUncheckedIndexedAccess: findIndex guarantees the slot exists, but we still check.
  if (!field) throw new NotFoundError("Field");

  if (field.isSystem) {
    // System fields (only _email) can only have their sectionKey changed.
    // All other mutations are blocked to preserve data integrity.
    if (input.label !== undefined || input.placeholder !== undefined || input.helpText !== undefined) {
      throw new ForbiddenError("System fields cannot change display properties");
    }
    if (
      input.options !== undefined ||
      input.optionGroups !== undefined ||
      input.validation !== undefined ||
      input.errorMessages !== undefined
    ) {
      throw new ForbiddenError(
        "System fields cannot change options, validation, or error messages",
      );
    }
    // Allow sectionKey assignment (null = unassign, string = assign to section).
    if (input.sectionKey !== undefined) {
      if (input.sectionKey !== null) {
        const sectionExists = form.sections.some((s) => s.key === input.sectionKey);
        if (!sectionExists) {
          throw new UnprocessableEntityError("Section not found on this form");
        }
        field.sectionKey = input.sectionKey;
      } else {
        delete field.sectionKey;
      }
    }
    // Do NOT allow changing order, label, placeholder, helpText, options, errorMessages for system fields.
    // (Reordering is handled via the reorderFields endpoint which accepts the full key set.)
    form.markModified("fields");

    const saved = await form.save();

    return { form: saved, warnings: [] };
  }

  // Non-system fields: allow all display updates plus sectionKey assignment.
  if (input.label !== undefined) field.label = input.label;
  if (input.placeholder !== undefined) field.placeholder = input.placeholder;
  if (input.helpText !== undefined) field.helpText = input.helpText;
  if (input.options !== undefined) field.options = input.options;
  if (input.optionGroups !== undefined) field.optionGroups = input.optionGroups;
  if (input.order !== undefined) field.order = input.order;
  // sectionKey assignment — null unassigns, string assigns to existing section.
  if (input.sectionKey !== undefined) {
    if (input.sectionKey !== null) {
      const sectionExists = form.sections.some((s) => s.key === input.sectionKey);
      if (!sectionExists) {
        throw new UnprocessableEntityError("Section not found on this form");
      }
      field.sectionKey = input.sectionKey;
    } else {
      delete field.sectionKey;
    }
  }
  if (input.validation !== undefined) {
    const nextValidation = input.validation as IFieldValidation;
    const issues = getFieldValidationIssues(field.type, nextValidation);
    if (issues.length > 0) {
      throw new ValidationError(issues.map((i) => i.message).join("; "));
    }
    // Replace (not merge) so clearing a rule removes it.
    field.validation = nextValidation;
  }
  if (input.errorMessages !== undefined) {
    // Replace (not merge) so clearing a message removes it.
    field.errorMessages = input.errorMessages as IFieldErrorMessages;
  }

  // Validate option groups against the field's (possibly updated) options.
  assertValidFieldOptionGroups(field.type, field.options, field.optionGroups);

  // Mongoose can't detect mutations on subdocument array elements.
  form.markModified("fields");

  const saved = await form.save();

  // Warn (don't block) if options/validation were changed after submissions exist.
  // The DTO layer surfaces these warnings to the admin.
  const warnings: string[] = [];
  if (input.options !== undefined && form.hasSubmissions) {
    warnings.push(
      "Removing options from a field that has existing submissions may make past answers unrepresentable in the export view",
    );
  }
  if (input.validation !== undefined && form.hasSubmissions) {
    warnings.push(
      "Changing validation rules affects future submissions only; existing submissions are preserved",
    );
  }

  return { form: saved, warnings };
}

async function updateFormMeta(slug: string, input: UpdateFormMetaInput) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  // Prevent setting a limit lower than the current count.
  // It would make the form appear full retroactively and lock out valid submitters.
  if (
    input.submissionLimit !== undefined &&
    input.submissionLimit !== null &&
    input.submissionLimit < form.currentSubmissionCount
  ) {
    throw new UnprocessableEntityError(
      `Submission limit cannot be set below the current submission count (${form.currentSubmissionCount})`,
    );
  }

  if (input.title !== undefined) form.title = input.title;
  if (input.description !== undefined) form.description = input.description;
  if (input.submissionLimit !== undefined) {
    form.submissionLimit = input.submissionLimit;
  }

  // null clears the date. undefined means "not provided, leave it alone".
  // exactOptionalPropertyTypes forces this to be explicit.
  if (input.opensAt) {
    form.opensAt = input.opensAt;
  }
  if (input.closesAt) {
    form.closesAt = input.closesAt;
  }

  return form.save();
}

async function updateUniqueness(slug: string, identityFields: string[]) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  if (form.hasSubmissions) {
    throw new ConflictError(
      "Cannot change uniqueness settings once a form has received submissions",
    );
  }

  if (!identityFields.includes(SYSTEM_EMAIL_KEY)) {
    throw new ValidationError("identityFields must contain '_email'");
  }

  const formKeys = new Set(form.fields.map((f) => f.key));
  const invalid = identityFields.filter((k) => !formKeys.has(k));
  if (invalid.length > 0) {
    throw new ValidationError(
      `Unknown identity field(s): ${invalid.join(", ")}. Identity fields must reference existing form field keys.`,
    );
  }

  // Dedupe while preserving order; ensure _email remains.
  const unique = Array.from(new Set(identityFields));
  form.uniqueness = { identityFields: unique };
  form.markModified("uniqueness");

  return form.save();
}

async function transitionStatus(slug: string, targetStatus: FormStatus) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  const allowed = ALLOWED_TRANSITIONS[form.status];

  if (!allowed.includes(targetStatus)) {
    throw new UnprocessableEntityError(
      `Cannot transition from "${form.status}" to "${targetStatus}". ` +
        (allowed.length
          ? `Allowed next states: ${allowed.join(", ")}`
          : `"${form.status}" is a terminal state`),
    );
  }

  // A form with no user-defined fields makes no sense to activate.
  if (
    targetStatus === "active" &&
    form.fields.filter((f) => !f.isSystem).length === 0
  ) {
    throw new UnprocessableEntityError(
      "Cannot activate a form with no fields — add at least one field beyond the system email field first.",
    );
  }

  form.status = targetStatus;

  return form.save();
}

async function deleteForm(slug: string) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  // Deleting a form with submissions would orphan the submission documents.
  // The admin closes the form instead — data is retained.
  // Check both the denormalized counter and the submissions collection to
  // defend against counter drift (legacy/manual data or a failed rollback).
  const hasSubmissions =
    form.hasSubmissions || (await SubmissionModel.exists({ formSlug: slug }));
  if (hasSubmissions) {
    throw new ConflictError(
      "Cannot delete a form that has received submissions. Close it instead — the data will be preserved.",
    );
  }

  // Atomic guard: only delete when the counter is still zero to avoid racing a
  // concurrent submission that incremented capacity between the checks above.
  const deleted = await FormModel.findOneAndDelete({
    _id: form._id,
    currentSubmissionCount: 0,
  });

  if (!deleted) {
    throw new ConflictError(
      "Cannot delete a form that has received submissions. Close it instead — the data will be preserved.",
    );
  }
}

// -----------------------------------------------------------------------
// Section management (organization-only, allowed even with submissions)
// -----------------------------------------------------------------------

async function addSection(slug: string, title: string, description?: string, orderOverride?: number) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  // Generate a stable unique key from the title (slugified + suffix if needed).
  const baseKey = slugify(title);
  if (!baseKey) {
    throw new UnprocessableEntityError("Title must contain at least one letter or number");
  }

  let key = baseKey;
  let suffix = 2;
  while (form.sections.some((s) => s.key === key)) {
    key = `${baseKey}-${suffix++}`;
  }

  const order = orderOverride ?? form.sections.length;

  form.sections.push({
    key,
    title,
    order,
    ...(description !== undefined && { description }),
  });
  form.markModified("sections");

  return form.save();
}

async function updateSection(slug: string, sectionKey: string, title?: string, description?: string, orderOverride?: number) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  const section = form.sections.find((s) => s.key === sectionKey);
  if (!section) throw new NotFoundError("Section");

  if (title !== undefined) section.title = title;
  if (description !== undefined) section.description = description;
  if (orderOverride !== undefined) section.order = orderOverride;

  form.markModified("sections");

  return form.save();
}

async function removeSection(slug: string, sectionKey: string) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  const sectionIndex = form.sections.findIndex((s) => s.key === sectionKey);
  if (sectionIndex === -1) throw new NotFoundError("Section");

  // Unassign any fields that were in this section.
  for (const field of form.fields) {
    if (field.sectionKey === sectionKey) {
      delete field.sectionKey;
    }
  }
  form.markModified("fields");

  // Remove the section.
  form.sections.splice(sectionIndex, 1);

  // Re-sequence section orders to be contiguous.
  form.sections.forEach((s, i) => {
    s.order = i;
  });
  form.markModified("sections");

  return form.save();
}

async function reorderSections(slug: string, orderedKeys: string[]) {
  const form = await FormModel.findOne({ slug });
  if (!form) throw new NotFoundError("Form");

  const existingKeys = form.sections.map((s) => s.key).sort();
  const inputKeys = [...orderedKeys].sort();

  const match =
    existingKeys.length === inputKeys.length &&
    existingKeys.every((k, i) => k === inputKeys[i]);

  if (!match) {
    throw new UnprocessableEntityError(
      "Reorder payload must contain exactly the current set of section keys — no extras, no omissions",
    );
  }

  const sectionMap = new Map(form.sections.map((s) => [s.key, s]));

  form.sections = orderedKeys.map((key, index) => {
    const section = sectionMap.get(key);
    if (!section) throw new UnprocessableEntityError(`Unknown section key: "${key}"`);
    return { ...section, order: index };
  }) as typeof form.sections;

  form.markModified("sections");
  return form.save();
}

// -----------------------------------------------------------------------
// Exports
// -----------------------------------------------------------------------

export const FormService = {
  create: createForm,
  getBySlug: getFormBySlug,
  list: listForms,
  addField,
  removeField,
  reorderFields,
  updateField,
  updateMeta: updateFormMeta,
  updateUniqueness,
  transitionStatus,
  remove: deleteForm,
  addSection,
  updateSection,
  removeSection,
  reorderSections,
} as const;
