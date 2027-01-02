import crypto from "node:crypto";
import { z } from "zod";
import * as systemService from "../services/systemService.js";
import * as pushNotificationService from "../services/pushNotificationService.js";
import {
  broadcastToAll,
  getOnlineCount,
  isPlayerOnline,
  kickPlayerSocket,
  sendToPlayer,
} from "../realtime/wsServer.js";
import { invalidateUserStatusCache } from "../middlewares/authMiddleware.js";
import { forceTerminateBattleRoom, getActiveBattleRoomCount } from "../realtime/battleRoomManager.js";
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

export function onlineStats(req, res) {
  if (!hasValidAdminKey(req)) throw new AppError("Không có quyền xem thống kê trực tuyến!", 403);
  res.json({
    success: true,
    data: {
      onlineCount: getOnlineCount(),
      activeBattleRooms: getActiveBattleRoomCount(),
      serverTime: new Date().toISOString(),
    },
  });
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
  const wsSentCount = broadcastToAll("admin_notice", {
    title: payload.title,
    body: payload.body,
    category: payload.category,
    giftcode: payload.data?.giftcode || null,
    sentAt: new Date().toISOString(),
  });

  const pushResult = await pushNotificationService.broadcastToAllPlayers(payload);

  if (!pushResult.ok && !pushResult.skipped) {
    throw new AppError(
      `Gửi thông báo FCM thất bại: ${pushResult.message || pushResult.errorCode || "Lỗi không xác định"}`,
      502,
    );
  }

  res.status(200).json({
    success: true,
    data: {
      wsSentCount,
      push: pushResult,
    },
  });
}

const notifyPlayerSchema = z.object({
  playerId: z.string().uuid("playerId không hợp lệ!"),
  title: z.string().trim().min(1).max(100).default("Thông báo từ Ban Quản Trị"),
  body: z.string().trim().min(1).max(300),
  category: z.string().trim().max(40).optional().default("admin_balance"),
  currency: z.string().trim().max(32).optional(),
  delta: z.number().optional(),
  reason: z.string().trim().max(150).optional(),
  balance: z
    .object({
      coins: z.union([z.number(), z.string()]).optional(),
      rau: z.union([z.number(), z.string()]).optional(),
      gacha_tickets: z.number().optional(),
    })
    .optional(),
});

export async function notifyPlayer(req, res) {
  if (!hasValidAdminKey(req)) {
    throw new AppError("Không có quyền gửi thông báo tới người chơi!", 403);
  }

  const payload = notifyPlayerSchema.parse(req.body);
  const online = isPlayerOnline(payload.playerId);
  const wsSent = sendToPlayer(payload.playerId, "admin_notice", {
    title: payload.title,
    body: payload.body,
    category: payload.category,
    currency: payload.currency ?? null,
    delta: payload.delta ?? null,
    reason: payload.reason ?? null,
    balance: payload.balance ?? null,
    sentAt: new Date().toISOString(),
  });

  let push = { sent: 0, skipped: true, reason: "not_attempted" };
  try {
    push = await pushNotificationService.notifyPlayerDirect({
      playerId: payload.playerId,
      title: payload.title,
      body: payload.body,
      category: payload.category,
      skipIfOnline: wsSent,
      data: {
        currency: payload.currency ?? "",
        delta: payload.delta !== undefined ? String(payload.delta) : "",
      },
    });
  } catch (err) {
    push = { sent: 0, error: err.message };
  }

  res.status(200).json({
    success: true,
    data: { online, wsSent, push },
  });
}

export async function forceCloseMatch(req, res) {
  if (!hasValidAdminKey(req)) {
    throw new AppError("Không có quyền ngắt trận đấu!", 403);
  }
  const matchId = String(req.params.matchId || "").trim();
  if (!matchId) {
    throw new AppError("Thiếu matchId!", 400);
  }
  const reason =
    String(req.body?.reason || "").trim() ||
    "Trận đấu đã bị Ban Quản Trị ngắt.";
  const result = forceTerminateBattleRoom(matchId, reason);
  res.status(200).json({ success: true, data: result });
}

const kickPlayerSchema = z.object({
  playerId: z.string().uuid("playerId không hợp lệ!"),
  reason: z
    .string()
    .trim()
    .max(150)
    .optional()
    .default("Tài khoản của bạn đã bị khóa hoặc ngắt kết nối bởi Ban Quản Trị."),
});

export async function kickPlayer(req, res) {
  if (!hasValidAdminKey(req)) {
    throw new AppError("Không có quyền ngắt kết nối người chơi!", 403);
  }
  const { playerId, reason } = kickPlayerSchema.parse(req.body);
  invalidateUserStatusCache(playerId);
  const kicked = kickPlayerSocket(playerId, reason, 4003);
  res.status(200).json({
    success: true,
    data: { playerId, kicked },
  });
}
