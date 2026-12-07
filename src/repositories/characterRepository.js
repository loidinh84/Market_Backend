import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { spendCurrencyInTx } from "./economyRepository.js";

export function upgradeCharacterStatsInTx({
  playerId,
  characterId,
  addDamageLevels,
  addHealthLevels,
  addDefenseLevels,
  totalCost,
  damagePerLevel,
  healthPerLevel,
  defensePerLevel,
  maxCombatStat,
  maxHealthLevel,
  idempotencyKey = null,
}) {
  return prisma.$transaction(async (tx) => {
    const owned = await tx.player_characters.findUnique({
      where: {
        player_id_character_id: {
          player_id: playerId,
          character_id: characterId,
        },
      },
      include: {
        characters: true,
      },
    });

    if (!owned) {
      throw new AppError("Bạn chưa sở hữu nhân vật này", 403);
    }

    const nextDamageLevel = owned.damage_level + addDamageLevels;
    const nextHealthLevel = owned.health_level + addHealthLevels;
    const nextDefenseLevel = owned.defense_level + addDefenseLevels;

    const nextDamage =
      owned.characters.base_damage + nextDamageLevel * damagePerLevel;
    const nextHealth =
      owned.characters.base_health + nextHealthLevel * healthPerLevel;
    const nextDefense =
      owned.characters.base_defense + nextDefenseLevel * defensePerLevel;

    if (nextDamage > maxCombatStat) {
      throw new AppError("Đã đạt tối đa!", 400);
    }

    if (nextHealthLevel > maxHealthLevel) {
      throw new AppError("Đã đạt tối đa!", 400);
    }

    if (nextDefense > maxCombatStat) {
      throw new AppError("Đã đạt tối đa!", 400);
    }

    const updated = await tx.player_characters.updateMany({
      where: {
        player_id: playerId,
        character_id: characterId,
        damage_level: owned.damage_level,
        health_level: owned.health_level,
        defense_level: owned.defense_level,
      },
      data: {
        damage_level: nextDamageLevel,
        health_level: nextHealthLevel,
        defense_level: nextDefenseLevel,
      },
    });

    if (updated.count === 0) {
      throw new AppError("Thông số đã thay đổi, vui lòng thử lại!", 409);
    }

    const spent = await spendCurrencyInTx(tx, {
      playerId,
      currency: "coins",
      amount: totalCost,
      reason: "upgrade_character",
      refType: "character",
      refId: String(characterId),
      idempotencyKey,
    });

    if (!spent) {
      throw new AppError("Không đủ tài nguyên để nâng cấp!", 400);
    }

    return {
      characterId,
      levels: {
        damageLevel: nextDamageLevel,
        healthLevel: nextHealthLevel,
        defenseLevel: nextDefenseLevel,
      },
      stats: {
        damage: nextDamage,
        health: nextHealth,
        defense: nextDefense,
      },
      totalCost,
      transactionId: spent.transactionId,
      balance: {
        coins: spent.coins,
        rau: spent.rau,
      },
    };
  });
}
