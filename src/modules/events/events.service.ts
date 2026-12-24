import { sanityClient } from "../../config/sanity.js";
import { NotFoundError } from "../../errors/app.error.js";
import type { EventYearFilter } from "./events.schema.js";
import type { SanityEvent, SanityEventSummary } from "./events.types.js";

type RawEventSummary = Omit<SanityEventSummary, "year">;
type RawEvent = Omit<SanityEvent, "year">;

const deriveEventYear = (
  startDate: string | null | undefined,
): number | "unknown" => {
  if (typeof startDate !== "string" || startDate.trim() === "") {
    return "unknown";
  }

  const timestamp = Date.parse(startDate);
  if (Number.isNaN(timestamp)) return "unknown";

  return new Date(timestamp).getUTCFullYear();
};

const withYear = <T extends { startDate?: string }>(
  event: T,
): T & { year: number | "unknown" } => ({
  ...event,
  year: deriveEventYear(event.startDate),
});

const startTimestamp = (event: { startDate?: string }): number => {
  if (typeof event.startDate !== "string" || event.startDate.trim() === "") {
    return Number.NEGATIVE_INFINITY;
  }
  const timestamp = Date.parse(event.startDate);
  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp;
};

// Newest startDate first; events with missing/unparseable dates go last.
const sortByStartDateDesc = <T extends { startDate?: string }>(
  events: T[],
): T[] =>
  [...events].sort((a, b) => {
    const aTime = startTimestamp(a);
    const bTime = startTimestamp(b);
    if (aTime === bTime) return 0;
    return bTime - aTime;
  });

const eventsService = {
  getEvents: async (
    yearFilter?: EventYearFilter,
  ): Promise<SanityEventSummary[]> => {
    const raw: RawEventSummary[] = await sanityClient.fetch(`
      *[_type == "event"] {
        _id, title, slug, location, venueDetails{mapLink, note}, subtitle,
        startDate, endDate, startDateSecondV, endDateSecondV,
        registrationLink, formSlug, coverImage { asset -> { url } }
      }`);

    const events = sortByStartDateDesc(raw.map(withYear));

    if (!yearFilter || yearFilter === "all") return events;

    if (yearFilter === "unknown") {
      return events.filter((event) => event.year === "unknown");
    }

    if (yearFilter === "latest") {
      const numericYears = events
        .map((event) => event.year)
        .filter((year): year is number => year !== "unknown");

      if (numericYears.length === 0) return [];

      const latestYear = Math.max(...numericYears);
      return events.filter((event) => event.year === latestYear);
    }

    return events.filter((event) => event.year === yearFilter);
  },

  getEventById: async (id: string): Promise<SanityEvent> => {
    const event: RawEvent | null = await sanityClient.fetch(
      `*[_type == "event" && _id == $id][0] {
        _id, title, slug, location, venueDetails{mapLink, note}, subtitle,
        speakers[] { name, title, photo { asset -> { url } } },
        memories[] { photo { asset -> { url } } },
        startDate, endDate, startDateSecondV, endDateSecondV,
        registrationLink, formSlug, coverImage { asset -> { url } }
      }`,
      { id },
    );

    if (!event) throw new NotFoundError("Event not found");
    return withYear(event);
  },

  getEventBySlug: async (slug: string): Promise<SanityEvent> => {
    const event: RawEvent | null = await sanityClient.fetch(
      `*[_type == "event" && slug.current == $slug][0] {
        _id, title, slug, location, venueDetails{mapLink, note}, subtitle,
        speakers[] { name, title, photo { asset -> { url } } },
        memories[] { photo { asset -> { url } } },
        startDate, endDate, startDateSecondV, endDateSecondV,
        registrationLink, formSlug, coverImage { asset -> { url } }
      }`,
      { slug },
    );

    if (!event) throw new NotFoundError("Event not found");
    return withYear(event);
  },

  getEventYears: async (): Promise<{
    years: number[];
    hasUnknown: boolean;
  }> => {
    const rows: { startDate?: string | null }[] = await sanityClient.fetch(
      `*[_type == "event"] { startDate }`,
    );

    const years = new Set<number>();
    let hasUnknown = false;

    for (const row of rows) {
      const year = deriveEventYear(row.startDate);
      if (year === "unknown") {
        hasUnknown = true;
      } else {
        years.add(year);
      }
    }

    return {
      years: [...years].sort((a, b) => b - a),
      hasUnknown,
    };
  },
};

export default eventsService;
