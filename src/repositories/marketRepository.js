import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { addCurrencyInTx, spendCurrencyInTx } from "./economyRepository.js";

function mapMarketTypeToCurrency(assetType) {
  if (assetType === "Gold") return "coins";
  if (assetType === "Rau") return "rau";
  return null;
}

export async function deductAssetInTx(
  tx,
  {
    playerId,
    type,
    itemId = null,
    amount,
    reason,
    refId,
    idempotencyKey = null,
  },
) {
  if (type === "Item") {
    const consumed = await tx.player_inventory.updateMany({
      where: {
        player_id: playerId,
        item_id: itemId,
        quantity: { gte: amount },
      },
      data: {
        quantity: { decrement: amount },
      },
    });

    if (consumed.count === 0) {
      throw new AppError("Bạn không đủ vật phẩm để thực hiện giao dịch!", 400);
    }
    return null;
  }

  const currency = mapMarketTypeToCurrency(type);
  const spent = await spendCurrencyInTx(tx, {
    playerId,
    currency,
    amount,
    reason,
    refType: "market_listing",
    refId,
    idempotencyKey,
  });

  if (!spent) {
    throw new AppError("Bạn không đủ số dư để thực hiện giao dịch!", 400);
  }
  return spent;
}

export async function grantAssetInTx(
  tx,
  {
    playerId,
    type,
    itemId = null,
    amount,
    reason,
    refId,
    idempotencyKey = null,
  },
) {
  if (type === "Item") {
    await tx.player_inventory.upsert({
      where: {
        player_id_item_id: {
          player_id: playerId,
          item_id: itemId,
        },
      },
      update: {
        quantity: { increment: amount },
        last_received_at: new Date(),
      },
      create: {
        player_id: playerId,
        item_id: itemId,
        quantity: amount,
        last_received_at: new Date(),
      },
    });
    return null;
  }

  const currency = mapMarketTypeToCurrency(type);
  return addCurrencyInTx(tx, {
    playerId,
    currency,
    amount,
    reason,
    refType: "market_listing",
    refId,
    idempotencyKey,
  });
}

export function findItemById(itemId) {
  return prisma.items.findUnique({
    where: { id: itemId },
    select: { id: true, name: true },
  });
}

export async function findOpenListings({
  sellerId = null,
  page = 1,
  limit = 20,
}) {
  const where = {
    status: "open",
    ...(sellerId ? { seller_id: sellerId } : {}),
  };

  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    prisma.market_listings.findMany({
      where,
      include: {
        players_market_listings_seller_idToplayers: {
          select: { id: true, display_name: true },
        },
      },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      skip,
      take: limit,
    }),
    prisma.market_listings.count({ where }),
  ]);

  return { items, total };
}

export function createListingWithEscrowInTx({
  sellerId,
  giveType,
  giveItemId,
  giveAmount,
  receiveType,
  receiveItemId,
  receiveAmount,
}) {
  return prisma.$transaction(async (tx) => {
    const listing = await tx.market_listings.create({
      data: {
        seller_id: sellerId,
        give_type: giveType,
        give_item_id: giveType === "Item" ? giveItemId : null,
        give_amount: giveAmount,
        receive_type: receiveType,
        receive_item_id: receiveType === "Item" ? receiveItemId : null,
        receive_amount: receiveAmount,
        status: "open",
      },
      include: {
        players_market_listings_seller_idToplayers: {
          select: { id: true, display_name: true },
        },
      },
    });

    await deductAssetInTx(tx, {
      playerId: sellerId,
      type: giveType,
      itemId: giveItemId,
      amount: giveAmount,
      reason: "market_escrow",
      refId: listing.id.toString(),
    });

    return listing;
  });
}

