import { AppError } from "../utils/appError.js";
import * as marketRepo from "../repositories/marketRepository.js";
import { sendToPlayer } from "../realtime/wsServer.js";
import { notifyMarketListingSold } from "./pushNotificationService.js";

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

  if (giveType === "Item") {
    const giveItem = await marketRepo.findItemById(giveItemId);
    if (!giveItem) {
      throw new AppError("Vật phẩm rao bán không tồn tại!", 404);
    }
  }

  if (receiveType === "Item") {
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
