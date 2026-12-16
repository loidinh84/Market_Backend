import crypto from "node:crypto";
import { z } from "zod";
import * as systemService from "../services/systemService.js";
import * as pushNotificationService from "../services/pushNotificationService.js";
import { AppError } from "../utils/appError.js";

const broadcastNotificationSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, "Tiêu đề thông báo quá ngắn!")
    .max(100, "Tiêu đề thông báo tối đa 100 ký tự!"),
  body: z
    .string()
    .trim()
    .min(2, "Nội dung thông báo quá ngắn!")
    .max(300, "Nội dung thông báo tối đa 300 ký tự!"),
  category: z
    .enum(["event", "giftcode", "season", "maintenance"])
    .default("event"),
  topic: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9-_.~%]+$/, "Tên topic không hợp lệ!")
    .max(64)
    .optional()
    .default("all_players"),
  data: z.record(z.string(), z.string().max(128)).optional().default({}),
});

function hasValidAdminKey(req) {
  const expected = process.env.ADMIN_API_KEY?.trim();
  if (!expected) {
    throw new AppError(
      "Tính năng gửi thông báo hệ thống chưa được kích hoạt (thiếu ADMIN_API_KEY)!",
      503,
    );
  }

  const provided =
    typeof req.headers["x-admin-api-key"] === "string"
      ? req.headers["x-admin-api-key"].trim()
      : "";
  if (!provided) return false;

  const expectedBuf = Buffer.from(expected, "utf-8");
  const providedBuf = Buffer.from(provided, "utf-8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export async function bootstrap(req, res) {
  const data = await systemService.getBootstrap();
  res.status(200).json({ success: true, data });
}

export async function broadcastNotification(req, res) {
  if (!hasValidAdminKey(req)) {
    throw new AppError("Không có quyền gửi thông báo toàn hệ thống!", 403);
  }

  const payload = broadcastNotificationSchema.parse(req.body);
  const result = await pushNotificationService.broadcastToAllPlayers(payload);

  if (!result.ok) {
    if (result.skipped) {
      throw new AppError(
        "Máy chủ chưa cấu hình khóa Firebase (FIREBASE_SERVICE_ACCOUNT_JSON)!",
        503,
      );
    }
    throw new AppError(
      `Gửi thông báo FCM thất bại: ${result.message || result.errorCode || "Lỗi không xác định"}`,
      502,
    );
  }

  res.status(200).json({ success: true, data: result });
}
