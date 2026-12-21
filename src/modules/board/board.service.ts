import {
	boardMembersProps,
	COMMITTEE_POSITIONS,
	OFFICER_POSITIONS,
	BOARD_TYPES,
	type BoardMember,
	type CommitteePosition,
	type MemberType,
	type OfficerPosition,
} from "./board.types.js";
import {
	TECHNICAL_TRACK_GROUPS,
	type TechnicalTrackGroup,
} from "../../types/shared.types.js";

import Board from "./board.model.js";
import type {
	AddBoardMember,
	AvatarRef,
	GetBoard,
	UpdateBoardAvatar,
	UpdateBoardMember,
} from "./board.schema.js";
import UploadService from "../upload/upload.service.js";
import { UploadIntentService } from "../uploads/upload-intent.service.js";
import { UploadIntentModel } from "../uploads/upload-intent.model.js";
import { ConflictError, NotFoundError } from "../../errors/app.error.js";
import { toMemberDTO } from "./board.dto.js";

type TechnicalGroupResult = Record<TechnicalTrackGroup, BoardMember[]>;

type BoardResult = {
	[K in MemberType]: K extends "technical"
		? TechnicalGroupResult
		: BoardMember[];
};

const BOARD_AVATAR_RETRY_DELETE_AFTER_MS = 24 * 60 * 60 * 1000;

async function markBoardAvatarAttached(publicId: string): Promise<boolean> {
	const res = await UploadIntentModel.updateOne(
		{
			publicId,
			purpose: "board_avatar",
			status: "confirmed",
			// Only fresh confirmed intents are claimable. Retryable failed-delete
			// records use confirmed+deleteAfter (due) and must not be reused.
			deleteAfter: null,
		},
		{
			$set: {
				status: "attached",
				attachedAt: new Date(),
				// No lease: a successfully-persisted live avatar must never become
				// reclaimable by cleanup. Crash-window orphan (attached+null) is safer.
				deleteAfter: null,
			},
			$unset: { attachedTo: "" },
		},
	);
	return res.modifiedCount === 1;
}

async function markBoardAvatarIntentDeleted(publicId: string): Promise<void> {
	await UploadIntentModel.updateOne(
		{ publicId, purpose: "board_avatar", status: { $in: ["confirmed", "attached"] } },
		{
			$set: { status: "deleted", deleteAfter: null },
			$unset: { attachedAt: "", attachedTo: "" },
		},
	);
}

async function markBoardAvatarIntentRetryable(
	publicId: string,
	error: unknown,
): Promise<void> {
	console.error("[board.avatar] cloud delete failed; marking intent retryable", {
		publicId,
		error,
	});
	// Retryable but NOT reusable: confirmed+due deleteAfter is picked up by BE-4
	// pass 3 stale-confirmed cleanup, while claim requires deleteAfter:null.
	await UploadIntentModel.updateOne(
		{ publicId, purpose: "board_avatar", status: { $in: ["confirmed", "attached"] } },
		{
			$set: {
				status: "confirmed",
				deleteAfter: new Date(Date.now() + BOARD_AVATAR_RETRY_DELETE_AFTER_MS),
			},
			$unset: { attachedAt: "", attachedTo: "" },
		},
	);
}

async function rollbackClaimedBoardAvatar(publicId: string): Promise<void> {
	// Delete the newly claimed cloud asset. Only mark intent deleted after a
	// confirmed cloud delete; on failure mark retryable (not reusable, not deleted).
	try {
		await UploadIntentService.deleteCloudinaryImage(publicId);
		try {
			await markBoardAvatarIntentDeleted(publicId);
		} catch (markErr) {
			console.error("[board.avatar] failed to mark intent deleted after rollback cloud delete", {
				publicId,
				markErr,
			});
		}
	} catch (error) {
		try {
			await markBoardAvatarIntentRetryable(publicId, error);
		} catch (markErr) {
			console.error("[board.avatar] failed to mark intent retryable after rollback cloud delete failure", {
				publicId,
				error,
				markErr,
			});
		}
	}
}

async function reconcileRemovedBoardAvatar(publicId: string): Promise<void> {
	// Old avatar was replaced/deleted after successful board save: remove cloud
	// asset and reconcile stale board_avatar intent ledger.
	try {
		await UploadService.deleteImage(publicId);
		try {
			await markBoardAvatarIntentDeleted(publicId);
		} catch (markErr) {
			console.error("[board.avatar] failed to mark intent deleted after old-avatar cloud delete", {
				publicId,
				markErr,
			});
		}
	} catch (error) {
		try {
			await markBoardAvatarIntentRetryable(publicId, error);
		} catch (markErr) {
			console.error("[board.avatar] failed to mark intent retryable after old-avatar cloud delete failure", {
				publicId,
				error,
				markErr,
			});
		}
	}
}

