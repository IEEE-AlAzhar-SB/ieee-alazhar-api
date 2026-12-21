import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import cloudinary from "../../config/cloudinary.js";
import config from "../../config/env.js";
import {
	AppError,
	ConflictError,
	ForbiddenError,
	GoneError,
	NotFoundError,
	UnprocessableEntityError,
	ValidationError,
} from "../../errors/app.error.js";
import { toPublicFormDTO } from "../forms/form/form.dto.js";
import { FormModel } from "../forms/form/form.model.js";
import UploadService from "../upload/upload.service.js";
import { UploadIntentModel } from "./upload-intent.model.js";
import type {
	ConfirmUploadInput,
	RequestUploadSignatureInput,
} from "./upload-intent.schema.js";
import {
	ALLOWED_IMAGE_FORMATS,
	FORM_IMAGE_DELETE_AFTER_DAYS,
	INTENT_TTL_MS,
	MAX_IMAGE_BYTES,
	type ConfirmedAssetMetadata,
	type SignedUploadResponse,
	type UploadIntentStatus,
} from "./upload-intent.types.js";

const UPLOAD_URL_BASE = "https://api.cloudinary.com/v1_1";

function buildUploadUrl(): string {
	return `${UPLOAD_URL_BASE}/${config.CLOUDINARY_CLOUD_NAME}/image/upload`;
}

function asAllowedFormat(format: string): (typeof ALLOWED_IMAGE_FORMATS)[number] | null {
	const normalized = format.toLowerCase();
	return (ALLOWED_IMAGE_FORMATS as readonly string[]).includes(normalized)
		? (normalized as (typeof ALLOWED_IMAGE_FORMATS)[number])
		: null;
}

function assertCloudinaryConfig() {
	if (!config.CLOUDINARY_API_SECRET || !config.CLOUDINARY_API_KEY || !config.CLOUDINARY_CLOUD_NAME) {
		throw new AppError("Cloudinary is not configured", 500);
	}
}

function computeDeleteAfter(uploadedAt: Date, purpose: "form_image" | "board_avatar"): Date | null {
	if (purpose === "board_avatar") return null;
	return new Date(uploadedAt.getTime() + FORM_IMAGE_DELETE_AFTER_DAYS * 24 * 60 * 60 * 1000);
}

function assertIntentOwnership(
	intent: { purpose: string; formSlug?: string; formId?: Types.ObjectId; fieldKey?: string; status: string; expiresAt: Date },
	input: { purpose: "form_image" | "board_avatar"; formSlug?: string; fieldKey?: string },
): void {
	if (intent.purpose !== input.purpose) {
		throw new ValidationError("Upload intent purpose mismatch");
	}
	if (input.purpose === "form_image") {
		if (!intent.formSlug || intent.formSlug !== input.formSlug) {
			throw new ValidationError("Upload intent formSlug mismatch");
		}
		if (!intent.fieldKey || intent.fieldKey !== input.fieldKey) {
			throw new ValidationError("Upload intent fieldKey mismatch");
		}
	}
}

