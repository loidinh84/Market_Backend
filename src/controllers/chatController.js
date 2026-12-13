import { z } from "zod";
import * as chatService from "../services/chatService.js";

const friendParamSchema = z.object({
  friendPlayerId: z.uuid("Mã người chơi không hợp lệ!"),
});

const conversationParamSchema = z.object({
  conversationId: z.uuid("Mã cuộc trò chuyện không hợp lệ!"),
});

const messagesQuerySchema = z.object({
  beforeId: z
    .string()
    .regex(/^\d+$/, "Mã phân trang tin nhắn không hợp lệ!")
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
});

const sendMessageBodySchema = z
  .object({
    text: z.string().max(500, "Tin nhắn quá dài!").optional().nullable(),
    stickerId: z.string().trim().min(1).max(64).optional().nullable(),
  })
  .refine(
    (data) =>
      (typeof data.text === "string" && data.text.trim().length > 0) ||
      (typeof data.stickerId === "string" && data.stickerId.trim().length > 0),
    { message: "Vui lòng nhập nội dung tin nhắn hoặc chọn nhãn dán!" },
  );

const markReadBodySchema = z.object({
  lastReadMessageId: z
    .string()
    .regex(/^\d+$/, "Mã tin nhắn không hợp lệ!")
    .optional()
    .nullable(),
});

const preferencesBodySchema = z
  .object({
    isPinned: z.boolean().optional(),
    isHidden: z.boolean().optional(),
  })
  .refine(
    (data) => data.isPinned !== undefined || data.isHidden !== undefined,
    { message: "Cần truyền isPinned hoặc isHidden!" },
  );

const reportAbuseBodySchema = z.object({
  targetPlayerId: z.uuid("Mã người chơi bị báo cáo không hợp lệ!"),
  messageId: z
    .string()
    .regex(/^\d+$/, "Mã tin nhắn không hợp lệ!")
    .optional()
    .nullable(),
  channel: z.enum(["world", "team", "direct"]).default("world"),
  reason: z.enum([
    "profanity",
    "spam",
    "scam_gambling",
    "harassment",
    "other",
  ]),
  details: z.string().trim().max(300, "Mô tả tối đa 300 ký tự!").optional().nullable(),
  alsoBlock: z.boolean().optional().default(false),
});

export async function listConversations(req, res) {
  const data = await chatService.listDirectConversations(req.user.id);
  res.status(200).json({ success: true, data });
}

export async function openDirectConversation(req, res) {
  const { friendPlayerId } = friendParamSchema.parse(req.params);
  const { limit } = messagesQuerySchema.parse(req.query);
  const data = await chatService.openDirectConversation({
    playerId: req.user.id,
    friendPlayerId,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function getMessages(req, res) {
  const { conversationId } = conversationParamSchema.parse(req.params);
  const { beforeId, limit } = messagesQuerySchema.parse(req.query);
  const data = await chatService.getConversationMessages({
    playerId: req.user.id,
    conversationId,
    beforeId,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function sendDirectMessage(req, res) {
  const { friendPlayerId } = friendParamSchema.parse(req.params);
  const { text, stickerId } = sendMessageBodySchema.parse(req.body);
  const data = await chatService.sendDirectMessage({
    playerId: req.user.id,
    targetPlayerId: friendPlayerId,
    text,
    stickerId,
  });
  res.status(201).json({ success: true, data });
}

export async function sendConversationMessage(req, res) {
  const { conversationId } = conversationParamSchema.parse(req.params);
  const { text, stickerId } = sendMessageBodySchema.parse(req.body);
  const data = await chatService.sendDirectMessage({
    playerId: req.user.id,
    conversationId,
    text,
    stickerId,
  });
  res.status(201).json({ success: true, data });
}

export async function markRead(req, res) {
  const { conversationId } = conversationParamSchema.parse(req.params);
  const { lastReadMessageId } = markReadBodySchema.parse(req.body ?? {});
  const data = await chatService.markConversationRead({
    playerId: req.user.id,
    conversationId,
    lastReadMessageId,
  });
  res.status(200).json({ success: true, data });
}

export async function updatePreferences(req, res) {
  const { conversationId } = conversationParamSchema.parse(req.params);
  const { isPinned, isHidden } = preferencesBodySchema.parse(req.body);
  const data = await chatService.updateConversationPreferences({
    playerId: req.user.id,
    conversationId,
    isPinned,
    isHidden,
  });
  res.status(200).json({ success: true, data });
}

export async function getWorldMessages(req, res) {
  const { beforeId, limit } = messagesQuerySchema.parse(req.query);
  const data = await chatService.getWorldMessages({
    playerId: req.user.id,
    beforeId,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function sendWorldMessage(req, res) {
  const { text, stickerId } = sendMessageBodySchema.parse(req.body);
  const data = await chatService.sendWorldMessage({
    playerId: req.user.id,
    text,
    stickerId,
  });
  res.status(201).json({ success: true, data });
}

export async function getTeamMessages(req, res) {
  const { beforeId, limit } = messagesQuerySchema.parse(req.query);
  const data = await chatService.getTeamMessages({
    playerId: req.user.id,
    beforeId,
    limit,
  });
  res.status(200).json({ success: true, data });
}

export async function sendTeamMessage(req, res) {
  const { text, stickerId } = sendMessageBodySchema.parse(req.body);
  const data = await chatService.sendTeamMessage({
    playerId: req.user.id,
    text,
    stickerId,
  });
  res.status(201).json({ success: true, data });
}

export async function reportAbuse(req, res) {
  const body = reportAbuseBodySchema.parse(req.body ?? {});
  const data = await chatService.reportChatAbuse({
    reporterId: req.user.id,
    ...body,
  });
  res.status(201).json({ success: true, message: data.message, data });
}