async function resolveBoardAvatarRef(
	avatarRef: AvatarRef,
): Promise<{ url: string; public_id: string }> {
	const meta = await UploadIntentService.getConfirmedAsset(avatarRef.publicId, {
		purpose: "board_avatar",
	});
	// Only a freshly-claimed confirmed intent may be assigned. Attached/unclaimable
	// intents are rejected to prevent cross-member reuse (except same-member no-op,
	// which is handled by callers before resolving).
	const claimed = await markBoardAvatarAttached(meta.publicId);
	if (!claimed) {
		throw new ConflictError("Avatar upload is invalid or already in use");
	}
	return { url: meta.secureUrl, public_id: meta.publicId };
}

const boardService = {
	getBoard: async (data: GetBoard) => {
		const query = {
			boardYear: { $gte: data.yearFrom, $lte: data.yearTo },
			...(data.memberType && { memberType: { $in: data.memberType } }),
			...(data.track && { track: { $in: data.track } }),
			...(data.position && { position: { $in: data.position } }),
		};

		const groupedMembers = await Board.aggregate([])
			.match(query)
			.group({
				_id: "$memberType",
				members: {
					$push: {
						_id: "$_id",
						name: "$name",
						bio: "$bio",
						gender: "$gender",
						email: "$email",
						avatar: "$avatar",
						linkedin_url: "$linkedin_url",
						position: "$position",
						memberType: "$memberType",
						track: "$track",
						boardYear: "$boardYear",
					},
				},
			})
			.exec();

		const initialOutput: BoardResult = {
			officer: [],
			technical: {
				"cs-fundamentals": [],
				"software-development": [],
				"systems-and-data": [],
				engineering: [],
			},
			branding: [],
			operation: [],
		};

		const unsortedResult = groupedMembers.reduce((acc, currentGroup) => {
			const memberType = currentGroup._id as MemberType;
			const members: BoardMember[] = currentGroup.members.map(toMemberDTO);

			if (memberType === "technical") {
				acc.technical = groupTechnicalMembers(members);
			} else {
				(acc as Record<string, BoardMember[]>)[memberType] = sortMembers(
					memberType,
					members,
				);
			}
			return acc;
		}, initialOutput);
		// Sort the groups themselves: officer  technical  branding  operation
		return Object.fromEntries(
			Object.entries(unsortedResult).sort(
				([a], [b]) =>
					BOARD_TYPES.indexOf(a as MemberType) -
					BOARD_TYPES.indexOf(b as MemberType),
			),
		);
	},

	async getBoardYears() {
		const years = await Board.distinct("boardYear")
			.sort({ boardYear: -1 })
			.exec();
		return years;
	},

	getBoardById: async (boardId: string) => {
		const board = await Board.findById(boardId)
			.select(boardMembersProps)
			.lean<BoardMember>()
			.exec();
		if (!board) throw new NotFoundError("Board member not found");
		return toMemberDTO(board);
	},

	addMember: async (member: AddBoardMember) => {
		const { avatar: avatarRef, ...memberData } = member;
		const board = new Board(memberData);
		let claimedAvatarPublicId: string | undefined;

		if (avatarRef) {
			const resolved = await resolveBoardAvatarRef(avatarRef);
			claimedAvatarPublicId = resolved.public_id;
			board.avatar = { url: resolved.url, public_id: resolved.public_id };
		}

		try {
			const newMember = await board.save();
			return toMemberDTO(newMember);
		} catch (err) {
			if (claimedAvatarPublicId) {
				await rollbackClaimedBoardAvatar(claimedAvatarPublicId);
			}
			throw err;
		}
	},

	updateBoard: async (boardId: string, boardPatch: UpdateBoardMember) => {
		const board = await Board.findById(boardId);
		if (!board) throw new NotFoundError("Board not found");

		const { avatar: avatarRef, ...boardData } = boardPatch;
		const oldPublicId = board.avatar?.public_id;
		let claimedAvatarPublicId: string | undefined;
		let nextAvatarPublicId: string | undefined;

		if (avatarRef) {
			if (oldPublicId === avatarRef.publicId) {
				// Same-avatar no-op: do not claim/release/delete; just apply other field updates.
			} else {
				const resolved = await resolveBoardAvatarRef(avatarRef);
				nextAvatarPublicId = resolved.public_id;
				claimedAvatarPublicId = resolved.public_id;
				board.avatar = { url: resolved.url, public_id: resolved.public_id };
			}
		}

		Object.assign(board, boardData);

		try {
			const updated = await board.save();
			// Only remove/reconcile the previous image after the new avatar is persisted.
			if (
				nextAvatarPublicId &&
				oldPublicId &&
				oldPublicId !== nextAvatarPublicId
			) {
				await reconcileRemovedBoardAvatar(oldPublicId);
			}
			return toMemberDTO(updated);
		} catch (err) {
			// Roll back only an asset this request actually claimed.
			if (claimedAvatarPublicId) {
				await rollbackClaimedBoardAvatar(claimedAvatarPublicId);
			}
			throw err; // keep ValidationError / ConflictError mapping
		}
	},

	deleteBoard: async (boardId: string) => {
		const board = await Board.findByIdAndDelete(boardId)
			.select(boardMembersProps)
			.lean<BoardMember>()
			.exec();
		if (!board) throw new NotFoundError("Board not found");
		if (board?.avatar?.public_id) {
			await reconcileRemovedBoardAvatar(board.avatar.public_id);
		}
		return toMemberDTO(board);
	},

	updateBoardAvatar: async (boardId: string, body: UpdateBoardAvatar) => {
		const board = await Board.findById(boardId)
			.select(boardMembersProps)
			.exec();
		if (!board) throw new NotFoundError("Board not found");

		const oldPublicId = board.avatar?.public_id;
		if (oldPublicId === body.avatar.publicId) {
			// Same-avatar no-op: skip claim/release/delete.
			return toMemberDTO(board);
		}

		const resolved = await resolveBoardAvatarRef(body.avatar);
		board.avatar = { url: resolved.url, public_id: resolved.public_id };

		try {
			const savedMember = await board.save();
			if (oldPublicId && oldPublicId !== resolved.public_id) {
				await reconcileRemovedBoardAvatar(oldPublicId);
			}
			return toMemberDTO(savedMember);
		} catch (err) {
			await rollbackClaimedBoardAvatar(resolved.public_id);
			throw err;
		}
	},

	deleteBoardAvatar: async (boardId: string) => {
		const board = await Board.findById(boardId)
			.select(boardMembersProps)
			.exec();
		if (!board) throw new NotFoundError("Board not found");

		const oldPublicId = board.avatar?.public_id;
		if (oldPublicId) {
			board.avatar = { url: "", public_id: "" };
		}

		const savedBoard = await board.save();
		if (oldPublicId) {
			await reconcileRemovedBoardAvatar(oldPublicId);
		}
		return toMemberDTO(savedBoard);
	},
};

