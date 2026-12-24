import { Router, type Request, type Response } from "express";

import asyncHandler from "../../util/async.handler.js";
import { validate } from "../../middlewares/validate.js";
import { generalRateLimitMiddleware } from "../../middlewares/rateLimiting.middleware.js";
import { getCachedData, CACHE_KEYS, TTL } from "../../infra/cache/cache.js";
import {
  eventIdSchema,
  eventSlugSchema,
  getEventsQuerySchema,
  type EventId,
  type EventSlug,
  type GetEventsQuery,
} from "./events.schema.js";
import type { TypedRequest } from "../../types/TypedRequest.js";
import eventsService from "./events.service.js";
import { httpCache } from "../../middlewares/http.caching.js";

const router = Router();

router.get(
  "/",
  validate(getEventsQuerySchema, "query"),
  httpCache({ strategy: "public" }),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<unknown, unknown, GetEventsQuery>, res: Response) => {
      const { year } = req.validatedQuery!;
      const cacheYear = year === undefined ? undefined : String(year);

      const result = await getCachedData(
        CACHE_KEYS.eventsList(cacheYear),
        () => eventsService.getEvents(year),
        TTL.EVENTS_LIST,
      );

      return res.json({ data: result });
    },
  ),
);

router.get(
  "/years",
  httpCache({ strategy: "public" }),
  generalRateLimitMiddleware,
  asyncHandler(async (_: Request, res: Response) => {
    const result = await getCachedData(
      CACHE_KEYS.eventsYears(),
      () => eventsService.getEventYears(),
      TTL.EVENTS_LIST,
    );

    return res.json({ data: result });
  }),
);

router.get(
  "/slug/:slug",
  validate(eventSlugSchema, "params"),
  httpCache({ strategy: "public" }),
  asyncHandler(async (req: TypedRequest<unknown, EventSlug>, res: Response) => {
    const { slug } = req.validatedParams!;

    const result = await getCachedData(
      CACHE_KEYS.eventBySlug(slug),
      () => eventsService.getEventBySlug(slug),
      TTL.EVENT_BY_SLUG,
    );

    return res.json({ data: result });
  }),
);

router.get(
  "/:id",
  validate(eventIdSchema, "params"),
  httpCache({ strategy: "public" }),
  asyncHandler(async (req: TypedRequest<unknown, EventId>, res: Response) => {
    const { id } = req.validatedParams!;

    const result = await getCachedData(
      CACHE_KEYS.eventById(id),
      () => eventsService.getEventById(id),
      TTL.EVENT_BY_ID,
    );

    return res.json({ data: result });
  }),
);

export default router;