async function requestSignature(
	input: RequestUploadSignatureInput,
): Promise<{ data: SignedUploadResponse }> {
	assertCloudinaryConfig();

	const now = new Date();
	const expiresAt = new Date(now.getTime() + INTENT_TTL_MS);
	const timestamp = Math.floor(now.getTime() / 1000);

	let folder: string;
	let tags: string[];
	let publicId: string;
	let formId: Types.ObjectId | undefined;
	let formSlug: string | undefined;
	let fieldKey: string | undefined;

	if (input.purpose === "form_image") {
		// formSlug/fieldKey are enforced by schema for form_image, but keep TS/runtime safe.
		if (!input.formSlug || !input.fieldKey) {
			throw new ValidationError("formSlug and fieldKey are required for form_image uploads");
		}

		const form = await FormModel.findOne({ slug: input.formSlug }).lean();
		if (!form) throw new NotFoundError("Form");

		const gate = toPublicFormDTO(form);
		if (!gate.submittable) {
			if (gate.capacityReached) {
				throw new ConflictError("Registration is full");
			}
			if (form.status !== "active") {
				throw new GoneError(
					form.status === "closed"
						? "Registration for this event is closed"
						: "This form is not currently accepting submissions",
				);
			}
			if (form.opensAt && form.opensAt > now) {
				throw new ForbiddenError("Registration has not opened yet");
			}
			if (form.closesAt && form.closesAt < now) {
				throw new GoneError("The registration deadline has passed");
			}
			throw new ForbiddenError("Form is not currently accepting submissions");
		}

		const field = form.fields.find((f) => f.key === input.fieldKey);
		if (!field) {
			throw new NotFoundError("Field");
		}
		// The image field type is introduced by the form-image feature; compare as string to
		// remain compatible with strict FieldType unions that may not include it yet.
		if ((field.type as string) !== "image") {
			throw new ValidationError(`Field "${input.fieldKey}" is not an image field`);
		}

		formId = form._id;
		formSlug = form.slug;
		fieldKey = field.key;
		folder = `forms/${formSlug}/${fieldKey}`;
		tags = ["form_upload", "pending", `form:${formSlug}`, `field:${fieldKey}`];
		publicId = `${folder}/${randomUUID()}`;
	} else {
		// board_avatar - admin-only (enforced at router). No form binding.
		folder = "board/avatars";
		tags = ["board_avatar", "pending"];
		publicId = `${folder}/${randomUUID()}`;
	}

	const paramsToSign: Record<string, string | number> = {
		timestamp,
		public_id: publicId,
		folder,
		tags: tags.join(","),
		overwrite: "false",
	};

	// cloudinary.utils.api_sign_request sorts params alphabetically and appends api_secret
	// with NO delimiter (SHA-1 default). Excludes file/api_key/cloud_name/resource_type.
	const signature = cloudinary.utils.api_sign_request(
		paramsToSign,
		config.CLOUDINARY_API_SECRET,
	);

	const intent = await UploadIntentModel.create({
		purpose: input.purpose,
		publicId,
		folder,
		tags,
		expectedMaxBytes: MAX_IMAGE_BYTES,
		allowedFormats: [...ALLOWED_IMAGE_FORMATS],
		status: "pending",
		expiresAt,
		deleteAfter: null,
		...(formId ? { formId } : {}),
		...(formSlug ? { formSlug } : {}),
		...(fieldKey ? { fieldKey } : {}),
	});

	return {
		data: {
			provider: "cloudinary",
			uploadUrl: buildUploadUrl(),
			cloudName: config.CLOUDINARY_CLOUD_NAME,
			apiKey: config.CLOUDINARY_API_KEY,
			timestamp,
			signature,
			publicId,
			folder,
			tags: tags.join(","),
			overwrite: "false",
			resourceType: "image",
			uploadId: String(intent._id),
			maxBytes: MAX_IMAGE_BYTES,
			allowedFormats: [...ALLOWED_IMAGE_FORMATS],
			expiresAt: expiresAt.toISOString(),
		},
	};
}

