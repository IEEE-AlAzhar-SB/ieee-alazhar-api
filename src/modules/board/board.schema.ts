import type { RefinementCtx } from "zod";

import z, { idSchema } from "../../util/zod.config.js";
import {
  BOARD_POSITIONS,
  BOARD_TYPES,
  OFFICER_POSITIONS,
  COMMITTEE_POSITIONS,
  TECHNICAL_TRACKS,
  BRANDING_TRACKS,
  OPERATION_TRACKS,
  ALL_TRACKS,
  GENDERS,
  ALLOWED_POSITIONS_BY_TYPE,
  ALLOWED_TRACKS_BY_TYPE,
} from "./board.types.js";

type CrossFieldUpdatePayload = {
  memberType?: (typeof BOARD_TYPES)[number] | undefined;
  position?: (typeof BOARD_POSITIONS)[number] | undefined;
  track?: (typeof ALL_TRACKS)[number] | null | undefined;
};

/**
 * Validates cross-field dependency alignments for member updates.
 */
const verifyStructuralAlignment = (
  data: CrossFieldUpdatePayload,
  ctx: RefinementCtx,
) => {
  const { memberType, position, track } = data;
  // Rule 1: No structural fields being modified? Exit early.
  if (!memberType && !position && !track) return;

  // Rule 2: Cannot update child values without knowing the overarching member type.
  if ((position || track) && !memberType) {
    return ctx.addIssue({
      code: "custom",
      message:
        "You must provide 'memberType' when updating 'position' or 'track' to ensure alignment.",
      path: ["memberType"],
    });
  }

  // Rule 3: Officers cannot have tracks.
  if (memberType === "officer" && track) {
    ctx.addIssue({
      code: "custom",
      message: "Officers cannot be assigned to a specialized track.",
      path: ["track"],
    });
  }

  // Rule 4: Match position against allowed list for that specific member type.
  const validPositions = ALLOWED_POSITIONS_BY_TYPE[memberType!];
  if (
    position &&
    !(validPositions as ReadonlyArray<string>).includes(position)
  ) {
    ctx.addIssue({
      code: "custom",
      message: `Invalid position for ${memberType}. Allowed: ${validPositions.join(", ")}`,
      path: ["position"],
    });
  }

  // Rule 5: Match track against allowed list for committee types.
  if (memberType !== "officer" && track) {
    const validTracks =
      ALLOWED_TRACKS_BY_TYPE[memberType as keyof typeof ALLOWED_TRACKS_BY_TYPE];
    if (
      !validTracks ||
      !(validTracks as ReadonlyArray<string>).includes(track)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `Invalid track selection for ${memberType} committee.`,
        path: ["track"],
      });
    }
  }
};

// Generic helper to normalize string inputs (trim, lowercase, and validate enum)
const validateEnumString = <T extends readonly string[]>(values: T) => {
  return z
    .string()
    .transform((val) => val.toLowerCase().trim())
    .pipe(z.enum(values))
    .openapi({ example: values[0] });
};

const parseQueryArray = <T extends readonly string[]>(enumArray: T) => {
  return z
    .string()
    .max(500) // General query string ceiling protection
    .transform((val) => val.split(",").map((item) => item.toLowerCase().trim()))
    .pipe(z.array(z.enum(enumArray)))
    .optional();
};

const boardMemberRoleSchema = z.discriminatedUnion("memberType", [
  // 1. Officer Branch
  z
    .object({
      memberType: z.literal("officer"),
      position: validateEnumString(OFFICER_POSITIONS),
    })
    .strict(),
  // 2. Technical Branch
  z.object({
    memberType: z.literal("technical"),
    position: validateEnumString(COMMITTEE_POSITIONS),
    track: validateEnumString(TECHNICAL_TRACKS),
  }),
  // 3. Branding Branch
  z.object({
    memberType: z.literal("branding"),
    position: validateEnumString(COMMITTEE_POSITIONS),
    track: validateEnumString(BRANDING_TRACKS),
  }),
  // 4. Operation Branch
  z.object({
    memberType: z.literal("operation"),
    position: validateEnumString(COMMITTEE_POSITIONS),
    track: validateEnumString(OPERATION_TRACKS),
  }),
]);

const linkedin_url = z.url().max(1024).optional().openapi({
  example: "https://www.linkedin.com/in/johndoe",
});

const boardYear = z
  .string()
  .min(2)
  .max(4)
  .transform(Number)
  .pipe(
    z
      .number()
      .int()
      .min(2017, "Year must be >= 2017")
      .max(
        new Date().getFullYear() + 5,
        "Year cannot be more than 5 years in the future",
      ),
  )
  .openapi({ example: 2026 });

export const avatarRefSchema = z
  .object({
    publicId: z.string().min(1).max(512).openapi({
      example: "board/avatars/3f4d0d9f-5f2f-4b6a-a8d0-5f8f2f2f2f2f",
    }),
    secureUrl: z.url().max(2048).optional().openapi({
      example:
        "https://res.cloudinary.com/demo/image/upload/v1700000000/board/avatars/example.jpg",
    }),
  })
  .strict()
  .openapi("BoardAvatarRef", {
    description:
      "Reference to a confirmed Cloudinary upload intent (board_avatar). The server verifies the publicId against a confirmed upload intent and uses the intent's stored secureUrl/publicId as source of truth.",
  });

