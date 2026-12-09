import { z } from "zod";
import * as gachaService from "../services/gachaService.js";

const buyTicketsSchema = z.object({
  currency: z.enum(["coins", "rau"]),
  quantity: z.number().int().min(1).max(100),
});

const pullSchema = z.object({
  count: z.union([z.literal(1), z.literal(10)]),
});

const claimMilestoneSchema = z.object({
  pullsRequired: z.number().int().min(1),
});

const historyQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export async function getStatus(req, res) {
  const data = await gachaService.getGachaStatus(req.user.id);
  res.status(200).json({ success: true, data });
}

export async function buyTickets(req, res) {
  const { currency, quantity } = buyTicketsSchema.parse(req.body);
  const rawKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : null;

  const data = await gachaService.buyGachaTickets({
    playerId: req.user.id,
    currency,
    quantity,
    idempotencyKey,
  });

  res.status(200).json({ success: true, data });
}

export async function pull(req, res) {
  const { count } = pullSchema.parse(req.body);
  const rawKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : null;

  const data = await gachaService.pullGacha({
    playerId: req.user.id,
    count,
    idempotencyKey,
  });

  res.status(200).json({ success: true, data });
}

export async function claimMilestone(req, res) {
  const { pullsRequired } = claimMilestoneSchema.parse(req.body);
  const data = await gachaService.claimGachaMilestone({
    playerId: req.user.id,
    pullsRequired,
  });
  res.status(200).json({ success: true, data });
}

export async function getHistory(req, res) {
  const { page, limit } = historyQuerySchema.parse(req.query);
  const data = await gachaService.getGachaHistory({
    playerId: req.user.id,
    page,
    limit,
  });
  res.status(200).json({ success: true, data });
}