async function fetchCloudinaryResource(publicId: string) {
	try {
		return (await cloudinary.api.resource(publicId, {
			resource_type: "image",
			type: "upload",
		})) as {
			public_id?: string;
			asset_id?: string;
			secure_url?: string;
			bytes?: number;
			format?: string;
			width?: number;
			height?: number;
			created_at?: string;
			resource_type?: string;
		};
	} catch (err: unknown) {
		// Cloudinary SDK throws an object with http_code/error; treat not-found as validation failure.
		const httpCode =
			typeof err === "object" && err !== null && "http_code" in err
				? (err as { http_code?: unknown }).http_code
				: undefined;
		if (httpCode === 404) {
			throw new ValidationError("Uploaded asset not found at provider");
		}
		const extractMessage = (value: unknown): string => {
			if (typeof value === "string") return value;
			if (value && typeof value === "object") {
				const obj = value as Record<string, unknown>;
				const nested =
					(typeof obj.message === "string" && obj.message) ||
					(typeof obj.error === "string" && obj.error) ||
					(obj.message ? extractMessage(obj.message) : "") ||
					(obj.error ? extractMessage(obj.error) : "");
				if (nested) return nested;
				try {
					return JSON.stringify(value);
				} catch {
					return String(value);
				}
			}
			return String(value);
		};
		const message = extractMessage(err);
		console.error("[uploads.confirm] cloudinary resource lookup failed", {
			publicId,
			httpCode,
			message,
			err,
		});
		throw new AppError(`Cloudinary verification failed: ${message}`, 502);
	}
}

function toConfirmedMetadata(intent: {
	_id: Types.ObjectId;
	publicId: string;
	secureUrl?: string;
	cloudinaryAssetId?: string;
	bytes?: number;
	format?: string;
	width?: number;
	height?: number;
	uploadedAt?: Date;
}): ConfirmedAssetMetadata {
	if (
		!intent.secureUrl ||
		!intent.cloudinaryAssetId ||
		typeof intent.bytes !== "number" ||
		!intent.format ||
		!intent.uploadedAt
	) {
		throw new AppError("Confirmed upload intent is missing asset metadata", 500);
	}
	return {
		uploadId: String(intent._id),
		publicId: intent.publicId,
		secureUrl: intent.secureUrl,
		assetId: intent.cloudinaryAssetId,
		bytes: intent.bytes,
		format: intent.format,
		uploadedAt: intent.uploadedAt.toISOString(),
		...(typeof intent.width === "number" ? { width: intent.width } : {}),
		...(typeof intent.height === "number" ? { height: intent.height } : {}),
	};
}