const baseBoardMemberSchema = z.object({
  name: z.string().min(1, "Name is required").openapi({ example: "John Doe" }),
  bio: z.string().min(2).max(500).optional().openapi({
    example: "A passionate IEEE member with a love for technology.",
  }),
  email: z.email().optional().openapi({ example: "john.doe@example.com" }),
  linkedin_url,
  boardYear: boardYear.default(() => new Date().getFullYear()),
  avatar: avatarRefSchema.optional(),
  createdAt: z.date().optional(),
});

export const addBoardMemberSchema = baseBoardMemberSchema
  .and(boardMemberRoleSchema)
  .openapi("addBoardMemberSchema");

const CURRENT_YEAR = new Date().getFullYear();
const MIN_YEAR = 2017;
const MAX_YEAR = CURRENT_YEAR + 5;

const yearField = (example: number) =>
  z
    .string()
    .min(2)
    .max(4)
    .transform(Number)
    .pipe(
      z
        .number()
        .int()
        .min(MIN_YEAR, `Year must be >= ${MIN_YEAR}`)
        .max(MAX_YEAR, `Year cannot be more than 5 years in the future`),
    )
    .openapi({ example });

export const getBoardSchema = z
  .object({
    yearFrom: yearField(2024).optional(),
    yearTo: yearField(2026).optional(),
    position: parseQueryArray(BOARD_POSITIONS).openapi({
      example: ["chair", "head"],
    }),
    memberType: parseQueryArray(BOARD_TYPES).openapi({
      example: ["officer", "technical"],
    }),
    track: parseQueryArray(ALL_TRACKS).openapi({
      example: ["back end", "hr"],
    }),
  })
  .transform((data) => ({
    ...data,
    yearFrom: data.yearFrom ?? CURRENT_YEAR,
    yearTo: data.yearTo ?? CURRENT_YEAR,
  }))
  .superRefine((data, ctx) => {
    if (data.yearFrom > data.yearTo) {
      ctx.addIssue({
        code: "custom",
        message: `yearFrom (${data.yearFrom}) cannot be greater than yearTo (${data.yearTo})`,
        path: ["yearFrom"],
      });
    }
    if (data.yearTo - data.yearFrom >= 5) {
      ctx.addIssue({
        code: "custom",
        message: `The range between yearFrom and yearTo cannot exceed 5 years.`,
        path: ["yearTo"],
      });
    }
  })
  .openapi("getBoardSchema");

export const boardIdSchema = z.object({
  boardId: idSchema("64a7b9c8e1f2a3b4c5d6e7f").openapi({
    description: "MongoDB ObjectId of the board member",
  }),
});

/**
 * PATCH Update Schema
 * Uses a superRefine validation block. If a client attempts to modify
 * tracking, roles, or types, we validate their combined state.
 */
export const updateBoardMemberSchema = z
  .object({
    name: z
      .string()
      .min(2)
      .max(100)
      .optional()
      .openapi({ example: "John Doe" }),
    bio: z
      .string()
      .max(500)
      .optional()
      .openapi({ example: "Updated biography text." }),
    email: z.email().optional().openapi({ example: "john.doe@example.com" }),
    linkedin_url,
    boardYear: boardYear.optional(),
    memberType: z
      .enum(BOARD_TYPES)
      .optional()
      .openapi({ example: "technical" }),
    position: z.enum(BOARD_POSITIONS).optional().openapi({ example: "head" }),
    gender: z.enum(GENDERS).optional().openapi({ example: "male" }),
    track: z
      .enum(ALL_TRACKS)
      .optional()
      .nullable()
      .openapi({ example: "back end" }),
    avatar: avatarRefSchema.optional(),
    updatedAt: z.date().optional(),
  })
  .superRefine(verifyStructuralAlignment) // Clean callback injection
  .openapi("updateBoardMemberSchema");

export const updateBoardAvatarSchema = z
  .object({
    avatar: avatarRefSchema,
  })
  .strict()
  .openapi("updateBoardAvatarSchema");

// Clean Outbound Data Transfer Object
export const boardMemberDTO = z
  .object({
    id: z
      .string()
      .min(2)
      .max(100)
      .openapi({ example: "64a7b9c8e1f2a3b4c5d6e7f" }),
    name: z.string().min(2).max(100).openapi({ example: "John Doe" }),
    bio: z
      .string()
      .min(2)
      .max(500)
      .optional()
      .openapi({ example: "A passionate IEEE member." }),
    email: z.email().optional().openapi({ example: "john.doe@example.com" }),
    image_url: z
      .url()
      .min(2)
      .max(1024)
      .openapi({
        example:
          "https://res.cloudinary.com/ieee-vm/image/upload/v1692200000/sample.jpg",
      })
      .optional(),
    linkedin_url,
    position: z.string().min(2).max(100).openapi({ example: "head" }),
    member_type: z.string().min(2).max(100).openapi({ example: "technical" }),
    track: z
      .string()
      .min(2)
      .max(100)
      .optional()
      .openapi({ example: "back end" }), // Included track in payload
    boardYear,
    gender: z.enum(GENDERS).optional().openapi({ example: "male" }),
  })
  .openapi("BoardMemberDTO");

export type AvatarRef = z.infer<typeof avatarRefSchema>;
export type AddBoardMember = z.infer<typeof addBoardMemberSchema>;
export type GetBoard = z.infer<typeof getBoardSchema>;
export type BoardId = z.infer<typeof boardIdSchema>;
export type UpdateBoardMember = z.infer<typeof updateBoardMemberSchema>;
export type UpdateBoardAvatar = z.infer<typeof updateBoardAvatarSchema>;
