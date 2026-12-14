import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { getOrSetCache } from "../utils/memoryCache.js";
import { spendCurrencyInTx } from "./economyRepository.js";

const SHOP_PRICE_CACHE_TTL_MS = 2 * 60 * 1000;

export function findCharacterCatalogById(characterId) {
  return prisma.characters.findUnique({
    where: { id: characterId },
  });
}

export function findOwnedCharacter(playerId, characterId) {
  return prisma.player_characters.findUnique({
    where: {
      player_id_character_id: {
        player_id: playerId,
        character_id: characterId,
      },
    },
  });
}

export function buyCharacterInTx({
  playerId,
  characterId,
  currency,
  price,
  idempotencyKey,
}) {
  return prisma.$transaction(async (tx) => {
    const alreadyOwned = await tx.player_characters.findUnique({
      where: {
        player_id_character_id: {
          player_id: playerId,
          character_id: characterId,
        },
      },
    });

    if (alreadyOwned) {
      throw new AppError("Bạn đã sở hữu nhân vật này rồi!", 409);
    }
    const spent = await spendCurrencyInTx(tx, {
      playerId,
      currency,
      amount: price,
      reason: "buy_character",
      refType: "character",
      refId: String(characterId),
      idempotencyKey,
    });

    if (!spent) {
      throw new AppError("Không đủ số dư để mua nhân vật!", 400);
    }

    const unlocked = await tx.player_characters.create({
      data: {
        player_id: playerId,
        character_id: characterId,
      },
    });

    return {
      characterId: unlocked.character_id,
      unlockedAt: unlocked.unlocked_at,
      transactionId: spent.transactionId,
      balance: {
        coins: spent.coins,
        rau: spent.rau,
      },
    };
  });
}

export function findSkinCatalogById(skinId) {
  return prisma.skins.findUnique({
    where: { id: skinId },
  });
}

export function buySkinInTx({
  playerId,
  skinId,
  currency,
  price,
  idempotencyKey,
}) {
  return prisma.$transaction(async (tx) => {
    const alreadyOwned = await tx.player_skins.findUnique({
      where: {
        player_id_skin_id: {
          player_id: playerId,
          skin_id: skinId,
        },
      },
    });
    if (alreadyOwned) {
      throw new AppError("Bạn đã sở hữu trang phục này rồi!", 409);
    }

    const spent = await spendCurrencyInTx(tx, {
      playerId,
      currency,
      amount: price,
      reason: "buy_skin",
      refType: "skin",
      refId: skinId,
      idempotencyKey,
    });

    if (!spent) {
      throw new AppError("Không đủ tài nguyên để mua trang phục!", 400);
    }

    const unlocked = await tx.player_skins.create({
      data: {
        player_id: playerId,
        skin_id: skinId,
      },
    });

    return {
      skinId: unlocked.skin_id,
      acquiredAt: unlocked.acquired_at,
      transactionId: spent.transactionId,
      balance: {
        coins: spent.coins,
        rau: spent.rau,
      },
    };
  });
}

export function findItemCatalogById(itemId) {
  return prisma.items.findUnique({
    where: { id: itemId },
  });
}

export function findShopItemPricesConfig() {
  return getOrSetCache("config:shop_item_prices", SHOP_PRICE_CACHE_TTL_MS, () =>
    prisma.app_config.findUnique({
      where: { key: "shop_item_prices" },
    }),
  );
}

export function buyItemInTx({
  playerId,
  itemId,
  currency,
  quantity,
  totalCost,
  idempotencyKey = null,
}) {
  return prisma.$transaction(async (tx) => {
    const spent = await spendCurrencyInTx(tx, {
      playerId,
      currency,
      amount: totalCost,
      reason: "buy_item",
      refType: "item",
      refId: itemId,
      idempotencyKey,
    });

    if (!spent) {
      throw new AppError("Không đủ tài nguyên để mua vật phẩm!", 400);
    }

    const updatedInv = await tx.player_inventory.upsert({
      where: {
        player_id_item_id: {
          player_id: playerId,
          item_id: itemId,
        },
      },
      update: {
        quantity: { increment: quantity },
        last_received_at: new Date(),
      },
      create: {
        player_id: playerId,
        item_id: itemId,
        quantity,
        last_received_at: new Date(),
      },
      select: { quantity: true },
    });

    return {
      itemId,
      quantityAdded: quantity,
      newQuantity: updatedInv.quantity,
      totalCost,
      currency,
      transactionId: spent.transactionId,
      balance: {
        coins: spent.coins,
        rau: spent.rau,
      },
    };
  });
}
