import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { addCurrencyInTx } from "./economyRepository.js";

export function findItemCatalogById(itemId) {
  return prisma.items.findUnique({
    where: { id: itemId },
  });
}

export function openGiftBagInTx({
  playerId,
  giftId,
  rewards,
  idempotencyKey = null,
}) {
  return prisma.$transaction(async (tx) => {
    const consumed = await tx.player_inventory.updateMany({
      where: {
        player_id: playerId,
        item_id: giftId,
        quantity: { gte: 1 },
      },
      data: {
        quantity: { decrement: 1 },
      },
    });

    if (consumed.count === 0) {
      throw new AppError("Bạn không có túi quà này trong túi đồ!", 400);
    }

    const remainingRow = await tx.player_inventory.findUnique({
      where: {
        player_id_item_id: {
          player_id: playerId,
          item_id: giftId,
        },
      },
      select: { quantity: true },
    });

    let latestBalance = null;

    if (rewards.coins > 0) {
      const resCoins = await addCurrencyInTx(tx, {
        playerId,
        currency: "coins",
        amount: rewards.coins,
        reason: "open_gift",
        refType: "item",
        refId: giftId,
        idempotencyKey: idempotencyKey ? `${idempotencyKey}:coins` : null,
      });
      latestBalance = { coins: resCoins.coins, rau: resCoins.rau };
    }

    if (rewards.rau > 0) {
      const resRau = await addCurrencyInTx(tx, {
        playerId,
        currency: "rau",
        amount: rewards.rau,
        reason: "open_gift",
        refType: "item",
        refId: giftId,
        idempotencyKey: idempotencyKey ? `${idempotencyKey}:rau` : null,
      });
      latestBalance = { coins: resRau.coins, rau: resRau.rau };
    }

    for (const item of rewards.items) {
      await tx.player_inventory.upsert({
        where: {
          player_id_item_id: {
            player_id: playerId,
            item_id: item.itemId,
          },
        },
        update: {
          quantity: { increment: item.quantity },
          last_received_at: new Date(),
        },
        create: {
          player_id: playerId,
          item_id: item.itemId,
          quantity: item.quantity,
          last_received_at: new Date(),
        },
      });
    }

    return {
      giftId,
      remainingQuantity: remainingRow ? remainingRow.quantity : 0,
      rewards,
      balance: latestBalance,
    };
  });
}
