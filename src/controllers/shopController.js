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
