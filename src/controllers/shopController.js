import { z } from "zod";
import * as shopService from "../services/shopService.js";

const buyCharacterSchema = z.object({
  characterId: z.number().int().min(0),
  currency: z.enum(["coins", "rau"]),
});

const buySkinSchema = z.object({
  skinId: z.string().min(1),
  currency: z.enum(["coins", "rau"]),
});

const buyItemSchema = z.object({
  itemId: z.string().trim().min(1, "Vui lòng chọn vật phẩm!"),
  currency: z.enum(["coins", "rau"]),
  quantity: z.number().int().min(1).max(99).default(1),
});

const transactionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  currency: z.enum(["coins", "rau", "gacha_tickets"]).optional(),
});

export async function buyCharacter(req, res) {
  const { characterId, currency } = buyCharacterSchema.parse(req.body);
  const rawKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : null;

  const data = await shopService.buyCharacter({
    playerId: req.user.id,
    characterId,
    currency,
    idempotencyKey,
  });

  res.status(200).json({ success: true, data });
}

export async function buySkin(req, res) {
  const { skinId, currency } = buySkinSchema.parse(req.body);
  const rawKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : null;

  const data = await shopService.buySkin({
    playerId: req.user.id,
    skinId,
    currency,
    idempotencyKey,
  });

  res.status(200).json({ success: true, data });
}

export async function buyItem(req, res) {
  const { itemId, currency, quantity } = buyItemSchema.parse(req.body);
  const rawKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : null;

  const data = await shopService.buyItem({
    playerId: req.user.id,
    itemId,
    currency,
    quantity,
    idempotencyKey,
  });

  res.status(200).json({ success: true, data });
}

export async function getTransactions(req, res) {
  const { page, limit, currency } = transactionsQuerySchema.parse(req.query);

  const data = await shopService.getTransactionHistory({
    playerId: req.user.id,
    currency,
    page,
    limit,
  });

  res.status(200).json({ success: true, data });
}
