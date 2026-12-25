import type { Types } from "mongoose";
import type {
  FormStatus,
  FieldType,
  FieldOptionGroup,
  IFieldDefinition,
  IForm,
  IFormSection,
} from "./form.types.js";

// -----------------------------------------------------------------------
// Section (organization-only, visual headers only)
// -----------------------------------------------------------------------

export interface PublicFormSectionDTO {
  key: string;
  title: string;
  description?: string;
  order: number;
}

// -----------------------------------------------------------------------
// Public render DTO — everything the frontend needs to render a form.
// -----------------------------------------------------------------------

export interface PublicFormFieldDTO {
  key: string;
  type: FieldType;
  label: string;
  placeholder?: string;
  helpText?: string;
  required: boolean;
  order: number;
  options: string[];
  // Optional labeled groups of options (select fields only).
  optionGroups?: FieldOptionGroup[];
  // true only for the system _email field — lets the UI style it distinctly.
  isSystem: boolean;
  // Optional reference to a section. When absent the field renders in
  // an implicit "ungrouped" block (appears before any sections).
  sectionKey?: string;
}

export interface PublicFormDTO {
  slug: string;
  title: string;
  description?: string;
  status: FormStatus;
  opensAt?: Date;
  closesAt?: Date;
  fields: PublicFormFieldDTO[];
  sections: PublicFormSectionDTO[];
  // Computed gates for the frontend. Raw currentSubmissionCount and
  // submissionLimit are never exposed — the server owns the capacity logic.
  submittable: boolean;
  capacityReached: boolean;
}

export const toPublicFormDTO = (
  // opensAt/closesAt are Date | string because the public GET serves the
  // Redis-cached copy, where JSON serialization has already turned them
  // into ISO strings. Coerce defensively so the time-window math is correct.
  form: {
    slug: string;
    title: string;
    description?: string;
    status: FormStatus;
    opensAt?: Date | string;
    closesAt?: Date | string;
    fields: (
      | IFieldDefinition
      | Omit<IFieldDefinition, "validation" | "errorMessages">
    )[];
    sections?: IFormSection[];
    submissionLimit: number | null;
    currentSubmissionCount: number;
  },
): PublicFormDTO => {
  const now = new Date();
  const opensAt =
    form.opensAt !== undefined ? new Date(form.opensAt) : undefined;
  const closesAt =
    form.closesAt !== undefined ? new Date(form.closesAt) : undefined;

  const capacityReached =
    form.submissionLimit !== null &&
    form.currentSubmissionCount >= form.submissionLimit;

  const withinTimeWindow =
    (opensAt === undefined || opensAt <= now) &&
    (closesAt === undefined || closesAt >= now);

  const submittable =
    form.status === "active" && withinTimeWindow && !capacityReached;

  // Map fields with sectionKey and sort by order.
  const sortedFields: PublicFormFieldDTO[] = [...form.fields]
    .sort((a, b) => a.order - b.order)
    .map((field) => ({
      key: field.key,
      type: field.type,
      label: field.label,
      required: field.required,
      order: field.order,
      options: field.options,
      ...(field.optionGroups !== undefined && {
        optionGroups: field.optionGroups,
      }),
      isSystem: field.isSystem,
      ...(field.placeholder !== undefined && {
        placeholder: field.placeholder,
      }),
      ...(field.helpText !== undefined && { helpText: field.helpText }),
      ...(field.sectionKey !== undefined && { sectionKey: field.sectionKey }),
    }));

  // Map sections sorted by order.
  const sortedSections = [...(form.sections ?? [])].sort(
    (a, b) => a.order - b.order,
  );

  return {
    slug: form.slug,
    title: form.title,
    status: form.status,
    fields: sortedFields,
    submittable,
    capacityReached,
    sections: sortedSections.map((s) => ({
      key: s.key,
      title: s.title,
      order: s.order,
      ...(s.description !== undefined && { description: s.description }),
    })),
    ...(form.description !== undefined && { description: form.description }),
    ...(opensAt !== undefined && { opensAt }),
    ...(closesAt !== undefined && { closesAt }),
  };
};

// -----------------------------------------------------------------------
// Admin DTO — full detail for the admin dashboard. Raw counts included.
// -----------------------------------------------------------------------

export interface AdminFormDTO {
  id: string;
  slug: string;
  sanityEventId?: string;
  title: string;
  description?: string;
  status: FormStatus;
  opensAt?: Date | undefined;
  closesAt?: Date | undefined;
  submissionLimit: number | null;
  currentSubmissionCount: number;
  fields: IFieldDefinition[];
  sections: IFormSection[];
  uniqueness?: {
    identityFields: string[];
  } | undefined;
  createdAt: Date;
  updatedAt: Date;
}

export const toAdminFormDTO = (
  form: IForm & { _id: Types.ObjectId },
): AdminFormDTO => ({
  id: form._id.toString(),
  slug: form.slug,
  title: form.title,
  status: form.status,
  submissionLimit: form.submissionLimit,
  currentSubmissionCount: form.currentSubmissionCount,
  fields: form.fields,
  sections: form.sections ?? [],
  uniqueness: form.uniqueness,
  createdAt: form.createdAt,
  updatedAt: form.updatedAt,
  ...(form.sanityEventId !== undefined && {
    sanityEventId: form.sanityEventId,
  }),
  ...(form.description !== undefined && { description: form.description }),
  ...(form.opensAt !== undefined && { opensAt: form.opensAt }),
  ...(form.closesAt !== undefined && { closesAt: form.closesAt }),
});
