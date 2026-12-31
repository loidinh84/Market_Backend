import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { getOrSetCache } from "../utils/memoryCache.js";

import * as economyRepo from "../repositories/economyRepository.js";
import * as characterRepo from "../repositories/characterRepository.js";

const DEFAULT_UPGRADE_CONFIG = {
  damage: { cost: 500, perLevel: 5, maxStat: 100 },
  health: { cost: 300, perLevel: 10, maxLevel: 50 },
  defense: { cost: 800, perLevel: 5, maxStat: 100 },
};

async function getCharacterUpgradeConfig() {
  return getOrSetCache("config:character_upgrade_config", 60 * 1000, async () => {
    try {
      const row = await prisma.app_config.findUnique({
        where: { key: "character_upgrade_config" },
        select: { value: true },
      });
      const val = row?.value;
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const readPosInt = (v, fb) => {
          const n = Number(v);
          return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fb;
        };
        return {
          damage: {
            cost: readPosInt(val.damage?.cost, DEFAULT_UPGRADE_CONFIG.damage.cost),
            perLevel: readPosInt(val.damage?.perLevel, DEFAULT_UPGRADE_CONFIG.damage.perLevel),
            maxStat: readPosInt(val.damage?.maxStat, DEFAULT_UPGRADE_CONFIG.damage.maxStat),
          },
          health: {
            cost: readPosInt(val.health?.cost, DEFAULT_UPGRADE_CONFIG.health.cost),
            perLevel: readPosInt(val.health?.perLevel, DEFAULT_UPGRADE_CONFIG.health.perLevel),
            maxLevel: readPosInt(val.health?.maxLevel, DEFAULT_UPGRADE_CONFIG.health.maxLevel),
          },
          defense: {
            cost: readPosInt(val.defense?.cost, DEFAULT_UPGRADE_CONFIG.defense.cost),
            perLevel: readPosInt(val.defense?.perLevel, DEFAULT_UPGRADE_CONFIG.defense.perLevel),
            maxStat: readPosInt(val.defense?.maxStat, DEFAULT_UPGRADE_CONFIG.defense.maxStat),
          },
        };
      }
    } catch {
      // fallback to defaults
    }
    return DEFAULT_UPGRADE_CONFIG;
  });
}

export async function upgradeCharacterStats({
  playerId,
  characterId,
  addDamageLevels,
  addHealthLevels,
  addDefenseLevels,
  idempotencyKey = null,
}) {
  if (idempotencyKey) {
    const existingTx =
      await economyRepo.findTransactionByIdempotencyKey(idempotencyKey);
    if (existingTx) {
      if (existingTx.player_id !== playerId) {
        throw new AppError("Giao dịch không hợp lệ!", 409);
      }

      return {
        alreadyProcessed: true,
        characterId: Number(existingTx.ref_id),
        transactionId: existingTx.id.toString(),
        balanceAfter: Number(existingTx.balance_after),
      };
    }
  }

  const cfg = await getCharacterUpgradeConfig();
  const totalCost =
    addDamageLevels * cfg.damage.cost +
    addHealthLevels * cfg.health.cost +
    addDefenseLevels * cfg.defense.cost;

  return characterRepo.upgradeCharacterStatsInTx({
    playerId,
    characterId,
    addDamageLevels,
    addHealthLevels,
    addDefenseLevels,
    totalCost,
    damagePerLevel: cfg.damage.perLevel,
    healthPerLevel: cfg.health.perLevel,
    defensePerLevel: cfg.defense.perLevel,
    maxCombatStat: Math.max(cfg.damage.maxStat, cfg.defense.maxStat),
    maxHealthLevel: cfg.health.maxLevel,
    idempotencyKey,
  });
}
