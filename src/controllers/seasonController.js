import { z } from "zod";
import * as seasonService from "../services/seasonService.js";

const leaderboardQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const claimRewardSchema = z.object({
  tier: z.number().int().min(0).max(6),
});

export async function getLeaderboard(req, res) {
  const { page, limit } = leaderboardQuerySchema.parse(req.query);
  const data = await seasonService.getLeaderboard({
    playerId: req.user.id,
    page,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function claimReward(req, res) {
  const { tier } = claimRewardSchema.parse(req.body);
  const data = await seasonService.claimSeasonReward({
    playerId: req.user.id,
    tier,
  });
  res.status(200).json({ success: true, data });
}
