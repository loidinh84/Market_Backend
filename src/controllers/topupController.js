import { z } from "zod";
import * as topupService from "../services/topupService.js";

const createOrderSchema = z.object({
  packId: z.string().trim().min(1, "Vui lòng chọn gói nạp!"),
  provider: z.enum(["mock", "momo", "vnpay", "zalopay"]).default("mock"),
});

const webhookSchema = z.object({
  orderId: z.uuid("Mã giao dịch không hợp lệ!"),
  provider: z.enum(["mock", "momo", "vnpay", "zalopay"]),
  providerTxnId: z.string().trim().min(1, "Cổng thanh toán không hợp lệ!"),
  status: z.enum(["paid", "failed"]),
});

export async function getPacks(req, res) {
  const data = await topupService.listTopupPacks();
  res.status(200).json({ success: true, data });
}

export async function createOrder(req, res) {
  const { packId, provider } = createOrderSchema.parse(req.body);

  const data = await topupService.createTopupOrder({
    playerId: req.user.id,
    packId,
    provider,
  });

  res.status(201).json({ success: true, data });
}

export async function webhook(req, res) {
  const payload = webhookSchema.parse(req.body);
  const signatureHeader = req.headers["x-topup-signature"];
  const data = await topupService.handleTopupWebhook({
    rawBody: req.rawBody,
    signatureHeader,
    ...payload,
  });

  res.status(200).json({ success: true, data });
}