async function confirmUpload(
	input: ConfirmUploadInput,
): Promise<{ data: ConfirmedAssetMetadata }> {
	assertCloudinaryConfig();

	if (!Types.ObjectId.isValid(input.uploadId)) {
		throw new ValidationError("Invalid uploadId");
	}

	const intent = await UploadIntentModel.findById(input.uploadId);
	if (!intent) throw new NotFoundError("Upload intent");

	// Identify by uploadId, but require the publicId to match the intent to prevent
	// confirming/adopting an arbitrary asset against a known intent id.
	if (intent.publicId !== input.publicId) {
		throw new ValidationError("publicId does not match upload intent");
	}

	// Idempotent: already confirmed/attached for the same publicId returns stored metadata.
	if (intent.status === "confirmed" || intent.status === "attached") {
		return { data: toConfirmedMetadata(intent) };
	}

	if (intent.status !== "pending") {
		throw new ConflictError(`Upload intent cannot be confirmed from status "${intent.status}"`);
	}

	if (intent.expiresAt.getTime() <= Date.now()) {
		const expired = await UploadIntentModel.updateOne(
			{ _id: intent._id, status: "pending" },
			{ $set: { status: "expired" } },
		);
		if (expired.modifiedCount === 1) {
			throw new GoneError("Upload intent has expired");
		}
		// Status changed between read and expiry transition; re-read for idempotent/accurate outcome.
		const fresh = await UploadIntentModel.findById(intent._id).lean();
		if (!fresh) throw new NotFoundError("Upload intent");
		if (fresh.publicId !== input.publicId) {
			throw new ValidationError("publicId does not match upload intent");
		}
		if (fresh.status === "confirmed" || fresh.status === "attached") {
			return {
				data: toConfirmedMetadata(fresh as unknown as {
					_id: Types.ObjectId;
					publicId: string;
					secureUrl?: string;
					cloudinaryAssetId?: string;
					bytes?: number;
					format?: string;
					width?: number;
					height?: number;
					uploadedAt?: Date;
				}),
			};
		}
		if (fresh.status === "expired") {
			throw new GoneError("Upload intent has expired");
		}
		throw new ConflictError(`Upload intent cannot be confirmed from status "${fresh.status}"`);
	}

	const resource = await fetchCloudinaryResource(intent.publicId);

	const resourcePublicId = resource.public_id;
	const secureUrl = resource.secure_url;
	const bytes = resource.bytes;
	const formatRaw = resource.format;
	const resourceType = resource.resource_type;
	const assetId = resource.asset_id;

	const format = typeof formatRaw === "string" ? asAllowedFormat(formatRaw) : null;

	const mismatch = (reason: string): never => {
		// Best-effort delete of the just-uploaded asset; never mask the original validation error.
		void UploadService.deleteImage(intent.publicId).catch((err) => {
			console.error("[uploads.confirm] failed to delete mismatched asset", {
				publicId: intent.publicId,
				err,
			});
		});
		throw new ValidationError(reason);
	};

	if (resourcePublicId !== intent.publicId) {
		return mismatch("Cloudinary resource public_id mismatch");
	}
	if (resourceType !== "image") {
		return mismatch("Uploaded resource must be an image");
	}
	if (!format) {
		return mismatch("Uploaded image format is not allowed");
	}
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
		return mismatch("Cloudinary resource is missing a valid byte size");
	}
	if (bytes > intent.expectedMaxBytes) {
		return mismatch("Uploaded image exceeds the maximum allowed size");
	}
	if (typeof secureUrl !== "string" || !secureUrl.startsWith("https://")) {
		return mismatch("Cloudinary resource is missing a secure HTTPS URL");
	}
	if (typeof assetId !== "string" || assetId.length === 0) {
		return mismatch("Cloudinary resource is missing asset_id");
	}

	const uploadedAt = resource.created_at ? new Date(resource.created_at) : new Date();
	if (Number.isNaN(uploadedAt.getTime())) {
		return mismatch("Cloudinary resource has an invalid created_at timestamp");
	}

	// Persist Cloudinary-returned metadata as source of truth. Atomic transition prevents
	// double-confirm races: only one concurrent caller can move pending -> confirmed.
	const confirmedAt = new Date();
	const deleteAfter = computeDeleteAfter(uploadedAt, intent.purpose);
	const setFields: Record<string, unknown> = {
		status: "confirmed",
		uploadedAt,
		confirmedAt,
		deleteAfter,
		cloudinaryAssetId: assetId,
		secureUrl,
		bytes,
		format,
		cloudinaryCreatedAt: uploadedAt,
	};
	if (typeof resource.width === "number") setFields.width = resource.width;
	if (typeof resource.height === "number") setFields.height = resource.height;

	const confirmed = await UploadIntentModel.findOneAndUpdate(
		{ _id: intent._id, status: "pending" },
		{ $set: setFields },
		{ new: true },
	);

	if (!confirmed) {
		// Another caller won the race or status changed; re-read for idempotent response.
		const fresh = await UploadIntentModel.findById(intent._id).lean();
		if (!fresh) throw new NotFoundError("Upload intent");
		if (fresh.publicId !== input.publicId) {
			throw new ValidationError("publicId does not match upload intent");
		}
		if (fresh.status === "confirmed" || fresh.status === "attached") {
			return {
				data: toConfirmedMetadata(fresh as unknown as {
					_id: Types.ObjectId;
					publicId: string;
					secureUrl?: string;
					cloudinaryAssetId?: string;
					bytes?: number;
					format?: string;
					width?: number;
					height?: number;
					uploadedAt?: Date;
				}),
			};
		}
		throw new ConflictError(`Upload intent cannot be confirmed from status "${fresh.status}"`);
	}

	return { data: toConfirmedMetadata(confirmed) };
}

export interface AttachUploadContext {
	formSlug: string;
	fieldKey: string;
	submissionId: string;
}

