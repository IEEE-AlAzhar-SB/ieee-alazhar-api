import z from "../../util/zod.config.js";
import { UPLOAD_PURPOSES } from "./upload-intent.types.js";

const purposeSchema = z.enum(UPLOAD_PURPOSES);

export const requestUploadSignatureSchema = z
	.object({
		purpose: purposeSchema,
		formSlug: z.string().min(1).max(200).optional(),
		fieldKey: z.string().min(1).max(200).optional(),
	})
	.superRefine((data, ctx) => {
		if (data.purpose === "form_image") {
			if (!data.formSlug) {
				ctx.addIssue({
					code: "custom",
					message: "formSlug is required for form_image uploads",
					path: ["formSlug"],
				});
			}
			if (!data.fieldKey) {
				ctx.addIssue({
					code: "custom",
					message: "fieldKey is required for form_image uploads",
					path: ["fieldKey"],
				});
			}
		}
	});

export const confirmUploadSchema = z.object({
	uploadId: z.string().min(1),
	publicId: z.string().min(1),
});

export type RequestUploadSignatureInput = z.infer<
	typeof requestUploadSignatureSchema
>;
export type ConfirmUploadInput = z.infer<typeof confirmUploadSchema>;
