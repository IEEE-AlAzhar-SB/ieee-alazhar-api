import { z } from "zod";
import { registry } from "../../util/registry.js";
import {
	eventIdSchema,
	eventSlugSchema,
	eventYearsSchema,
	getEventsQuerySchema,
	sanityEventSchema,
	sanityEventSummarySchema,
} from "./events.schema.js";

registry.registerPath({
	method: "get",
	path: "/api/v1/events",
	tags: ["Events"],
	summary:
		'Get events list from Sanity. Optional `year` filter: "all" (default), "latest", "unknown", or a 4-digit year.',
	request: {
		query: getEventsQuerySchema,
	},
	responses: {
		200: {
			description: "Successful response with list of events",
			content: {
				"application/json": {
					schema: z.object({
						data: z.array(sanityEventSummarySchema),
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
	path: "/api/v1/events/years",
	tags: ["Events"],
	summary: "Get distinct event years and unknown-date flag",
	responses: {
		200: {
			description:
				'Distinct valid event years sorted descending (newest first), plus `hasUnknown` when any event has a missing/unparseable start date.',
			content: {
				"application/json": {
					schema: z.object({
						data: eventYearsSchema,
					}),
				},
			},
		},
		500: { description: "Internal server error" },
	},
});

registry.registerPath({
	method: "get",
	path: "/api/v1/events/{id}",
	tags: ["Events"],
	summary: "Get single event from Sanity by ID",
	request: {
		params: eventIdSchema,
	},
	responses: {
		200: {
			description: "Successful response with single event details",
			content: {
				"application/json": {
					schema: z.object({
						data: sanityEventSchema,
					}),
				},
			},
		},
		400: { description: "Bad request due to invalid event ID (must be UUID)" },
		404: { description: "Event not found" },
		500: { description: "Internal server error" },
	},
});

registry.registerPath({
	method: "get",
	path: "/api/v1/events/slug/{slug}",
	tags: ["Events"],
	summary: "Get single event from Sanity by slug",
	request: {
		params: eventSlugSchema,
	},
	responses: {
		200: {
			description: "Successful response with single event details",
			content: {
				"application/json": {
					schema: z.object({
						data: sanityEventSchema,
					}),
				},
			},
		},
		400: { description: "Bad request due to invalid event slug" },
		404: { description: "Event not found" },
		500: { description: "Internal server error" },
	},
});
