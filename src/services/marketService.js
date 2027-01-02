import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import * as marketRepo from "../repositories/marketRepository.js";
import { sendToPlayer } from "../realtime/wsServer.js";
import { notifyMarketListingSold } from "./pushNotificationService.js";

const MAX_OPEN_LISTINGS_PER_SELLER = 10;
const MARKET_MIN_LEVEL = 3;
const MARKET_MIN_MATCHES = 2;

export function isTradableMarketItemId(itemId) {
  if (typeof itemId !== "string" || !itemId.trim()) return false;
  return !itemId.trim().toLowerCase().startsWith("gift_");
}

async function assertMarketTradeEligibility(playerId) {
  const p = await prisma.players.findUnique({
    where: { id: playerId },
    select: { level: true, total_matches: true },
  });
  if (!p) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }
  if (
    Number(p.level || 1) < MARKET_MIN_LEVEL &&
    Number(p.total_matches || 0) < MARKET_MIN_MATCHES
  ) {
    throw new AppError(
      `Cần đạt Cấp ${MARKET_MIN_LEVEL} hoặc hoàn thành ít nhất ${MARKET_MIN_MATCHES} trận để giao dịch trên Chợ Phiên!`,
      403,
    );
  }
}

function formatListing(row, viewerPlayerId) {
  return {
    id: row.id.toString(),
    sellerId: row.seller_id,
    sellerName:
      row.players_market_listings_seller_idToplayers?.display_name ??
      "Tiểu thương",
    isMine: row.seller_id === viewerPlayerId,
    giveType: row.give_type,
    giveItemId: row.give_item_id,
    giveAmount: row.give_amount,
    receiveType: row.receive_type,
    receiveItemId: row.receive_item_id,
    receiveAmount: row.receive_amount,
    status: row.status,
    createdAt: row.created_at,
  };
}

export async function listOpenListings({
  viewerPlayerId,
  onlyMine = false,
  page = 1,
  limit = 20,
}) {
  const { items, total } = await marketRepo.findOpenListings({
    sellerId: onlyMine ? viewerPlayerId : null,
    page,
    limit,
  });

  const totalPages = Math.ceil(total / limit);

  return {
    items: items.map((row) => formatListing(row, viewerPlayerId)),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}

export async function createListing({
  sellerId,
  giveType,
  giveItemId = null,
  giveAmount,
  receiveType,
  receiveItemId = null,
  receiveAmount,
}) {
  if (
    giveType === receiveType &&
    (giveType !== "Item" || giveItemId === receiveItemId)
  ) {
    throw new AppError("Không thể đăng đổi 2 loại tài sản giống nhau!", 400);
  }

  await assertMarketTradeEligibility(sellerId);

  const openCount = await prisma.market_listings.count({
    where: { seller_id: sellerId, status: "open" },
  });
  if (openCount >= MAX_OPEN_LISTINGS_PER_SELLER) {
    throw new AppError(
      `Bạn chỉ có thể đăng tối đa ${MAX_OPEN_LISTINGS_PER_SELLER} sạp hàng đang mở cùng lúc!`,
      400,
    );
  }

  if (giveType === "Item") {
    if (!isTradableMarketItemId(giveItemId)) {
      throw new AppError("Túi quà không thể trao đổi trên Chợ Phiên!", 400);
    }
    const giveItem = await marketRepo.findItemById(giveItemId);
    if (!giveItem) {
      throw new AppError("Vật phẩm rao bán không tồn tại!", 404);
    }
  }

  if (receiveType === "Item") {
    if (!isTradableMarketItemId(receiveItemId)) {
      throw new AppError("Túi quà không thể yêu cầu trao đổi trên Chợ Phiên!", 400);
    }
    const receiveItem = await marketRepo.findItemById(receiveItemId);
    if (!receiveItem) {
      throw new AppError("Vật phẩm muốn nhận không tồn tại!", 404);
    }
  }

  const created = await marketRepo.createListingWithEscrowInTx({
    sellerId,
    giveType,
    giveItemId: giveType === "Item" ? giveItemId : null,
    giveAmount,
    receiveType,
    receiveItemId: receiveType === "Item" ? receiveItemId : null,
    receiveAmount,
  });

  return formatListing(created, sellerId);
}

export async function cancelListing({ listingId, sellerId }) {
  return marketRepo.cancelListingWithRefundInTx({
    listingId: BigInt(listingId),
    sellerId,
  });
}

export async function buyListing({ listingId, buyerId }) {
  await assertMarketTradeEligibility(buyerId);
  const result = await marketRepo.buyListingInTx({
    listingId: BigInt(listingId),
    buyerId,
  });

  if (result?.sellerId) {
    sendToPlayer(result.sellerId, "market_listing_sold", {
      listingId: result.listingId,
      buyerName: result.buyerName,
      soldAsset: result.received,
      earnedAsset: result.paid,
      sellerBalance: result.sellerBalance,
    });

    // Đẩy thông báo Android nếu người bán đang offline (non-blocking)
    void notifyMarketListingSold({
      sellerPlayerId: result.sellerId,
      buyerName: result.buyerName,
      earnedAsset: result.paid,
      listingId: result.listingId,
    }).catch((err) => {
      console.warn("[FCM] Lỗi gửi push market_sold:", err?.message || err);
    });
  }

  return result;
}