/**
 * Conditionally marks a confirmed upload as attached to a submission/value owner.
 * Only transitions confirmed -> attached, and only when the intent belongs to the
 * given form/field and is not already attached. Returns true when this call performed
 * the attachment; false when no eligible intent was attached.
 */
async function markAttached(
	uploadIdOrPublicId: string,
	context: AttachUploadContext,
): Promise<boolean> {
	const lookup = Types.ObjectId.isValid(uploadIdOrPublicId)
		? { _id: new Types.ObjectId(uploadIdOrPublicId) }
		: { publicId: uploadIdOrPublicId };

	const result = await UploadIntentModel.updateOne(
		{
			...lookup,
			status: "confirmed",
			purpose: "form_image",
			formSlug: context.formSlug,
			fieldKey: context.fieldKey,
			// not already attached (defensive; status guard already implies this)
			attachedAt: { $exists: false },
		},
		{
			$set: {
				status: "attached",
				attachedAt: new Date(),
				attachedTo: {
					formSlug: context.formSlug,
					fieldKey: context.fieldKey,
					submissionId: context.submissionId,
				},
				// Retain the retention deadline (uploadedAt+180d) so cleanup can remove the asset after expiry.
				// Board avatars never get deleteAfter set (null at confirm) and are excluded by cleanup policy.
			},
		},
	);

	return result.modifiedCount === 1;
}

/**
 * Compensating rollback for a failed downstream write after attachment.
 * Only releases an attachment that matches the provided context.
 */
async function releaseAttachment(
	uploadIdOrPublicId: string,
	context: AttachUploadContext,
): Promise<boolean> {
	const lookup = Types.ObjectId.isValid(uploadIdOrPublicId)
		? { _id: new Types.ObjectId(uploadIdOrPublicId) }
		: { publicId: uploadIdOrPublicId };

	const intent = await UploadIntentModel.findOne({
		...lookup,
		status: "attached",
		purpose: "form_image",
		"attachedTo.formSlug": context.formSlug,
		"attachedTo.fieldKey": context.fieldKey,
		"attachedTo.submissionId": context.submissionId,
	});
	if (!intent) return false;

	intent.status = "confirmed";
	intent.deleteAfter = intent.uploadedAt
		? computeDeleteAfter(intent.uploadedAt, "form_image")
		: computeDeleteAfter(new Date(), "form_image");
	// clear attachment markers
	intent.set("attachedAt", undefined);
	intent.set("attachedTo", undefined);
	await intent.save();
	return true;
}

export type GetConfirmedAssetContext =
	| { purpose: "form_image"; formSlug: string; fieldKey: string }
	| { purpose: "board_avatar" };

/**
 * Returns a confirmed (or attached) asset for a known context. Used by dependents
 * (board service / submission service) to verify an uploaded asset belongs to the
 * expected purpose/context before persisting a reference.
 */
async function getConfirmedAsset(
	publicId: string,
	context: GetConfirmedAssetContext,
): Promise<ConfirmedAssetMetadata> {
	const query: Record<string, unknown> = {
		publicId,
		status: { $in: ["confirmed", "attached"] },
		purpose: context.purpose,
	};
	if (context.purpose === "form_image") {
		query.formSlug = context.formSlug;
		query.fieldKey = context.fieldKey;
	}

	const intent = await UploadIntentModel.findOne(query).lean();
	if (!intent) {
		throw new NotFoundError("Confirmed upload");
	}
	return toConfirmedMetadata(intent as unknown as {
		_id: Types.ObjectId;
		publicId: string;
		secureUrl?: string;
		cloudinaryAssetId?: string;
		bytes?: number;
		format?: string;
		width?: number;
		height?: number;
		uploadedAt?: Date;
	});
}

/**
 * Admin/provider delete wrapper (kept inside uploads module). Reuses existing
 * upload.service deleteImage for the actual Cloudinary destroy call.
 */
