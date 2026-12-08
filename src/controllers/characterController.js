import { z } from "zod";
import * as characterService from "../services/characterService.js";

const characterParamsSchema = z.object({
  characterId: z.coerce.number().int().min(0),
});

const upgradeBodySchema = z
  .object({
    addDamageLevels: z.number().int().min(0).max(20).default(0),
    addHealthLevels: z.number().int().min(0).max(50).default(0),
    addDefenseLevels: z.number().int().min(0).max(20).default(0),
  })
  .refine(
    (d) => d.addDamageLevels + d.addHealthLevels + d.addDefenseLevels > 0,
    { message: "Chọn ít nhất 1 chỉ số để nâng cấp!" },
  );

export async function upgradeStats(req, res) {
  const { characterId } = characterParamsSchema.parse(req.params);
  const body = upgradeBodySchema.parse(req.body);
  const rawKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : null;

  const data = await characterService.upgradeCharacterStats({
    playerId: req.user.id,
    characterId,
    ...body,
    idempotencyKey,
  });

  res.status(200).json({ success: true, data });
}
