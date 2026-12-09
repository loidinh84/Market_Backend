import { z } from "zod";
import * as matchService from "../services/matchService.js";

const startMatchSchema = z.object({
  playType: z.enum(["Normal", "Ranked", "Bot", "Custom"]).default("Normal"),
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

const finishMatchSchema = z.object({
  result: z.enum(["win", "lose", "draw", "left"]),
});

const historyQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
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
  const { result } = finishMatchSchema.parse(req.body);
  const data = await matchService.finishMatch({
    matchId,
    playerId: req.user.id,
    result,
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
