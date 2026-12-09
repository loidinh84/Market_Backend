import { z } from "zod";
import * as friendService from "../services/friendService.js";

const searchQuerySchema = z.object({
  q: z.string().trim().min(1, "Vui lòng nhập tên hoặc mã người chơi!").max(32),
  limit: z.coerce.number().int().min(1).max(30).default(20),
});

const requestBodySchema = z.object({
  targetPlayerId: z.uuid("Mã người chơi không hợp lệ!"),
});

const targetParamsSchema = z.object({
  targetPlayerId: z.uuid("Mã người chơi không hợp lệ!"),
});

const respondBodySchema = z.object({
  action: z.enum(["accept", "reject"]),
});

export async function search(req, res) {
  const { q, limit } = searchQuerySchema.parse(req.query);
  const data = await friendService.searchPlayers({
    viewerId: req.user.id,
    query: q,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function getOverview(req, res) {
  const data = await friendService.getFriendsOverview(req.user.id);
  res.status(200).json({ success: true, data });
}

export async function sendRequest(req, res) {
  const { targetPlayerId } = requestBodySchema.parse(req.body);
  const data = await friendService.sendFriendRequest({
    playerId: req.user.id,
    targetPlayerId,
  });
  res.status(201).json({ success: true, data });
}

export async function respondRequest(req, res) {
  const { targetPlayerId } = targetParamsSchema.parse(req.params);
  const { action } = respondBodySchema.parse(req.body);
  const data = await friendService.respondFriendRequest({
    playerId: req.user.id,
    targetPlayerId,
    action,
  });
  res.status(200).json({ success: true, data });
}

export async function block(req, res) {
  const { targetPlayerId } = targetParamsSchema.parse(req.params);
  const data = await friendService.blockPlayer({
    playerId: req.user.id,
    targetPlayerId,
  });
  res.status(200).json({ success: true, data });
}

export async function remove(req, res) {
  const { targetPlayerId } = targetParamsSchema.parse(req.params);
  const data = await friendService.removeFriendship({
    playerId: req.user.id,
    targetPlayerId,
  });
  res.status(200).json({ success: true, data });
}
