import { sanityClient } from "../../config/sanity.js";
import {
  TECHNICAL_TRACK_GROUPS,
  type TechnicalTrackGroup,
} from "../../types/shared.types.js";
import type {
  Committee,
  CommitteeMemberType,
  GroupedCommittees,
  TechnicalGroupedCommittees,
} from "./committees.types.js";

// Legacy committees created before the `year` field existed have no year in
// Sanity yet. During the migration window they are treated as belonging to the
// 2026 committee cycle so they stay visible and filterable consistently across
// listing, output, and the years endpoint.
const LEGACY_COMMITTEE_YEAR = 2026;

type RawCommittee = Omit<Committee, "year"> & {
  year?: number | null;
};

const normalizeCommittee = (committee: RawCommittee): Committee => ({
  ...committee,
  year:
    typeof committee.year === "number" && Number.isFinite(committee.year)
      ? committee.year
      : LEGACY_COMMITTEE_YEAR,
});

const fetchCommittees = async (): Promise<Committee[]> => {
  const query = `*[_type == "committee"] {
    _id, name, type, description, year, logo { asset -> { url } }
  }`;

  const result: RawCommittee[] = await sanityClient.fetch(query);
  return result.map(normalizeCommittee);
};

const emptyGroupedCommittees = (): GroupedCommittees => ({
  technical: {
    "cs-fundamentals": [],
    "software-development": [],
    "systems-and-data": [],
    engineering: [],
  },
  branding: [],
  operation: [],
});

const committeesService = {
  getCommittees: async (year?: number): Promise<GroupedCommittees> => {
    const allCommittees = await fetchCommittees();

    const availableYears = [
      ...new Set(allCommittees.map((committee) => committee.year)),
    ];
    const targetYear =
      year ??
      (availableYears.length > 0 ? Math.max(...availableYears) : undefined);

    const initial = emptyGroupedCommittees();

    if (targetYear === undefined) return initial;

    const result = allCommittees.filter(
      (committee) => committee.year === targetYear,
    );

    const grouped = result.reduce((acc, committee) => {
      const type = committee.type as CommitteeMemberType;

      if (type === "technical") {
        groupTechnicalCommittee(acc.technical, committee);
      } else {
        (acc[type] as Committee[]).push(committee);
      }

      return acc;
    }, initial);

    // Sort each group alphabetically by name
    grouped.branding = sortAlphabetically(grouped.branding);
    grouped.operation = sortAlphabetically(grouped.operation);

    for (const key of Object.keys(grouped.technical) as TechnicalTrackGroup[]) {
      grouped.technical[key] = sortAlphabetically(grouped.technical[key]);
    }

    return grouped;
  },

  getCommitteeYears: async (): Promise<number[]> => {
    const query = `*[_type == "committee"] { year }`;

    const result: { year?: number | null }[] = await sanityClient.fetch(query);

    const years = new Set<number>();
    for (const row of result) {
      years.add(
        typeof row.year === "number" && Number.isFinite(row.year)
          ? row.year
          : LEGACY_COMMITTEE_YEAR,
      );
    }

    return [...years].sort((a, b) => b - a);
  },
};

const sortAlphabetically = (committees: Committee[]): Committee[] =>
  [...committees].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  );

const groupTechnicalCommittee = (
  groups: TechnicalGroupedCommittees,
  committee: Committee,
): void => {
  const normalizedName = committee.name.toLowerCase().trim();

  for (const [groupName, tracks] of Object.entries(TECHNICAL_TRACK_GROUPS) as [
    TechnicalTrackGroup,
    readonly string[],
  ][]) {
    if ((tracks as readonly string[]).includes(normalizedName)) {
      groups[groupName].push(committee);
      return;
    }
  }
  // No match — committee is waiting for admin data, silently skipped
};

export default committeesService;