async function deleteCloudinaryImage(publicId: string): Promise<void> {
	await UploadService.deleteImage(publicId);
}

const CLOUDINARY_DELETE_BATCH_SIZE = 100;

/**
 * Batch admin delete wrapper (kept inside uploads module). Chunks to Cloudinary's
 * max 100 public_ids per delete_resources call. Partial failures throw so callers
 * (cron cleanup) can retry; callers should mark only successfully-deleted intents.
 */
async function deleteCloudinaryImages(publicIds: string[]): Promise<void> {
	if (publicIds.length === 0) return;
	assertCloudinaryConfig();

	for (let i = 0; i < publicIds.length; i += CLOUDINARY_DELETE_BATCH_SIZE) {
		const chunk = publicIds.slice(i, i + CLOUDINARY_DELETE_BATCH_SIZE);
		const result = (await cloudinary.api.delete_resources(chunk, {
			resource_type: "image",
		})) as { deleted?: Record<string, string> };

		const deleted = result.deleted ?? {};
		const failed = chunk.filter((id) => deleted[id] !== "deleted" && deleted[id] !== "not_found");
		if (failed.length > 0) {
			throw new AppError(
				`Failed to delete some Cloudinary assets: ${failed.slice(0, 5).join(", ")}`,
				502,
			);
		}
	}
}

const CLEANUP_BATCH_LIMIT = 100;
const BOARD_AVATAR_STALE_MS = 24 * 60 * 60 * 1000;

export type CleanupSummary = {
	expiredPending: number;
	deletedOrphans: number;
	deletedExpiredFormImages: number;
	failed: number;
};

type IntentRef = { _id: Types.ObjectId; publicId: string };

async function deleteCloudinaryAndMark(
	intents: IntentRef[],
	markStatus: "deleted" | "expired",
	eligibleStatuses: readonly UploadIntentStatus[],
): Promise<{ succeeded: number; failed: number }> {
	if (intents.length === 0) return { succeeded: 0, failed: 0 };

	try {
		await deleteCloudinaryImages(intents.map((i) => i.publicId));
	} catch (err) {
		console.error("[uploads.cleanup] cloudinary batch delete failed", {
			count: intents.length,
			publicIds: intents.map((i) => i.publicId),
			err,
		});
		return { succeeded: 0, failed: intents.length };
	}

	// Cloudinary confirmed ok/not_found for the whole batch; only then mark DB rows.
	const result = await UploadIntentModel.updateMany(
		{ _id: { $in: intents.map((i) => i._id) }, status: { $in: [...eligibleStatuses] } },
		{ $set: { status: markStatus } },
	);

	// The assets are gone (cloudinary confirmed); treat the full batch as succeeded even if a
	// concurrent worker already transitioned some rows (idempotent rerun safety).
	void result;
	return { succeeded: intents.length, failed: 0 };
}

/**
 * Bounded, idempotent cleanup for upload intents. Safe to rerun.
 *
 * Policy:
 * - form_image: delete Cloudinary asset + mark deleted when deleteAfter != null && deleteAfter <= now
 *   (covers attached form images at uploadedAt+180d and confirmed-but-unattached form images whose
 *   deleteAfter was set). Attached form images are only removed by this retention rule (never early).
 * - form_image: expire/delete pending intents whose expiresAt <= now and were never confirmed.
 *   Best-effort Cloudinary delete in case bytes landed; only mark expired when delete confirms ok/not_found.
 * - board_avatar: NEVER auto-delete attached board avatars (status==="attached"). Only delete/expire
 *   unattached board_avatar intents (pending/confirmed) when stale (createdAt older than 24h) —
 *   best-effort Cloudinary delete then mark deleted when delete confirms ok/not_found.
 */
