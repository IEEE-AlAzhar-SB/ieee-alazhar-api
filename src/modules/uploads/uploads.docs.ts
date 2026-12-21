import z from "../../util/zod.config.js";
import { registry } from "../../util/registry.js";
import {
	confirmUploadSchema,
	requestUploadSignatureSchema,
} from "./upload-intent.schema.js";
import {
	ALLOWED_IMAGE_FORMATS,
	UPLOAD_PURPOSES,
} from "./upload-intent.types.js";

const signedUploadDataSchema = z.object({
	provider: z.literal("cloudinary"),
	uploadUrl: z.string().url(),
	cloudName: z.string(),
	apiKey: z.string(),
	timestamp: z.number().int(),
	signature: z.string(),
	publicId: z.string(),
	folder: z.string(),
	tags: z.string(),
	overwrite: z.literal("false"),
	resourceType: z.literal("image"),
	uploadId: z.string(),
	maxBytes: z.number().int().positive(),
	allowedFormats: z.array(z.enum(ALLOWED_IMAGE_FORMATS)),
	expiresAt: z.string().datetime(),
});

const confirmedAssetSchema = z.object({
	uploadId: z.string(),
	publicId: z.string(),
	secureUrl: z.string().url(),
	assetId: z.string(),
	bytes: z.number().int().nonnegative(),
	format: z.string(),
	width: z.number().int().positive().optional(),
	height: z.number().int().positive().optional(),
	uploadedAt: z.string().datetime(),
});

registry.registerPath({
	method: "post",
	path: "/api/v1/uploads/signature",
	tags: ["Uploads"],
	summary: "Issue a signed direct-upload intent (Cloudinary)",
	description:
		"Creates a pending UploadIntent and returns a short-lived signed payload for direct browser-to-Cloudinary upload. " +
		"For purpose=form_image the form must exist, be active, within its time window, below capacity, and fieldKey must reference an image field (public). " +
		"For purpose=board_avatar the caller must be an authenticated admin. The server generates the one-time public_id; clients must not supply public_id/folder/tags.",
	request: {
		body: {
			content: {
				"application/json": {
					schema: requestUploadSignatureSchema,
				},
			},
		},
	},
	responses: {
		201: {
			description: "Signed upload payload issued",
			content: {
				"application/json": {
					schema: z.object({ data: signedUploadDataSchema }),
				},
			},
		},
		400: { description: "Invalid request payload" },
		401: { description: "Unauthorized (board_avatar only)" },
		403: { description: "Forbidden (board_avatar admin-only, or form not open)" },
		404: { description: "Form or field not found" },
		409: { description: "Form is full" },
		410: { description: "Form is closed or deadline passed" },
		429: { description: "Too many requests" },
		500: { description: "Internal server error" },
	},
});

registry.registerPath({
	method: "post",
	path: "/api/v1/uploads/confirm",
	tags: ["Uploads"],
	summary: "Confirm a direct upload against Cloudinary",
	description:
		"Verifies a pending UploadIntent against the Cloudinary Admin API (public_id, resource_type=image, allowed format, bytes <= expectedMaxBytes, https secure_url). " +
		"On success transitions pending -> confirmed, stores Cloudinary metadata as source of truth, and sets deleteAfter (form_image: uploadedAt + 180 days; board_avatar: null). " +
		"Idempotent for an already-confirmed/attached intent with the same publicId. The intent is identified by uploadId (not publicId alone).",
	request: {
		body: {
			content: {
				"application/json": {
					schema: confirmUploadSchema,
				},
			},
		},
	},
	responses: {
		200: {
			description: "Upload confirmed (or already confirmed/attached)",
			content: {
				"application/json": {
					schema: z.object({ data: confirmedAssetSchema }),
				},
			},
		},
		400: { description: "Invalid request or asset mismatch (mismatched asset is best-effort deleted)" },
		404: { description: "Upload intent not found" },
		409: { description: "Intent cannot be confirmed from its current status" },
		410: { description: "Upload intent expired" },
		429: { description: "Too many requests" },
		500: { description: "Internal server error" },
	},
});

// Keep reference so tree-shaking/bundlers don't drop the module before registry is read.
export const __uploadsDocPurpose = UPLOAD_PURPOSES;