const sortMembers = (
	memberType: MemberType,
	members: BoardMember[],
): BoardMember[] => {
	if (memberType === "officer") {
		return members.sort(
			(a, b) =>
				OFFICER_POSITIONS.indexOf(a.position as OfficerPosition) -
				OFFICER_POSITIONS.indexOf(b.position as OfficerPosition),
		);
	}

	return members.sort((a, b) => {
		// 1. Sort by track A  Z
		const trackCmp = (a.track ?? "").localeCompare(b.track ?? "");
		if (trackCmp !== 0) return trackCmp;

		// 2. Within same track: follow COMMITTEE_POSITIONS order (mentor  head  vice)
		return (
			COMMITTEE_POSITIONS.indexOf(a.position as CommitteePosition) -
			COMMITTEE_POSITIONS.indexOf(b.position as CommitteePosition)
		);
	});
};

const groupTechnicalMembers = (
	members: BoardMember[],
): TechnicalGroupResult => {
	const result: TechnicalGroupResult = {
		"cs-fundamentals": [],
		"software-development": [],
		"systems-and-data": [],
		engineering: [],
	};

	for (const member of members) {
		const track = member.track;
		if (!track) continue;

		for (const [groupName, tracks] of Object.entries(
			TECHNICAL_TRACK_GROUPS,
		) as [TechnicalTrackGroup, readonly string[]][]) {
			if ((tracks as readonly string[]).includes(track)) {
				result[groupName].push(member);
				break;
			}
		}
	}

	// Sort within each group: track AZ, then COMMITTEE_POSITIONS order within same track
	for (const groupName of Object.keys(result) as TechnicalTrackGroup[]) {
		result[groupName] = sortMembers("technical", result[groupName]);
	}

	return result;
};

export default boardService;
