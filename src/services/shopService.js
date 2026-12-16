import { AppError } from "../utils/appError.js";
import * as economyRepo from "../repositories/economyRepository.js";
import * as shopRepo from "../repositories/shopRepository.js";

export async function buyCharacter({
  playerId,
  characterId,
  currency,
  idempotencyKey = null,
}) {
  if (idempotencyKey) {
    const existingTx = await checkIdempotency(playerId, idempotencyKey);
    if (existingTx) {
      return {
        alreadyProcessed: true,
        characterId: Number(existingTx.ref_id),
        transactionId: existingTx.id.toString(),
        balanceAfter: Number(existingTx.balance_after),
      };
    }
  }
  const character = await shopRepo.findCharacterCatalogById(characterId);
  if (!character) {
    throw new AppError("Không tìm thấy nhân vật!", 404);
  }

  if (character.is_default) {
    throw new AppError("Nhân vật mặc định đã được mở khóa sẵn!", 409);
  }

  const price =
    currency === "coins" ? character.price_coins : character.price_rau;

  if (price === null || price <= 0) {
    throw new AppError("Nhân vật này không bán bằng loại tiền đã chọn!", 400);
  }

  try {
    return await shopRepo.buyCharacterInTx({
      playerId,
      characterId,
      currency,
      price,
      idempotencyKey,
    });
  } catch (err) {
    if (err?.code === "P2002" && idempotencyKey) {
      const existingTx = await checkIdempotency(playerId, idempotencyKey);
      if (existingTx) {
        return {
          alreadyProcessed: true,
          characterId: Number(existingTx.ref_id),
          transactionId: existingTx.id.toString(),
          balanceAfter: Number(existingTx.balance_after),
        };
      }
    }
    throw err;
  }
}

async function checkIdempotency(playerId, idempotencyKey) {
  if (!idempotencyKey) return null;

  const existingTx =
    await economyRepo.findTransactionByIdempotencyKey(idempotencyKey);
  if (!existingTx) return null;

  if (existingTx.player_id !== playerId) {
    throw new AppError("Giao dịch không hợp lệ!", 409);
  }

  return existingTx;
}

export async function buySkin({
  playerId,
  skinId,
  currency,
  idempotencyKey = null,
}) {
  const existingTx = await checkIdempotency(playerId, idempotencyKey);
  if (existingTx) {
    return {
      alreadyProcessed: true,
      skinId: existingTx.ref_id,
      transactionId: existingTx.id.toString(),
      balanceAfter: Number(existingTx.balance_after),
    };
  }

  const skin = await shopRepo.findSkinCatalogById(skinId);
  if (!skin) {
    throw new AppError("Không tìm thấy trang phục!", 404);
  }

  if (skin.is_default) {
    throw new AppError("Trang phục mặc định đã được mở khóa sẵn!", 409);
  }

  const price = currency === "coins" ? skin.price_coins : skin.price_rau;
  if (price === null || price <= 0) {
    throw new AppError("Trang phục này không bán bằng loại tiền đã chọn!", 400);
  }

  try {
    return await shopRepo.buySkinInTx({
      playerId,
      skinId,
      currency,
      price,
      idempotencyKey,
    });
  } catch (err) {
    if (err?.code === "P2002" && idempotencyKey) {
      const existingTx = await checkIdempotency(playerId, idempotencyKey);
      if (existingTx) {
        return {
          alreadyProcessed: true,
          skinId: existingTx.ref_id,
          transactionId: existingTx.id.toString(),
          balanceAfter: Number(existingTx.balance_after),
        };
      }
    }
    throw err;
  }
}

export async function buyItem({
  playerId,
  itemId,
  currency,
  quantity,
  idempotencyKey = null,
}) {
  const existingTx = await checkIdempotency(playerId, idempotencyKey);
  if (existingTx) {
    return {
      alreadyProcessed: true,
      itemId: existingTx.ref_id,
      transactionId: existingTx.id.toString(),
      balanceAfter: Number(existingTx.balance_after),
    };
  }

  const [item, priceConfig] = await Promise.all([
    shopRepo.findItemCatalogById(itemId),
    shopRepo.findShopItemPricesConfig(),
  ]);

  if (!item) {
    throw new AppError("Không tìm thấy vật phẩm!", 404);
  }

  const unitPrice = priceConfig?.value?.[itemId]?.[currency];
  if (!Number.isInteger(unitPrice) || unitPrice <= 0) {
    throw new AppError("Vật phẩm không bán bằng tài nguyên này!", 400);
  }

  const totalCost = unitPrice * quantity;

  try {
    return await shopRepo.buyItemInTx({
      playerId,
      itemId,
      currency,
      quantity,
      totalCost,
      idempotencyKey,
    });
  } catch (err) {
    if (err?.code === "P2002" && idempotencyKey) {
      const existingTx = await checkIdempotency(playerId, idempotencyKey);
      if (existingTx) {
        return {
          alreadyProcessed: true,
          itemId: existingTx.ref_id,
          transactionId: existingTx.id.toString(),
          balanceAfter: Number(existingTx.balance_after),
        };
      }
    }
    throw err;
  }
}

export async function getTransactionHistory({
  playerId,
  currency = null,
  page = 1,
  limit = 20,
}) {
  const { items, total } = await economyRepo.findPlayerTransactions({
    playerId,
    currency,
    page,
    limit,
  });

  const totalPages = Math.ceil(total / limit);

  return {
    items: items.map((t) => ({
      id: t.id.toString(),
      currency: t.currency,
      delta: Number(t.delta),
      balanceAfter: Number(t.balance_after),
      reason: t.reason,
      refType: t.ref_type,
      refId: t.ref_id,
      createdAt: t.created_at,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}
