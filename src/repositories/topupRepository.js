import prisma from "../config/db.js";
import { addCurrencyInTx } from "./economyRepository.js";

export function findActiveTopupPacks() {
  return prisma.topup_packs.findMany({
    where: { is_active: true },
    orderBy: { price_vnd: "asc" },
  });
}

export function findActiveTopupPackById(packId) {
  return prisma.topup_packs.findUnique({
    where: { id: packId },
  });
}

export function createPendingTopupOrder({
  playerId,
  packId,
  amountMoney,
  provider,
}) {
  return prisma.topup_orders.create({
    data: {
      player_id: playerId,
      pack_id: packId,
      amount_vnd: amountMoney,
      provider,
      status: "pending",
    },

    include: {
      topup_packs: true,
    },
  });
}

export function completeTopupOrderInTx({
  orderId,
  provider,
  providerTxnId,
  status,
}) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.topup_orders.findUnique({
      where: { id: orderId },
      include: { topup_packs: true },
    });
    if (!order) {
      return { outcome: "not_found" };
    }

    if (order.status !== "pending") {
      return { outcome: "already_processed", order };
    }

    const claimed = await tx.topup_orders.updateMany({
      where: {
        id: orderId,
        status: "pending",
      },
      data: {
        status,
        provider,
        provider_txn_id: providerTxnId,
        paid_at: status === "paid" ? new Date() : null,
      },
    });

    if (claimed.count === 0) {
      const latest = await tx.topup_orders.findUnique({
        where: { id: orderId },
      });

      return { outcome: "already_processed", order: latest };
    }

    if (status === "failed") {
      return {
        outcome: "marked_failed",
        orderId,
        status: "failed",
      };
    }

    const pack = order.topup_packs;
    const transactionIds = [];
    let latestBalance = null;

    if (pack.coins > 0) {
      const resCoins = await addCurrencyInTx(tx, {
        playerId: order.player_id,
        currency: "coins",
        amount: pack.coins,
        reason: "topup",
        refType: "topup_order",
        refId: order.id,
        idempotencyKey: `topup:${order.id}:coins`,
      });
      transactionIds.push(resCoins.transactionId);

      latestBalance = { coins: resCoins.coins, rau: resCoins.rau };
    }

    if (pack.rau > 0) {
      const resRau = await addCurrencyInTx(tx, {
        playerId: order.player_id,
        currency: "rau",
        amount: pack.rau,
        reason: "topup",
        refType: "topup_order",
        refId: order.id,
        idempotencyKey: `topup:${order.id}:rau`,
      });

      transactionIds.push(resRau.transactionId);
      latestBalance = { coins: resRau.coins, rau: resRau.rau };
    }

    return {
      outcome: "paid",
      orderId: order.id,
      status: "paid",
      credited: {
        coins: pack.coins,
        rau: pack.rau,
      },
      transactionIds,
      balance: latestBalance,
    };
  });
}
