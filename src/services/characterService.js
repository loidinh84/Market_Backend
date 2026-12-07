import { AppError } from "../utils/appError.js";

import * as economyRepo from "../repositories/economyRepository.js";
import * as characterRepo from "../repositories/characterRepository.js";

const CONST_PER_DAMAGE_LEVEL = 500;
const CONST_PER_HEALTH_LEVEL = 300;
const CONST_PER_DEFENSE_LEVEL = 800;

const DAMAGE_PER_LEVEL = 5;
const HEALTH_PER_LEVEL = 10;
const DEFENSE_PER_LEVEL = 5;

const MAX_COMBAT_STAT = 100;
const MAX_HEATH_LEVEL = 50;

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

  const totalCost =
    addDamageLevels * CONST_PER_DAMAGE_LEVEL +
    addHealthLevels * CONST_PER_HEALTH_LEVEL +
    addDefenseLevels * CONST_PER_DEFENSE_LEVEL;

  return characterRepo.upgradeCharacterStatsInTx({
    playerId,
    characterId,
    addDamageLevels,
    addHealthLevels,
    addDefenseLevels,
    totalCost,
    damagePerLevel: DAMAGE_PER_LEVEL,
    healthPerLevel: HEALTH_PER_LEVEL,
    defensePerLevel: DEFENSE_PER_LEVEL,
    maxCombatStat: MAX_COMBAT_STAT,
    maxHealthLevel: MAX_HEATH_LEVEL,
    idempotencyKey,
  });
}
