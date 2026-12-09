import { z } from "zod";
import * as inventoryService from "../services/inventoryService.js";

const openGiftSchema = z.object({
  giftId: z.string().trim().min(1, "Vui lòng chọn túi quà!"),
});

export async function openGift(req, res) {
  const { giftId } = openGiftSchema.parse(req.body);
  const rawKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : null;

  const data = await inventoryService.openGiftBag({
    playerId: req.user.id,
    giftId,
    idempotencyKey,
  });

  res.status(200).json({ success: true, data });
}
