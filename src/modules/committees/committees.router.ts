import { Router, type Request, type Response } from "express";

import asyncHandler from "../../util/async.handler.js";
import { getCachedData, CACHE_KEYS, TTL } from "../../infra/cache/cache.js";
import { validate } from "../../middlewares/validate.js";
import { generalRateLimitMiddleware } from "../../middlewares/rateLimiting.middleware.js";
import type { TypedRequest } from "../../types/TypedRequest.js";
import {
  getCommitteesQuerySchema,
  type GetCommitteesQuery,
} from "./committees.schema.js";
import committeesService from "./committees.service.js";
import { httpCache } from "../../middlewares/http.caching.js";

const router = Router();

router.get(
  "/",
  validate(getCommitteesQuerySchema, "query"),
  httpCache({ strategy: "public" }),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<unknown, unknown, GetCommitteesQuery>, res: Response) => {
      const { year } = req.validatedQuery!;

      const result = await getCachedData(
        CACHE_KEYS.committeesList(year),
        () => committeesService.getCommittees(year),
        TTL.COMMITTEES_LIST,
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
      CACHE_KEYS.committeesYears(),
      () => committeesService.getCommitteeYears(),
      TTL.COMMITTEES_LIST,
    );

    return res.json({ data: result });
  }),
);

export default router;
