import { z } from "zod";
import { registry } from "../../util/registry.js";
import {
  committeeYearsSchema,
  getCommitteesQuerySchema,
  groupedCommitteesSchema,
} from "./committees.schema.js";

registry.registerPath({
  method: "get",
  path: "/api/v1/committees",
  tags: ["Committees"],
  summary:
    "Get committees for a given year, grouped by type. Technical committees are further grouped by track category. Defaults to the latest available year.",
  request: {
    query: getCommitteesQuerySchema,
  },
  responses: {
    200: {
      description:
        "Technical committees are grouped into cs-fundamentals, software-development, systems-and-data, and engineering. Branding and operation are flat arrays. Groups with no current committees return empty arrays.",
      content: {
        "application/json": {
          schema: z.object({
            data: groupedCommitteesSchema,
          }),
        },
      },
    },
    400: { description: "Invalid year query parameter" },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/committees/years",
  tags: ["Committees"],
  summary: "Get distinct committee years sorted descending (newest first)",
  responses: {
    200: {
      description: "List of distinct committee years",
      content: {
        "application/json": {
          schema: z.object({
            data: committeeYearsSchema,
          }),
        },
      },
    },
    500: { description: "Internal server error" },
  },
});
