import { createHmac, timingSafeEqual } from "node:crypto";
import { Router, type NextFunction, type Response } from "express";
import config from "../../config/env.js";
import { UnauthorizedError } from "../../errors/app.error.js";
import { isAdmin } from "../../middlewares/isAdmin.js";
import { isAuthenticated } from "../../middlewares/isAuthenticated.js";
import { uploadRateLimitMiddleware } from "../../middlewares/rateLimiting.middleware.js";
import { validate } from "../../middlewares/validate.js";
import type { TypedRequest } from "../../types/TypedRequest.js";
import asyncHandler from "../../util/async.handler.js";
import {
	confirmUploadSchema,
	requestUploadSignatureSchema,
	type ConfirmUploadInput,
	type RequestUploadSignatureInput,
} from "./upload-intent.schema.js";
import { UploadIntentService } from "./upload-intent.service.js";

const router = Router();

function timingSafeStringEqual(a: string, b: string): boolean {
	// Normalize to fixed-length digests so comparison does not leak length.
	const key = "upload-cleanup-cron-secret";
	const aDigest = createHmac("sha256", key).update(a).digest();
	const bDigest = createHmac("sha256", key).update(b).digest();
	return timingSafeEqual(aDigest, bDigest);
}

function requireCronSecret(req: TypedRequest<unknown>, _res: Response, next: NextFunction) {
	const expected = config.CRON_SECRET;
	const authHeader = req.headers.authorization;
	const provided =
		typeof authHeader === "string" && authHeader.startsWith("Bearer ")
			? authHeader.slice("Bearer ".length)
			: "";

	if (!expected || !provided || !timingSafeStringEqual(provided, expected)) {
		return next(new UnauthorizedError());
	}

	return next();
}

/**
 * Conditional auth: board_avatar signature issuance is admin-only.
 * form_image signature issuance is public (used by the public submission form).
 *
 * validate() runs before this middleware so req.validatedBody is available.
 */
const requireAdminForBoardAvatar = (
	req: TypedRequest<RequestUploadSignatureInput>,
	res: Response,
	next: NextFunction,
) => {
	if (req.validatedBody?.purpose !== "board_avatar") return next();
	void Promise.resolve(
		isAuthenticated(req, res, (err?: unknown) => {
			if (err) return next(err);
			return isAdmin(req, res, next);
		}),
	).catch(next);
};

// POST /api/v1/uploads/signature
router.post(
	"/signature",
	validate(requestUploadSignatureSchema, "body"),
	uploadRateLimitMiddleware,
	requireAdminForBoardAvatar,
	asyncHandler(
		async (
			req: TypedRequest<RequestUploadSignatureInput>,
			res: Response,
		) => {
			const result = await UploadIntentService.requestSignature(
				req.validatedBody!,
			);
			return res.status(201).json(result);
		},
	),
);

// POST /api/v1/uploads/confirm
router.post(
	"/confirm",
	validate(confirmUploadSchema, "body"),
	uploadRateLimitMiddleware,
	asyncHandler(
		async (req: TypedRequest<ConfirmUploadInput>, res: Response) => {
			const result = await UploadIntentService.confirmUpload(
				req.validatedBody!,
			);
			return res.json(result);
		},
	),
);

// GET /api/v1/uploads/cleanup
// Vercel Cron target. Guarded by CRON_SECRET (no user auth).
router.get(
	"/cleanup",
	requireCronSecret,
	asyncHandler(async (_req: TypedRequest<unknown>, res: Response) => {
		const summary = await UploadIntentService.runCleanup();
		return res.json({ data: summary });
	}),
);

export default router;