async function runCleanup(now: Date = new Date()): Promise<CleanupSummary> {
	const summary: CleanupSummary = {
		expiredPending: 0,
		deletedOrphans: 0,
		deletedExpiredFormImages: 0,
		failed: 0,
	};

	const staleBefore = new Date(now.getTime() - BOARD_AVATAR_STALE_MS);

	// 1) Pending form_image intents that expired and were never confirmed.
	const expiredPendingFormImages = await UploadIntentModel.find(
		{
			purpose: "form_image",
			status: "pending",
			expiresAt: { $lte: now },
		},
		{ _id: 1, publicId: 1 },
	)
		.sort({ expiresAt: 1 })
		.limit(CLEANUP_BATCH_LIMIT)
		.lean();

	{
		const res = await deleteCloudinaryAndMark(
			expiredPendingFormImages.map((i) => ({ _id: i._id, publicId: i.publicId })),
			"expired",
			["pending"],
		);
		summary.expiredPending += res.succeeded;
		summary.failed += res.failed;
	}

	// 2) Form images past retention (deleteAfter due). Includes attached form images at
	// uploadedAt+180d and confirmed-but-unattached form images whose deleteAfter was set.
	const dueFormImages = await UploadIntentModel.find(
		{
			purpose: "form_image",
			status: { $in: ["confirmed", "attached"] },
			deleteAfter: { $ne: null, $lte: now },
		},
		{ _id: 1, publicId: 1, status: 1 },
	)
		.sort({ deleteAfter: 1 })
		.limit(CLEANUP_BATCH_LIMIT)
		.lean();

	const dueAttached = dueFormImages.filter((i) => i.status === "attached");
	const dueOrphans = dueFormImages.filter((i) => i.status === "confirmed");

	{
		const res = await deleteCloudinaryAndMark(
			dueOrphans.map((i) => ({ _id: i._id, publicId: i.publicId })),
			"deleted",
			["confirmed"],
		);
		summary.deletedOrphans += res.succeeded;
		summary.failed += res.failed;
	}

	{
		const res = await deleteCloudinaryAndMark(
			dueAttached.map((i) => ({ _id: i._id, publicId: i.publicId })),
			"deleted",
			["attached"],
		);
		summary.deletedExpiredFormImages += res.succeeded;
		summary.failed += res.failed;
	}

	// 3) Stale unattached board_avatar intents (pending/confirmed), older than 24h.
	// NEVER auto-delete attached board avatars with null deleteAfter (live profile photos).
	const staleBoardAvatars = await UploadIntentModel.find(
		{
			purpose: "board_avatar",
			status: { $in: ["pending", "confirmed"] },
			createdAt: { $lte: staleBefore },
		},
		{ _id: 1, publicId: 1, status: 1 },
	)
		.sort({ createdAt: 1 })
		.limit(CLEANUP_BATCH_LIMIT)
		.lean();

	const staleBoardPending = staleBoardAvatars.filter((i) => i.status === "pending");
	const staleBoardConfirmed = staleBoardAvatars.filter((i) => i.status === "confirmed");

	{
		const res = await deleteCloudinaryAndMark(
			staleBoardPending.map((i) => ({ _id: i._id, publicId: i.publicId })),
			"expired",
			["pending"],
		);
		summary.expiredPending += res.succeeded;
		summary.failed += res.failed;
	}

	{
		const res = await deleteCloudinaryAndMark(
			staleBoardConfirmed.map((i) => ({ _id: i._id, publicId: i.publicId })),
			"deleted",
			["confirmed"],
		);
		summary.deletedOrphans += res.succeeded;
		summary.failed += res.failed;
	}

	return summary;
}

export const UploadIntentService = {
	requestSignature,
	confirmUpload,
	markAttached,
	releaseAttachment,
	getConfirmedAsset,
	deleteCloudinaryImage,
	deleteCloudinaryImages,
	runCleanup,
	// exported for tests/future callers that need to validate ownership explicitly
	_assertIntentOwnership: assertIntentOwnership,
} as const;
