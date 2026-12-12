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
	GetBoard,
	UpdateBoardMember,
} from "./board.schema.js";
import UploadService from "../upload/upload.service.js";
import { NotFoundError } from "../../errors/app.error.js";
import { toMemberDTO } from "./board.dto.js";

type TechnicalGroupResult = Record<TechnicalTrackGroup, BoardMember[]>;

type BoardResult = {
	[K in MemberType]: K extends "technical"
		? TechnicalGroupResult
		: BoardMember[];
};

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
		// Sort the groups themselves: officer → technical → branding → operation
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

	addMember: async (
		member: AddBoardMember,
		memberAvatar?: Express.Multer.File,
	) => {
		const board = new Board(member);
		let uploadedPublicId: string | undefined;
		if (memberAvatar) {
			const result = await UploadService.uploadImage(
				memberAvatar.buffer,
				"board/avatars",
			);
			uploadedPublicId = result.public_id;
			board.avatar = { url: result.secure_url, public_id: result.public_id };
		}
		try {
			const newMember = await board.save();
			return toMemberDTO(newMember);
		} catch (err) {
			if (uploadedPublicId) {
				await UploadService.deleteImage(uploadedPublicId).catch(console.error);
			}
			throw err;
		}
	},

	updateBoard: async (
		boardId: string,
		boardData: UpdateBoardMember,
		boardAvatar?: Express.Multer.File,
	) => {
		const board = await Board.findById(boardId);
		if (!board) throw new NotFoundError("Board not found");

		const oldPublicId = board.avatar?.public_id;
		let uploadedPublicId: string | undefined;

		if (boardAvatar) {
			const result = await UploadService.uploadImage(
				boardAvatar.buffer,
				"board/avatars",
			);
			uploadedPublicId = result.public_id;
			board.avatar = { url: result.secure_url, public_id: result.public_id };
		}

		Object.assign(board, boardData);

		try {
			const updated = await board.save();
			// only now is it safe to remove the old image
			if (uploadedPublicId && oldPublicId) {
				UploadService.deleteImage(oldPublicId).catch(console.error);
			}
			return toMemberDTO(updated);
		} catch (err) {
			// roll back only what THIS request uploaded
			if (uploadedPublicId) {
				await UploadService.deleteImage(uploadedPublicId).catch(console.error);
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
			UploadService.deleteImage(board.avatar.public_id).catch((err) => {
				console.error("Failed to delete avatar image:", err);
			});
		}
		return toMemberDTO(board);
	},

	updateBoardAvatar: async (boardId: string, file: Express.Multer.File) => {
		const board = await Board.findById(boardId)
			.select(boardMembersProps)
			.exec();
		if (!board) throw new NotFoundError("Board not found");

		const oldPublicId = board.avatar?.public_id;
		const result = await UploadService.uploadImage(
			file.buffer,
			"board/avatars",
		);
		board.avatar = { url: result.secure_url, public_id: result.public_id };

		try {
			const savedMember = await board.save();
			if (oldPublicId) {
				UploadService.deleteImage(oldPublicId).catch(console.error);
			}
			return toMemberDTO(savedMember);
		} catch (err) {
			await UploadService.deleteImage(result.public_id).catch(console.error);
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
			await UploadService.deleteImage(oldPublicId).catch((err) => {
				console.error("Failed to delete avatar image:", err);
			});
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
		// 1. Sort by track A → Z
		const trackCmp = (a.track ?? "").localeCompare(b.track ?? "");
		if (trackCmp !== 0) return trackCmp;

		// 2. Within same track: follow COMMITTEE_POSITIONS order (mentor → head → vice)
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

	// Sort within each group: track A→Z, then COMMITTEE_POSITIONS order within same track
	for (const groupName of Object.keys(result) as TechnicalTrackGroup[]) {
		result[groupName] = sortMembers("technical", result[groupName]);
	}

	return result;
};

export default boardService;
