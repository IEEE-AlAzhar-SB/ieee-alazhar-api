import { Router, type Response } from "express";
import { Types } from "mongoose";

import asyncHandler from "../../../util/async.handler.js";
import { validate } from "../../../middlewares/validate.js";
import { httpCache } from "../../../middlewares/http.caching.js";
import { generalRateLimitMiddleware } from "../../../middlewares/rateLimiting.middleware.js";
import type { TypedRequest } from "../../../types/TypedRequest.js";
import { FormService } from "../../forms/form/form.service.js";
import { toAdminFormDTO } from "../../forms/form/form.dto.js";
import {
  createFormSchema,
  updateFormMetaSchema,
  addFieldSchema,
  updateFieldSchema,
  transitionStatusSchema,
  slugParamsSchema,
  fieldKeyParamsSchema,
  reorderFieldsSchema,
  createSectionSchema,
  updateSectionSchema,
  sectionKeyParamsSchema,
  reorderSectionsSchema,
  updateUniquenessSchema,
  type CreateFormInput,
  type UpdateFormMetaInput,
  type AddFieldInput,
  type UpdateFieldInput,
  type TransitionStatusInput,
  type ReorderFieldsInput,
  type SlugParams,
  type FieldKeyParams,
  type CreateSectionInput,
  type UpdateSectionInput,
  type SectionKeyParams,
  type ReorderSectionsInput,
  type UpdateUniquenessInput,
} from "../../forms/form/form.schema.js";
import { SYSTEM_EMAIL_KEY } from "../../forms/form/form.types.js";
import appEmitter, {
  CACHE_EVENTS,
} from "../../../infra/cache/cache.events.js";

const router = Router();

