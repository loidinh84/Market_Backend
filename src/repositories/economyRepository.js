import prisma from "../config/db.js";

export function findTransactionByIdempotencyKey(idempotencyKey) {
  return prisma.currency_transactions.findUnique({
    where: { idempotency_key: idempotencyKey },
  });
}

export async function spendCurrencyInTx(
  tx,
  {
    playerId,
    currency,
    amount,
    reason,
    refType = null,
    refId = null,
    idempotencyKey = null,
  },
) {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("Amount must be a positive integer");
  }

  const value = BigInt(amount);

  if (currency !== "coins" && currency !== "rau") {
    throw new Error(`Unsupported currency: ${currency}`);
  }

  const updated = await tx.players.updateMany({
    where: {
      id: playerId,
      [currency]: { gte: value },
    },
    data: {
      [currency]: { decrement: value },
      updated_at: new Date(),
    },
  });

  if (updated.count === 0) {
    return null;
  }

  const player = await tx.players.findUnique({
    where: { id: playerId },
    select: { coins: true, rau: true },
  });

  const balanceAfter = player[currency];

  const txLog = await tx.currency_transactions.create({
    data: {
      player_id: playerId,
      currency,
      delta: -value,
      balance_after: balanceAfter,
      reason,
      ref_type: refType,
      ref_id: refId,
      idempotency_key: idempotencyKey,
    },
  });

  return {
    transactionId: txLog.id.toString(),
    coins: Number(player.coins),
    rau: Number(player.rau),
  };
}

export async function addCurrencyInTx(
  tx,
  {
    playerId,
    currency,
    amount,
    reason,
    refType = null,
    refId = null,
    idempotencyKey = null,
  },
) {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("Amount must be a positive integer");
  }

  if (currency !== "coins" && currency !== "rau") {
    throw new Error(`Unsupported currency: ${currency}`);
  }

  const value = BigInt(amount);

  const player = await tx.players.update({
    where: { id: playerId },
    data: {
      [currency]: { increment: value },
      updated_at: new Date(),
    },
    select: { coins: true, rau: true },
  });

  const balanceAfter = player[currency];

  const txLog = await tx.currency_transactions.create({
    data: {
      player_id: playerId,
      currency,
      delta: value,
      balance_after: balanceAfter,
      reason,
      ref_type: refType,
      ref_id: refId,
      idempotency_key: idempotencyKey,
    },
  });

  return {
    transactionId: txLog.id.toString(),
    coins: Number(player.coins),
    rau: Number(player.rau),
  };
}

export async function findPlayerTransactions({
  playerId,
  currency = null,
  page = 1,
  limit = 20,
}) {
  const where = {
    player_id: playerId,
    ...(currency ? { currency } : {}),
  };

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    prisma.currency_transactions.findMany({
      where,
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      skip,
      take: limit,
    }),

    prisma.currency_transactions.count({
      where,
    }),
  ]);
  return { items, total };
}