export function cancelListingWithRefundInTx({ listingId, sellerId }) {
  return prisma.$transaction(async (tx) => {
    const listing = await tx.market_listings.findUnique({
      where: { id: listingId },
    });

    if (!listing) {
      throw new AppError("Không tìm thấy sạp hàng!", 404);
    }

    if (listing.seller_id !== sellerId) {
      throw new AppError(
        "Bạn không có quyền hủy sạp hàng của người khác!",
        403,
      );
    }

    const cancelled = await tx.market_listings.updateMany({
      where: {
        id: listingId,
        seller_id: sellerId,
        status: "open",
      },
      data: {
        status: "cancelled",
      },
    });

    if (cancelled.count === 0) {
      throw new AppError("Sạp hàng đã được mua hoặc đã hủy trước đó!", 409);
    }

    await grantAssetInTx(tx, {
      playerId: sellerId,
      type: listing.give_type,
      itemId: listing.give_item_id,
      amount: listing.give_amount,
      reason: "market_refund",
      refId: listing.id.toString(),
      idempotencyKey: `market_refund:${listing.id.toString()}`,
    });

    return {
      listingId: listing.id.toString(),
      status: "cancelled",
      refunded: {
        type: listing.give_type,
        itemId: listing.give_item_id,
        amount: listing.give_amount,
      },
    };
  });
}

export function buyListingInTx({ listingId, buyerId }) {
  return prisma.$transaction(
    async (tx) => {
      const listing = await tx.market_listings.findUnique({
        where: { id: listingId },
      });

      if (!listing) {
        throw new AppError("Không tìm thấy sạp hàng!", 404);
      }

      if (listing.seller_id === buyerId) {
        throw new AppError("Không thể tự mua sạp hàng của chính mình!", 400);
      }

      const completedAt = new Date();
      const claimed = await tx.market_listings.updateMany({
        where: {
          id: listingId,
          status: "open",
        },
        data: {
          status: "completed",
          buyer_id: buyerId,
          completed_at: completedAt,
        },
      });

      if (claimed.count === 0) {
        throw new AppError("Sạp hàng đã có người mua hoặc đã bị hủy!", 409);
      }

      const refId = listing.id.toString();

      await deductAssetInTx(tx, {
        playerId: buyerId,
        type: listing.receive_type,
        itemId: listing.receive_item_id,
        amount: listing.receive_amount,
        reason: "market_buy_pay",
        refId,
        idempotencyKey: `market_buy:${refId}:buyer_pay`,
      });

      await grantAssetInTx(tx, {
        playerId: buyerId,
        type: listing.give_type,
        itemId: listing.give_item_id,
        amount: listing.give_amount,
        reason: "market_buy_receive",
        refId,
        idempotencyKey: `market_buy:${refId}:buyer_receive`,
      });

      await grantAssetInTx(tx, {
        playerId: listing.seller_id,
        type: listing.receive_type,
        itemId: listing.receive_item_id,
        amount: listing.receive_amount,
        reason: "market_sell_receive",
        refId,
        idempotencyKey: `market_buy:${refId}:seller_receive`,
      });

      const [buyer, seller] = await Promise.all([
        tx.players.findUnique({
          where: { id: buyerId },
          select: { coins: true, rau: true, display_name: true },
        }),
        tx.players.findUnique({
          where: { id: listing.seller_id },
          select: { coins: true, rau: true },
        }),
      ]);

      return {
        listingId: refId,
        sellerId: listing.seller_id,
        buyerName: buyer?.display_name ?? "Tiểu thương",
        status: "completed",
        completedAt,
        paid: {
          type: listing.receive_type,
          itemId: listing.receive_item_id,
          amount: listing.receive_amount,
        },
        received: {
          type: listing.give_type,
          itemId: listing.give_item_id,
          amount: listing.give_amount,
        },
        buyerBalance: {
          coins: Number(buyer.coins),
          rau: Number(buyer.rau),
        },
        sellerBalance: seller
          ? {
              coins: Number(seller.coins),
              rau: Number(seller.rau),
            }
          : null,
      };
    },
    { timeout: 15000 },
  );
}
