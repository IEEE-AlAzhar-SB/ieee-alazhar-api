import z from "../../util/zod.config.js";

const sanityImageSchema = z.object({
  asset: z.object({
    url: z.url().openapi({ example: "https://cdn.sanity.io/.../image.jpg" }),
  }),
});

const speakerSchema = z
  .object({
    name: z.string().openapi({ example: "Alice Johnson" }),
    title: z.string().openapi({ example: "Senior Engineer" }),
    photo: sanityImageSchema.optional(),
  })
  .openapi("Speaker");

const venueDetailsSchema = z
  .object({
    mapLink: z.url().optional().openapi({
      example: "https://maps.google.com/?q=Faculty+of+Engineering",
    }),
    note: z.string().max(255).optional().openapi({
      example: "Enter from Gate 3, Room B201",
    }),
  })
  .openapi("VenueDetails");

export const eventYearSchema = z
  .union([z.number().int(), z.literal("unknown")])
  .openapi({
    description:
      'Year derived from the event start date (UTC), or "unknown" when missing/unparseable.',
    example: 2026,
  });

export const sanityEventSummarySchema = z
  .object({
    _id: z.uuid().openapi({ example: "189bc292-e41b-42a0-91b5-bfaa33a34af2" }),
    title: z.string().openapi({ example: "Introduction to Cloud Computing" }),
    slug: z.object({
      current: z.string().openapi({ example: "intro-to-cloud-computing" }),
    }),
    startDate: z.string().openapi({ example: "2026-07-05T10:00:00Z" }),
    endDate: z.string().openapi({ example: "2026-07-05T12:00:00Z" }),
    location: z
      .enum(["online", "offline", "hybrid"])
      .optional()
      .openapi({ example: "offline" }),
    venueDetails: venueDetailsSchema
      .optional()
      .nullable()
      .openapi({ description: "Physical venue details (offline/hybrid events only)" }),
    subtitle: z
      .string()
      .optional()
      .openapi({ example: "A beginner friendly session." }),
    registrationLink: z
      .url()
      .optional()
      .openapi({ example: "https://forms.gle/..." }),
    formSlug: z
      .string()
      .optional()
      .openapi({ example: "ieee-spring-2026" }),
    year: eventYearSchema,
    coverImage: sanityImageSchema.optional(),
  })
  .openapi("SanityEventSummary");

export const sanityEventSchema = sanityEventSummarySchema
  .extend({
    speakers: z.array(speakerSchema).optional(),
    memories: z.array(z.object({ photo: sanityImageSchema })).optional(),
  })
  .openapi("SanityEvent");

/**
 * Validates the :id path parameter for GET /events/:id.
 */
export const eventIdSchema = z.object({
  id: z.uuid().openapi({
    description: "Sanity document _id (UUID format)",
    example: "189bc292-e41b-42a0-91b5-bfaa33a34af2",
  }),
});

export type EventId = z.infer<typeof eventIdSchema>;

/**
 * Validates the :slug path parameter for GET /events/slug/:slug.
 * Matches Sanity `slug.current` (kebab-case, e.g. "intro-to-robotics").
 */
export const eventSlugSchema = z.object({
  slug: z.string().min(1, "Slug is required").max(200).openapi({
    description: "Sanity event slug (slug.current)",
    example: "intro-to-robotics",
  }),
});

export type EventSlug = z.infer<typeof eventSlugSchema>;

/**
 * Query filter for GET /events: all events, the latest year only, unknown-year
 * events only, or a specific 4-digit year.
 */
export type EventYearFilter = "all" | "latest" | "unknown" | number;

const eventYearQuerySchema = z
  .string()
  .refine(
    (value) =>
      value === "all" ||
      value === "latest" ||
      value === "unknown" ||
      /^\d{4}$/.test(value),
    {
      message:
        'year must be "all", "latest", "unknown", or a 4-digit year (e.g. 2026)',
    },
  )
  .transform((value): EventYearFilter => {
    if (value === "all" || value === "latest" || value === "unknown") {
      return value;
    }
    return Number(value);
  })
  .openapi({
    description:
      'Filter events by year. Accepts "all" (default), "latest" (highest year with events), "unknown" (events without a valid start date), or a 4-digit year (e.g. "2026").',
    example: "2026",
  });

/**
 * Validates the optional `?year=` query parameter for GET /events.
 */
export const getEventsQuerySchema = z.object({
  year: eventYearQuerySchema.optional(),
});

export type GetEventsQuery = z.infer<typeof getEventsQuerySchema>;

export const eventYearsSchema = z
  .object({
    years: z
      .array(z.number().int())
      .openapi({ example: [2026, 2025] }),
    hasUnknown: z.boolean().openapi({ example: false }),
  })
  .openapi("EventYears", {
    description:
      "Distinct event years sorted descending, plus whether any event has a missing/unparseable start date.",
  });
