import { z } from "zod";
import { registry } from "../../util/registry.js";
import {
  getBoardSchema,
  boardMemberDTO,
  boardIdSchema,
  addBoardMemberSchema,
  updateBoardAvatarSchema,
  updateBoardMemberSchema,
} from "./board.schema.js";
import { BOARD_TYPES, GENDERS } from "./board.types.js";

registry.registerPath({
  method: "get",
  path: "/api/v1/board",
  tags: ["Board"],
  summary: "Get board members by board type, position and year",
  request: { query: getBoardSchema },
  responses: {
    200: {
      description: "Successful response with board members",
      content: {
        "application/json": {
          schema: z.object({
            data: z.object({
              officer: z.array(boardMemberDTO),
              technical: z.object({
                "cs-fundamentals": z.array(boardMemberDTO),
                "software-development": z.array(boardMemberDTO),
                "systems-and-data": z.array(boardMemberDTO),
                engineering: z.array(boardMemberDTO),
              }),
              branding: z.array(boardMemberDTO),
              operation: z.array(boardMemberDTO),
            }),
          }),
        },
      },
    },
    400: { description: "Bad request due to invalid query parameters" },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/board/{id}",
  tags: ["Board"],
  summary: "Get board member by id",
  request: { params: boardIdSchema },
  responses: {
    200: {
      description: "Successful response with board members",
      content: {
        "application/json": {
          schema: boardMemberDTO,
        },
      },
    },
    400: {
      description:
        "Bad request due to invalid request parameter, invalid board id",
    },
    404: { description: "Board member not found" },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/board/years",
  tags: ["Board"],
  summary: "Get all board years",
  responses: {
    200: {
      description: "Successful response with board years",
      content: {
        "application/json": {
          schema: z.array(z.number()),
        },
      },
    },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/board/meta",
  tags: ["Board"],
  summary: "Get board configuration metadata for admin form rendering",
  responses: {
    200: {
      description:
        "Static configuration constants - memberTypes, positions, tracks, and track groups",
      content: {
        "application/json": {
          schema: z.object({
            data: z.object({
              memberTypes: z.array(z.enum(BOARD_TYPES)),
              genders: z.array(z.enum(GENDERS)),
              allowedPositionsByType: z.record(z.string(), z.array(z.string())),
              allowedTracksByType: z.record(z.string(), z.array(z.string())),
              technicalTrackGroups: z.record(z.string(), z.array(z.string())),
            }),
          }),
        },
      },
    },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/board",
  tags: ["Board"],
  summary: "Add board member",
  description:
    "Creates a board member. Avatar is optional and uses signed-direct upload: the client uploads to Cloudinary via /api/v1/uploads/signature (purpose=board_avatar), confirms via /api/v1/uploads/confirm, then sends the confirmed { publicId, secureUrl? } reference here. The server verifies the confirmed board_avatar intent and stores the intent's secureUrl/publicId.",
  security: [{ cookieAuth: [] }],
  request: {
    body: {
      content: {
        "application/json": {
          schema: addBoardMemberSchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: "Board member added successfully",
      content: {
        "application/json": {
          schema: boardMemberDTO,
        },
      },
    },
    400: { description: "Bad request due to invalid request body" },
    401: { description: "Unauthorized due to missing authentication" },
    403: { description: "Forbidden due to insufficient permissions" },
    409: { description: "Board member already exists" },
    422: { description: "Unprocessable entity due to invalid request body" },
    429: { description: "Too many requests" },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/board/{id}/avatar",
  tags: ["Board"],
  summary: "Update board avatar",
  description:
    "Replaces a board member avatar using a confirmed signed-direct upload reference. The client uploads to Cloudinary via /api/v1/uploads/signature (purpose=board_avatar), confirms via /api/v1/uploads/confirm, then sends { avatar: { publicId, secureUrl? } }. The server verifies the confirmed board_avatar intent, stores the intent's secureUrl/publicId, and deletes the previous avatar only after a successful save.",
  security: [{ cookieAuth: [] }],
  request: {
    params: boardIdSchema,
    body: {
      content: {
        "application/json": {
          schema: updateBoardAvatarSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Successful response with updated board member",
      content: {
        "application/json": {
          schema: boardMemberDTO,
        },
      },
    },
    400: { description: "Bad request due to invalid request body" },
    401: { description: "Unauthorized due to missing authentication" },
    403: { description: "Forbidden due to insufficient permissions" },
    404: { description: "Board member or confirmed upload not found" },
    422: { description: "Unprocessable entity due to invalid request body" },
    429: { description: "Too many requests" },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/board/{id}",
  tags: ["Board"],
  summary: "Update board member",
  description:
    "Updates board member fields. When an avatar reference is provided, it must be a confirmed signed-direct upload reference ({ publicId, secureUrl? }) verified by the server; the previous avatar is deleted only after a successful save.",
  security: [{ cookieAuth: [] }],
  request: {
    params: boardIdSchema,
    body: {
      content: {
        "application/json": {
          schema: updateBoardMemberSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Successful response with board members",
      content: {
        "application/json": {
          schema: boardMemberDTO,
        },
      },
    },
    400: { description: "Bad request due to invalid request body" },
    401: { description: "Unauthorized due to missing authentication" },
    404: { description: "Board member not found" },
    422: { description: "Unprocessable entity due to invalid request body" },
    429: { description: "Too many requests" },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/board/{id}/avatar",
  tags: ["Board"],
  summary: "Delete board avatar",
  security: [{ cookieAuth: [] }],
  request: {
    params: boardIdSchema,
  },
  responses: {
    204: {
      description: "Avatar deleted successfully",
    },
    400: { description: "Bad request due to invalid request params" },
    401: { description: "Unauthorized due to missing authentication" },
    404: { description: "Board member not found" },
    422: { description: "Unprocessable entity due to invalid request body" },
    429: { description: "Too many requests" },
    500: { description: "Internal server error" },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/board/{id}",
  tags: ["Board"],
  summary: "Delete board member",
  security: [{ cookieAuth: [] }],
  request: {
    params: boardIdSchema,
  },
  responses: {
    204: {
      description: "Board member deleted successfully",
    },
    400: { description: "Bad request due to invalid request params" },
    401: { description: "Unauthorized due to missing authentication" },
    404: { description: "Board member not found" },
    422: { description: "Unprocessable entity due to invalid request body" },
    429: { description: "Too many requests" },
    500: { description: "Internal server error" },
  },
});
