export const UPLOAD_PURPOSES = ["form_image", "board_avatar"] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

export const UPLOAD_INTENT_STATUSES = [
	"pending",
	"confirmed",
	"attached",
	"expired",
	"deleted",
] as const;
export type UploadIntentStatus = (typeof UPLOAD_INTENT_STATUSES)[number];

export const ALLOWED_IMAGE_FORMATS = [
	"jpg",
	"jpeg",
	"png",
	"webp",
] as const;
export type AllowedImageFormat = (typeof ALLOWED_IMAGE_FORMATS)[number];

// Mirrors the multer limit used by the legacy multipart flow.
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const INTENT_TTL_MS = 15 * 60 * 1000; // 15 minutes (Cloudinary signed-upload sig is valid 1h)
export const FORM_IMAGE_DELETE_AFTER_DAYS = 180;

export interface IUploadIntent {
	purpose: UploadPurpose;
	publicId: string;
	folder: string;
	tags: string[];
	expectedMaxBytes: number;
	allowedFormats: readonly string[];
	status: UploadIntentStatus;

	formSlug?: string;
	formId?: import("mongoose").Types.ObjectId;
	fieldKey?: string;

	uploadedAt?: Date;
	confirmedAt?: Date;
	attachedAt?: Date;
	expiresAt: Date;
	// null means "never auto-delete" (board avatars). Date means eligible for cleanup.
	deleteAfter: Date | null;

	cloudinaryAssetId?: string;
	secureUrl?: string;
	bytes?: number;
	format?: string;
	width?: number;
	height?: number;
	cloudinaryCreatedAt?: Date;

	attachedTo?: {
		formSlug: string;
		fieldKey: string;
		submissionId: string;
	};

	createdAt: Date;
	updatedAt: Date;
}

export interface SignedUploadResponse {
	provider: "cloudinary";
	uploadUrl: string;
	cloudName: string;
	apiKey: string;
	timestamp: number;
	signature: string;
	publicId: string;
	folder: string;
	tags: string;
	/** String "false" to match the exact signed Cloudinary param value. */
	overwrite: "false";
	resourceType: "image";
	uploadId: string;
	maxBytes: number;
	allowedFormats: string[];
	expiresAt: string;
}

export interface ConfirmedAssetMetadata {
	uploadId: string;
	publicId: string;
	secureUrl: string;
	assetId: string;
	bytes: number;
	format: string;
	width?: number;
	height?: number;
	uploadedAt: string;
}
