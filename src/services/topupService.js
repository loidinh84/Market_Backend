import crypto from "crypto";
import { AppError } from "../utils/appError.js";
import * as topupRepo from "../repositories/topupRepository.js";

export async function listTopupPacks() {
  const packs = await topupRepo.findActiveTopupPacks();

  return packs.map((p) => ({
    id: p.id,
    name: p.name,
    priceVnd: p.price_vnd,
    coins: p.coins,
    rau: p.rau,
  }));
}

export async function createTopupOrder({ playerId, packId, provider }) {
  const pack = await topupRepo.findActiveTopupPackById(packId);
  if (!pack || !pack.is_active) {
    throw new AppError("Gói nạp không tồn tại hoặc đã ngừng bán!", 404);
  }

  const order = await topupRepo.createPendingTopupOrder({
    playerId,
    packId: pack.id,
    amountMoney: pack.price_vnd,
    provider,
  });
  return {
    orderId: order.id,
    packId: order.pack_id,
    packName: order.topup_packs.name,
    amountMoney: order.amount_vnd,
    provider: order.provider,
    status: order.status,
    createdAt: order.created_at,
  };
}

function verifyWebhookSignature(rawBody, signatureHeader) {
  if (typeof rawBody !== "string" || typeof signatureHeader !== "string") {
    return false;
  }

  const secret = process.env.TOPUP_WEBHOOK_SECRET;
  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf-8")
    .digest("hex");

  const expectedBuf = Buffer.from(expectedHex, "utf-8");
  const receivedBuf = Buffer.from(
    signatureHeader.trim().toLowerCase(),
    "utf-8",
  );

  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

export async function handleTopupWebhook({
  rawBody,
  signatureHeader,
  orderId,
  provider,
  providerTxnId,
  status,
}) {
  if (!verifyWebhookSignature(rawBody, signatureHeader)) {
    throw new AppError("Giao dịch không hợp lệ!", 401);
  }

  const result = await topupRepo.completeTopupOrderInTx({
    orderId,
    provider,
    providerTxnId,
    status,
  });

  if (result.outcome === "not_found") {
    throw new AppError("Không tìm thấy giao dịch!", 404);
  }

  if (result.outcome === "already_processed") {
    return {
      alreadyProcessed: true,
      orderId: result.order.id,
      status: result.order.status,
    };
  }

  if (result.outcome === "marked_failed") {
    return {
      orderId: result.orderId,
      status: "failed",
    };
  }
  return {
    orderId: result.orderId,
    status: "paid",
    credited: result.credited,
    transactionIds: result.transactionIds,
    balance: result.balance,
  };
}