// POST /api/v1/admin/forms — create a form
router.post(
  "/",
  validate(createFormSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(async (req: TypedRequest<CreateFormInput>, res: Response) => {
    const createdBy = new Types.ObjectId(req.user!.id);
    const form = await FormService.create(req.validatedBody!, createdBy);
    res.status(201).json({ data: toAdminFormDTO(form) });
  }),
);

// GET /api/v1/admin/forms — list all forms, newest first
router.get(
  "/",
  httpCache({ strategy: "no-store" }),
  generalRateLimitMiddleware,
  asyncHandler(async (_req: Request, res: Response) => {
    const forms = await FormService.list();
    res.json({ data: forms.map(toAdminFormDTO) });
  }),
);

// GET /api/v1/admin/forms/:slug — admin form detail (full field data)
router.get(
  "/:slug",
  validate(slugParamsSchema, "params"),
  httpCache({ strategy: "no-store" }),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<unknown, SlugParams>, res: Response) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.getBySlug(slug, {
        includePrivateData: true,
      });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// PATCH /api/v1/admin/forms/:slug — update form metadata
router.patch(
  "/:slug",
  validate(slugParamsSchema, "params"),
  validate(updateFormMetaSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (
      req: TypedRequest<UpdateFormMetaInput, SlugParams>,
      res: Response,
    ) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.updateMeta(slug, req.validatedBody!);
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// DELETE /api/v1/admin/forms/:slug — delete a form
router.delete(
  "/:slug",
  validate(slugParamsSchema, "params"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<unknown, SlugParams>, res: Response) => {
      const { slug } = req.validatedParams!;
      await FormService.remove(slug);
      appEmitter.emitEvent(CACHE_EVENTS.FORM_DELETED, { slug });
      res.sendStatus(204);
    },
  ),
);

// PATCH /api/v1/admin/forms/:slug/status — state machine transition
router.patch(
  "/:slug/status",
  validate(slugParamsSchema, "params"),
  validate(transitionStatusSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (
      req: TypedRequest<TransitionStatusInput, SlugParams>,
      res: Response,
    ) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.transitionStatus(
        slug,
        req.validatedBody!.status,
      );
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// GET /api/v1/admin/forms/:slug/uniqueness — get form uniqueness config
router.get(
  "/:slug/uniqueness",
  validate(slugParamsSchema, "params"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<unknown, SlugParams>, res: Response) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.getBySlug(slug, {
        includePrivateData: true,
      });
      res.json({ data: { uniqueness: form.uniqueness } });
    },
  ),
);

// PATCH /api/v1/admin/forms/:slug/uniqueness — update form uniqueness config
router.patch(
  "/:slug/uniqueness",
  validate(slugParamsSchema, "params"),
  validate(updateUniquenessSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (
      req: TypedRequest<UpdateUniquenessInput, SlugParams>,
      res: Response,
    ) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.updateUniqueness(
        slug,
        req.validatedBody!.identityFields,
      );
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// POST /api/v1/admin/forms/:slug/fields — add a field
router.post(
  "/:slug/fields",
  validate(slugParamsSchema, "params"),
  validate(addFieldSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<AddFieldInput, SlugParams>, res: Response) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.addField(slug, req.validatedBody!);
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.status(201).json({ data: toAdminFormDTO(form) });
    },
  ),
);

// PATCH /api/v1/admin/forms/:slug/fields/:fieldKey — update display props
router.patch(
  "/:slug/fields/:fieldKey",
  validate(fieldKeyParamsSchema, "params"),
  validate(updateFieldSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (
      req: TypedRequest<UpdateFieldInput, FieldKeyParams>,
      res: Response,
    ) => {
      const { slug, fieldKey } = req.validatedParams!;
      const result = await FormService.updateField(
        slug,
        fieldKey,
        req.validatedBody!,
      );
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({
        data: toAdminFormDTO(result.form),
        warnings: result.warnings,
      });
    },
  ),
);

// DELETE /api/v1/admin/forms/:slug/fields/:fieldKey — remove a field
router.delete(
  "/:slug/fields/:fieldKey",
  validate(fieldKeyParamsSchema, "params"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<unknown, FieldKeyParams>, res: Response) => {
      const { slug, fieldKey } = req.validatedParams!;
      const form = await FormService.removeField(slug, fieldKey);
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// POST /api/v1/admin/forms/:slug/fields/reorder — reorder all fields
router.post(
  "/:slug/fields/reorder",
  validate(slugParamsSchema, "params"),
  validate(reorderFieldsSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (
      req: TypedRequest<ReorderFieldsInput, SlugParams>,
      res: Response,
    ) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.reorderFields(
        slug,
        req.validatedBody!.orderedKeys,
      );
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// POST /api/v1/admin/forms/:slug/sections — add a section
router.post(
  "/:slug/sections",
  validate(slugParamsSchema, "params"),
  validate(createSectionSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<CreateSectionInput, SlugParams>, res: Response) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.addSection(
        slug,
        req.validatedBody!.title,
        req.validatedBody!.description,
        req.validatedBody!.order,
      );
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.status(201).json({ data: toAdminFormDTO(form) });
    },
  ),
);

// POST /api/v1/admin/forms/:slug/sections/reorder — reorder all sections
router.post(
  "/:slug/sections/reorder",
  validate(slugParamsSchema, "params"),
  validate(reorderSectionsSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<ReorderSectionsInput, SlugParams>, res: Response) => {
      const { slug } = req.validatedParams!;
      const form = await FormService.reorderSections(
        slug,
        req.validatedBody!.orderedKeys,
      );
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// PATCH /api/v1/admin/forms/:slug/sections/:sectionKey — update a section
router.patch(
  "/:slug/sections/:sectionKey",
  validate(sectionKeyParamsSchema, "params"),
  validate(updateSectionSchema, "body"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<UpdateSectionInput, SectionKeyParams>, res: Response) => {
      const { slug, sectionKey } = req.validatedParams!;
      const form = await FormService.updateSection(
        slug,
        sectionKey,
        req.validatedBody!.title,
        req.validatedBody!.description,
        req.validatedBody!.order,
      );
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.json({ data: toAdminFormDTO(form) });
    },
  ),
);

// DELETE /api/v1/admin/forms/:slug/sections/:sectionKey — remove a section
router.delete(
  "/:slug/sections/:sectionKey",
  validate(sectionKeyParamsSchema, "params"),
  generalRateLimitMiddleware,
  asyncHandler(
    async (req: TypedRequest<unknown, SectionKeyParams>, res: Response) => {
      const { slug, sectionKey } = req.validatedParams!;
      await FormService.removeSection(slug, sectionKey);
      appEmitter.emitEvent(CACHE_EVENTS.FORM_UPDATED, { slug });
      res.sendStatus(204);
    },
  ),
);

export default router;
