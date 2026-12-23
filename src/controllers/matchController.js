import { z } from "zod";
import * as matchService from "../services/matchService.js";
import * as affinityService from "../services/affinityService.js";

const startMatchSchema = z.object({
  playType: z.enum(["Normal", "Ranked", "Bot", "Custom"]).default("Bot"),
  teamMode: z.enum(["1v1", "2v2"]).default("1v1"),
  mapId: z.string().trim().min(1, "Vui lòng chọn địa hình!"),
  botDifficulty: z.enum(["Easy", "Medium", "Hard"]).optional(),
  customConfig: z.record(z.string(), z.unknown()).nullable().optional(),
  characterIds: z
    .array(z.number().int().min(0))
    .min(1, "Cần chọn ít nhất 1 nhân vật!")
    .max(5),
  itemIds: z.array(z.string().trim().min(1)).max(5).default([]),
});

const matchParamsSchema = z.object({
  matchId: z.uuid("Trận đấu không hợp lệ!"),
});

const summaryRowSchema = z.object({
  playerId: z.string().max(80).optional(),
  displayName: z.string().trim().min(1).max(60),
  level: z.number().int().min(1).max(999).default(1),
  avatarStyleIndex: z.number().int().min(0).max(50).default(0),
  team: z.number().int().min(1).max(2).default(1),
  unitsDeployed: z.number().int().min(0).max(9999).default(0),
  kills: z.number().int().min(0).max(9999).default(0),
  damage: z.number().int().min(0).max(99999999).default(0),
  marketLevel: z.number().int().min(1).max(5).default(1),
  rankPointsDelta: z.number().int().min(-500).max(500).default(0),
  isMvp: z.boolean().default(false),
  isSvp: z.boolean().default(false),
});

const matchSummarySchema = z
  .object({
    team1BaseHpPercent: z.number().int().min(0).max(100).default(0),
    team2BaseHpPercent: z.number().int().min(0).max(100).default(0),
    durationSeconds: z.number().int().min(0).max(7200).optional(),
    rows: z.array(summaryRowSchema).max(6).default([]),
  })
  .optional();

const finishMatchSchema = z.object({
  result: z.enum(["win", "lose", "draw", "left"]),
  summary: matchSummarySchema,
});

const historyQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const likeMatchPlayerSchema = z.object({
  targetPlayerId: z.uuid("Người chơi không hợp lệ!"),
});

const reportMatchPlayerSchema = z.object({
  targetPlayerId: z.uuid("Người chơi không hợp lệ!"),
  reason: z.enum(["afk", "toxic", "cheat", "other"]).default("other"),
  note: z.string().trim().max(300).optional(),
});

export async function startMatch(req, res) {
  const body = startMatchSchema.parse(req.body);
  const data = await matchService.startMatch({
    playerId: req.user.id,
    ...body,
  });
  res.status(201).json({ success: true, data });
}

export async function finishMatch(req, res) {
  const { matchId } = matchParamsSchema.parse(req.params);
  const { result, summary } = finishMatchSchema.parse(req.body);
  const data = await matchService.finishMatch({
    matchId,
    playerId: req.user.id,
    result,
    summary,
  });
  res.status(200).json({ success: true, data });
}

export async function getHistory(req, res) {
  const { page, limit } = historyQuerySchema.parse(req.query);
  const data = await matchService.getMatchHistory({
    playerId: req.user.id,
    page,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function likeMatchPlayer(req, res) {
  const { matchId } = matchParamsSchema.parse(req.params);
  const { targetPlayerId } = likeMatchPlayerSchema.parse(req.body);
  const data = await affinityService.likeMatchPlayer({
    matchId,
    likerId: req.user.id,
    targetPlayerId,
  });
  res.status(200).json({ success: true, data });
}

export async function reportMatchPlayer(req, res) {
  const { matchId } = matchParamsSchema.parse(req.params);
  const { targetPlayerId, reason, note } = reportMatchPlayerSchema.parse(req.body);
  const data = await matchService.reportMatchPlayer({
    matchId,
    reporterId: req.user.id,
    targetPlayerId,
    reason,
    note,
  });
  res.status(201).json({ success: true, data });
}
