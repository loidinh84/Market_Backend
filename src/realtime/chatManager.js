import { registerMessageHandler, sendToSocket } from "./wsServer.js";
import * as chatService from "../services/chatService.js";

async function handleWsChatMessage(ws, type, payload) {
  if (type === "chat_send") {
    const clientMsgId =
      typeof payload.clientMsgId === "string" ? payload.clientMsgId : null;
    try {
      const result = await chatService.sendDirectMessage({
        playerId: ws.player.id,
        targetPlayerId:
          typeof payload.targetPlayerId === "string"
            ? payload.targetPlayerId
            : null,
        conversationId:
          typeof payload.conversationId === "string"
            ? payload.conversationId
            : null,
        text: typeof payload.text === "string" ? payload.text : null,
        stickerId:
          typeof payload.stickerId === "string" ? payload.stickerId : null,
      });

      sendToSocket(ws, "chat_sent", {
        clientMsgId,
        ...result,
      });
    } catch (err) {
      sendToSocket(ws, "chat_error", {
        clientMsgId,
        message: err.message || "Không thể gửi tin nhắn!",
        statusCode: err.statusCode || 400,
      });
    }
    return true;
  }

  if (type === "world_chat_send") {
    const clientMsgId =
      typeof payload.clientMsgId === "string" ? payload.clientMsgId : null;
    try {
      const result = await chatService.sendWorldMessage({
        playerId: ws.player.id,
        text: typeof payload.text === "string" ? payload.text : null,
        stickerId:
          typeof payload.stickerId === "string" ? payload.stickerId : null,
      });
      sendToSocket(ws, "chat_sent", { clientMsgId, ...result });
    } catch (err) {
      sendToSocket(ws, "chat_error", {
        clientMsgId,
        channel: "world",
        message: err.message || "Không thể gửi tin nhắn Thế Giới!",
        statusCode: err.statusCode || 400,
      });
    }
    return true;
  }

  if (type === "team_chat_send") {
    const clientMsgId =
      typeof payload.clientMsgId === "string" ? payload.clientMsgId : null;
    try {
      const result = await chatService.sendTeamMessage({
        playerId: ws.player.id,
        text: typeof payload.text === "string" ? payload.text : null,
        stickerId:
          typeof payload.stickerId === "string" ? payload.stickerId : null,
      });
      sendToSocket(ws, "chat_sent", { clientMsgId, ...result });
    } catch (err) {
      sendToSocket(ws, "chat_error", {
        clientMsgId,
        channel: "team",
        message: err.message || "Không thể gửi tin nhắn Tổ Đội!",
        statusCode: err.statusCode || 400,
      });
    }
    return true;
  }

  if (type === "chat_read") {
    if (typeof payload.conversationId === "string" && payload.conversationId) {
      try {
        await chatService.markConversationRead({
          playerId: ws.player.id,
          conversationId: payload.conversationId,
          lastReadMessageId:
            typeof payload.lastReadMessageId === "string"
              ? payload.lastReadMessageId
              : null,
        });
      } catch (err) {
        sendToSocket(ws, "chat_error", {
          message: err.message || "Không thể đánh dấu đã đọc!",
          statusCode: err.statusCode || 400,
        });
      }
    }
    return true;
  }

  return false;
}

export function initChatRealtime() {
  registerMessageHandler(handleWsChatMessage);
}
