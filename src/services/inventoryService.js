import crypto from "crypto";
import { AppError } from "../utils/appError.js";
import * as economyRepo from "../repositories/economyRepository.js";
import * as inventoryRepo from "../repositories/inventoryRepository.js";

const LUCK_BAG_ITEM_POOL = [
  "item_tra_da",
  "item_nuoc_mia",
  "item_bua_x2",
  "item_hat_giong",
];

function rollGiftRewards(giftId) {
  if (giftId === "gift_tan_thu") {
    return {
      coins: 300,
      rau: 50,
      items: [{ itemId: "item_tra_da", quantity: 2 }],
    };
  }

  const coins = crypto.randomInt(150, 401);
  const rau = crypto.randomInt(25, 66);
  const pickedItemId =
    LUCK_BAG_ITEM_POOL[crypto.randomInt(0, LUCK_BAG_ITEM_POOL.length)];

  return {
    coins,
    rau,
    items: [{ itemId: pickedItemId, quantity: 1 }],
  };
}

export async function openGiftBag({ playerId, giftId, idempotencyKey = null }) {
  if (idempotencyKey) {
    const existingTx = await economyRepo.findTransactionByIdempotencyKey(
      `${idempotencyKey}:coins`,
    );
    if (existingTx) {
      if (existingTx.player_id !== playerId) {
        throw new AppError("Giao dịch không hợp lệ!", 409);
      }
      return {
        alreadyProcessed: true,
        giftId: existingTx.ref_id,
        transactionId: existingTx.id.toString(),
      };
    }
  }

  const item = await inventoryRepo.findItemCatalogById(giftId);
  if (!item || item.kind !== "gift_bag") {
    throw new AppError("Vật phẩm này không phải là túi quà!", 400);
  }

  const rewards = rollGiftRewards(giftId);

  return inventoryRepo.openGiftBagInTx({
    playerId,
    giftId,
    rewards,
    idempotencyKey,
  });
}
