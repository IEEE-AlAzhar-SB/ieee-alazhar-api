import z from "../../util/zod.config.js";

const committeeImageSchema = z.object({
  asset: z.object({
    url: z.url().openapi({ example: "https://cdn.sanity.io/.../logo.png" }),
  }),
});

const committeeSchema = z
  .object({
    _id: z
      .string()
      .openapi({ example: "3a8b8046-78cf-4a4c-87d1-efc03b825ca0" }),
    name: z.string().openapi({ example: "Back End" }),
    type: z.string().openapi({ example: "technical" }),
    description: z.string().openapi({
      example: "Responsible for building back end systems.",
    }),
    year: z.number().int().openapi({ example: 2026 }),
    logo: committeeImageSchema,
  })
  .openapi("Committee");

const technicalGroupedSchema = z.object({
  "cs-fundamentals": z.array(committeeSchema),
  "software-development": z.array(committeeSchema),
  "systems-and-data": z.array(committeeSchema),
  engineering: z.array(committeeSchema),
});

export const groupedCommitteesSchema = z
  .object({
    technical: technicalGroupedSchema,
    branding: z.array(committeeSchema),
    operation: z.array(committeeSchema),
  })
  .openapi("GroupedCommittees");

const committeeYearQuerySchema = z
  .string()
  .regex(/^\d{4}$/, "Year must be a 4-digit year")
  .transform(Number)
  .pipe(
    z
      .number()
      .int()
      .min(2000, "Year must be >= 2000")
      .max(2100, "Year must be <= 2100"),
  )
  .openapi({
    example: 2026,
    description:
      "Filter committees by year (2000-2100). Defaults to the latest available year when omitted.",
  });

/**
 * Validates the optional `?year=` query parameter for GET /committees.
 */
export const getCommitteesQuerySchema = z.object({
  year: committeeYearQuerySchema.optional(),
});

export type GetCommitteesQuery = z.infer<typeof getCommitteesQuerySchema>;

export const committeeYearsSchema = z
  .array(z.number().int())
  .openapi("CommitteeYears", {
    description: "Distinct committee years sorted descending (newest first).",
  });
