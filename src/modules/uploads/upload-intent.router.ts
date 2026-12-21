import { Router, type NextFunction, type Response } from "express";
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

export default router;
