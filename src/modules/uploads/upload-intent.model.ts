import { Schema, model, type HydratedDocument } from "mongoose";
import {
	ALLOWED_IMAGE_FORMATS,
	UPLOAD_INTENT_STATUSES,
	UPLOAD_PURPOSES,
	type IUploadIntent,
} from "./upload-intent.types.js";

export type UploadIntentDocument = HydratedDocument<IUploadIntent>;

const attachedToSchema = new Schema(
	{
		formSlug: { type: String, required: true },
		fieldKey: { type: String, required: true },
		submissionId: { type: String, required: true },
	},
	{ _id: false },
);

const uploadIntentSchema = new Schema<UploadIntentDocument>(
	{
		purpose: { type: String, enum: UPLOAD_PURPOSES, required: true },
		publicId: { type: String, required: true, unique: true },
		folder: { type: String, required: true },
		tags: { type: [String], required: true, default: [] },
		expectedMaxBytes: { type: Number, required: true },
		allowedFormats: {
			type: [String],
			required: true,
			default: [...ALLOWED_IMAGE_FORMATS],
		},
		status: {
			type: String,
			enum: UPLOAD_INTENT_STATUSES,
			required: true,
			default: "pending",
		},

		formSlug: { type: String },
		formId: { type: Schema.Types.ObjectId, ref: "Form" },
		fieldKey: { type: String },

		uploadedAt: { type: Date },
		confirmedAt: { type: Date },
		attachedAt: { type: Date },
		expiresAt: { type: Date, required: true },
		deleteAfter: { type: Date, default: null },

		cloudinaryAssetId: { type: String },
		secureUrl: { type: String },
		bytes: { type: Number },
		format: { type: String },
		width: { type: Number },
		height: { type: Number },
		cloudinaryCreatedAt: { type: Date },

		attachedTo: { type: attachedToSchema },
	},
	{ timestamps: true },
);

// unique publicId is declared on the path (creates the index).
uploadIntentSchema.index({ status: 1, deleteAfter: 1 });
uploadIntentSchema.index({ status: 1, createdAt: 1 });
uploadIntentSchema.index({ purpose: 1, formSlug: 1, fieldKey: 1, status: 1 });

export const UploadIntentModel = model<UploadIntentDocument>(
	"UploadIntent",
	uploadIntentSchema,
	"upload_intents",
);
