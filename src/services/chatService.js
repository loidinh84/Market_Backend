import crypto from "crypto";
import { AppError } from "../utils/appError.js";
import {
  moderateChatMessage,
  sanitizeHistoricalChatText,
  warmModerationConfigCache,
} from "../utils/chatModeration.js";
import * as chatRepo from "../repositories/chatRepository.js";
import * as friendRepo from "../repositories/friendRepository.js";
import {
  broadcastToAll,
  getOnlineCount,
  isPlayerOnline,
  sendToPlayer,
} from "../realtime/wsServer.js";
import {
  getPlayerBattleTeamContext,
  isPlayerInBattle,
} from "../realtime/battleRoomManager.js";
import { getPlayerCustomRoomContext } from "../realtime/matchmakingManager.js";

function formatPeer(peer) {
  if (!peer) return null;
  const online = isPlayerOnline(peer.id);
  return {
    playerId: peer.id,
    playerCode: peer.player_code,
    displayName: peer.display_name,
    avatarStyleIndex: peer.avatar_style_index,
    level: peer.level,
    rankTier: peer.rank_tier,
    rankPoints: peer.rank_points,
    isOnline: online,
    isInMatch: online ? isPlayerInBattle(peer.id) : false,
  };
}

export function formatMessage(row, viewerId = null, remoteConfig = null) {
  const sanitized = sanitizeHistoricalChatText(row.text ?? null, remoteConfig);
  return {
    id: row.id.toString(),
    conversationId: row.conversation_id,
    senderId: row.sender_id,
    senderName: row.players?.display_name ?? "Người chơi",
    senderCode: row.players?.player_code ?? "",
    senderAvatarStyleIndex: row.players?.avatar_style_index ?? 0,
    text: sanitized.text,
    stickerId: row.sticker_id ?? null,
    isSelf: viewerId ? row.sender_id === viewerId : false,
    moderatedHidden: sanitized.hidden,
    createdAt: row.created_at,
  };
}

async function assertAcceptedFriendship(playerId, friendPlayerId) {
  if (!friendPlayerId || friendPlayerId === playerId) {
    throw new AppError("Không thể tự nhắn tin với chính mình!", 400);
  }

  const pair = await friendRepo.findFriendshipPair(playerId, friendPlayerId);
  if (!pair) {
    throw new AppError("Chỉ có thể nhắn tin với người đã kết bạn!", 403);
  }
  if (pair.status === "blocked") {
    throw new AppError(
      "Không thể nhắn tin do một trong hai người đã chặn nhau!",
      403,
    );
  }
  if (pair.status !== "accepted") {
    throw new AppError("Hai bạn cần là bạn bè để bắt đầu trò chuyện!", 403);
  }
  return pair;
}

export async function listDirectConversations(playerId) {
  const [friendships, memberRows, unreadMap, remoteConfig] = await Promise.all([
    friendRepo.findAllPlayerFriendships(playerId),
    chatRepo.findDirectConversationsForPlayer(playerId),
    chatRepo.getUnreadCountsByConversation(playerId),
    warmModerationConfigCache(),
  ]);

  const acceptedFriendIds = new Set();
  const friendPeerMap = new Map();
  for (const f of friendships) {
    if (f.status !== "accepted") continue;
    const peer =
      f.player_low === playerId
        ? f.players_friendships_player_highToplayers
        : f.players_friendships_player_lowToplayers;
    if (!peer) continue;
    acceptedFriendIds.add(peer.id);
    friendPeerMap.set(peer.id, peer);
  }

  const items = [];
  const seenPeerIds = new Set();

  for (const m of memberRows) {
    const conv = m.chat_conversations;
    if (!conv || conv.kind !== "direct") continue;
    const peer =
      conv.dm_low === playerId
        ? conv.players_chat_conversations_dm_highToplayers
        : conv.players_chat_conversations_dm_lowToplayers;
    if (!peer || !acceptedFriendIds.has(peer.id)) continue;

    seenPeerIds.add(peer.id);
    const lastMsgRow = conv.chat_messages?.[0] ?? null;

    items.push({
      conversationId: conv.id,
      friend: formatPeer(peer),
      isPinned: Boolean(m.is_pinned),
      pinnedOrder: m.pinned_order ?? 0,
      isHidden: Boolean(m.is_hidden),
      lastReadMessageId: m.last_read_message_id
        ? m.last_read_message_id.toString()
        : null,
      unreadCount: unreadMap.get(conv.id) ?? 0,
      lastMessage: lastMsgRow
        ? formatMessage(lastMsgRow, playerId, remoteConfig)
        : null,
      updatedAt: lastMsgRow?.created_at ?? conv.created_at,
    });
  }

  // Bổ sung các bạn bè đã kết bạn nhưng chưa từng mở hội thoại để client hiển thị đủ danh sách
  for (const [peerId, peer] of friendPeerMap.entries()) {
    if (seenPeerIds.has(peerId)) continue;
    items.push({
      conversationId: null,
      friend: formatPeer(peer),
      isPinned: false,
      pinnedOrder: 0,
      isHidden: false,
      lastReadMessageId: null,
      unreadCount: 0,
      lastMessage: null,
      updatedAt: null,
    });
  }

  items.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    if (a.isPinned && b.isPinned && a.pinnedOrder !== b.pinnedOrder) {
      return b.pinnedOrder - a.pinnedOrder;
    }
    const ta = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const tb = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    if (ta !== tb) return tb - ta;
    return (a.friend?.displayName || "").localeCompare(
      b.friend?.displayName || "",
      "vi",
    );
  });

  return items;
}

export async function openDirectConversation({
  playerId,
  friendPlayerId,
  limit = 40,
}) {
  await assertAcceptedFriendship(playerId, friendPlayerId);

  const [peer, conversation, remoteConfig] = await Promise.all([
    friendRepo.findPlayerById(friendPlayerId),
    chatRepo.findOrCreateDirectConversation(playerId, friendPlayerId),
    warmModerationConfigCache(),
  ]);

  if (!peer) {
    throw new AppError("Không tìm thấy người chơi này!", 404);
  }

  await chatRepo.updateMemberPreferences({
    conversationId: conversation.id,
    playerId,
    isHidden: false,
  });

  const page = await chatRepo.listMessages({
    conversationId: conversation.id,
    limit,
  });

  if (page.rows.length > 0) {
    const latestId = page.rows[page.rows.length - 1].id.toString();
    await chatRepo.markConversationRead({
      conversationId: conversation.id,
      playerId,
      lastReadMessageId: latestId,
    });
  }

  return {
    conversationId: conversation.id,
    friend: formatPeer(peer),
    messages: page.rows.map((r) => formatMessage(r, playerId, remoteConfig)),
    hasMore: page.hasMore,
    nextBeforeId: page.nextBeforeId,
  };
}

export async function getConversationMessages({
  playerId,
  conversationId,
  beforeId = null,
  limit = 40,
}) {
  const conv = await chatRepo.findDirectConversationWithMembers(
    conversationId,
    playerId,
  );
  if (!conv) {
    throw new AppError("Không tìm thấy cuộc trò chuyện!", 404);
  }

  const peerId = conv.dm_low === playerId ? conv.dm_high : conv.dm_low;
  const pair = await friendRepo.findFriendshipPair(playerId, peerId);
  if (pair?.status === "blocked") {
    throw new AppError("Không thể xem cuộc trò chuyện với người đã chặn!", 403);
  }

  const [page, remoteConfig] = await Promise.all([
    chatRepo.listMessages({
      conversationId,
      beforeId,
      limit,
    }),
    warmModerationConfigCache(),
  ]);

  return {
    conversationId,
    friendId: peerId,
    messages: page.rows.map((r) => formatMessage(r, playerId, remoteConfig)),
    hasMore: page.hasMore,
    nextBeforeId: page.nextBeforeId,
  };
}

export async function sendDirectMessage({
  playerId,
  targetPlayerId = null,
  conversationId = null,
  text = null,
  stickerId = null,
}) {
  const rawText = typeof text === "string" ? text.trim() : "";
  const cleanStickerId =
    typeof stickerId === "string" && stickerId.trim() ? stickerId.trim() : null;

  if (!rawText && !cleanStickerId) {
    throw new AppError(
      "Vui lòng nhập nội dung tin nhắn hoặc chọn nhãn dán!",
      400,
    );
  }

  let convId = conversationId;
  let peerId = targetPlayerId;

  if (convId) {
    const conv = await chatRepo.findDirectConversationWithMembers(
      convId,
      playerId,
    );
    if (!conv) {
      throw new AppError("Không tìm thấy cuộc trò chuyện!", 404);
    }
    peerId = conv.dm_low === playerId ? conv.dm_high : conv.dm_low;
    await assertAcceptedFriendship(playerId, peerId);
  } else {
    await assertAcceptedFriendship(playerId, peerId);
    const conv = await chatRepo.findOrCreateDirectConversation(
      playerId,
      peerId,
    );
    convId = conv.id;
  }

  if (cleanStickerId) {
    const sticker = await chatRepo.findStickerById(cleanStickerId);
    if (!sticker) {
      throw new AppError("Nhãn dán không tồn tại!", 400);
    }
  }

  // Kiểm duyệt ngôn ngữ + chống spam + auto-mute
  const moderation = await moderateChatMessage({
    playerId,
    text: rawText || null,
    isSticker: Boolean(cleanStickerId) && !rawText,
  });

  if (!moderation.ok) {
    throw new AppError(
      moderation.warningMessage || "Tin nhắn vi phạm quy tắc cộng đồng!",
      moderation.statusCode || 400,
    );
  }

  const created = await chatRepo.createMessageAndRefreshMembers({
    conversationId: convId,
    senderId: playerId,
    text: moderation.text,
    stickerId: cleanStickerId,
  });

  const messageForSender = formatMessage(created, playerId);
  const messageForPeer = formatMessage(created, peerId);

  // Đẩy tin nhắn thời gian thực qua WebSocket tới người bạn (nếu đang online)
  sendToPlayer(peerId, "chat_message", {
    conversationId: convId,
    friendId: playerId,
    message: messageForPeer,
  });

  return {
    conversationId: convId,
    friendId: peerId,
    message: messageForSender,
    moderated: Boolean(moderation.moderated),
    moderationNotice: moderation.warningMessage ?? null,
  };
}

export async function markConversationRead({
  playerId,
  conversationId,
  lastReadMessageId = null,
}) {
  const conv = await chatRepo.findDirectConversationWithMembers(
    conversationId,
    playerId,
  );
  if (!conv) {
    throw new AppError("Không tìm thấy cuộc trò chuyện!", 404);
  }

  const updatedId = await chatRepo.markConversationRead({
    conversationId,
    playerId,
    lastReadMessageId,
  });

  const peerId = conv.dm_low === playerId ? conv.dm_high : conv.dm_low;
  if (updatedId) {
    sendToPlayer(peerId, "chat_read", {
      conversationId,
      readerId: playerId,
      lastReadMessageId: updatedId.toString(),
    });
  }

  return {
    conversationId,
    lastReadMessageId: updatedId ? updatedId.toString() : null,
  };
}

export async function updateConversationPreferences({
  playerId,
  conversationId,
  isPinned = undefined,
  isHidden = undefined,
}) {
  const conv = await chatRepo.findDirectConversationWithMembers(
    conversationId,
    playerId,
  );
  if (!conv) {
    throw new AppError("Không tìm thấy cuộc trò chuyện!", 404);
  }

  const updated = await chatRepo.updateMemberPreferences({
    conversationId,
    playerId,
    isPinned,
    isHidden,
  });

  return {
    conversationId,
    isPinned: Boolean(updated.is_pinned),
    pinnedOrder: updated.pinned_order ?? 0,
    isHidden: Boolean(updated.is_hidden),
  };
}

// ============================================================================
// KÊNH THẾ GIỚI (WORLD CHAT) — Công khai toàn máy chủ, lọc ngôn ngữ + ẩn người bị chặn
// ============================================================================

export async function getWorldMessages({
  playerId,
  beforeId = null,
  limit = 40,
}) {
  const [worldConv, blockedIds, remoteConfig] = await Promise.all([
    chatRepo.findOrCreateWorldConversation(),
    chatRepo.findBlockedPeerIds(playerId),
    warmModerationConfigCache(),
  ]);

  const page = await chatRepo.listMessages({
    conversationId: worldConv.id,
    beforeId,
    limit,
    excludeSenderIds: blockedIds,
  });

  return {
    conversationId: worldConv.id,
    channel: "world",
    onlineCount: getOnlineCount(),
    messages: page.rows.map((r) => formatMessage(r, playerId, remoteConfig)),
    hasMore: page.hasMore,
    nextBeforeId: page.nextBeforeId,
  };
}

export async function sendWorldMessage({
  playerId,
  text = null,
  stickerId = null,
}) {
  const rawText = typeof text === "string" ? text.trim() : "";
  const cleanStickerId =
    typeof stickerId === "string" && stickerId.trim() ? stickerId.trim() : null;

  if (!rawText && !cleanStickerId) {
    throw new AppError(
      "Vui lòng nhập nội dung tin nhắn hoặc chọn nhãn dán!",
      400,
    );
  }

  if (cleanStickerId) {
    const sticker = await chatRepo.findStickerById(cleanStickerId);
    if (!sticker) {
      throw new AppError("Nhãn dán không tồn tại!", 400);
    }
  }

  const moderation = await moderateChatMessage({
    playerId,
    text: rawText || null,
    isSticker: Boolean(cleanStickerId) && !rawText,
    channel: "world",
  });

  if (!moderation.ok) {
    throw new AppError(
      moderation.warningMessage || "Tin nhắn vi phạm quy tắc cộng đồng!",
      moderation.statusCode || 400,
    );
  }

  const [worldConv, blockedIds] = await Promise.all([
    chatRepo.findOrCreateWorldConversation(),
    chatRepo.findBlockedPeerIds(playerId),
  ]);

  const created = await chatRepo.createChannelMessage({
    conversationId: worldConv.id,
    senderId: playerId,
    text: moderation.text,
    stickerId: cleanStickerId,
  });

  const messageForSender = formatMessage(created, playerId);
  const messageForOthers = formatMessage(created, null);

  broadcastToAll(
    "world_chat_message",
    {
      conversationId: worldConv.id,
      channel: "world",
      message: messageForOthers,
    },
    {
      excludePlayerId: playerId,
      excludePlayerIds: blockedIds,
    },
  );

  return {
    conversationId: worldConv.id,
    channel: "world",
    message: messageForSender,
    moderated: Boolean(moderation.moderated),
    moderationNotice: moderation.warningMessage ?? null,
  };
}

// ============================================================================
// KÊNH TỔ ĐỘI (TEAM / PARTY CHAT) — Phòng Custom hoặc đồng đội trong trận PvP
// ============================================================================

function resolveActiveTeamContext(playerId) {
  return (
    getPlayerBattleTeamContext(playerId) ?? getPlayerCustomRoomContext(playerId)
  );
}

export async function getTeamMessages({
  playerId,
  beforeId = null,
  limit = 40,
}) {
  const ctx = resolveActiveTeamContext(playerId);
  if (!ctx) {
    return {
      active: false,
      scope: null,
      roomCode: null,
      teamMode: null,
      team: 0,
      conversationId: null,
      channel: "team",
      messages: [],
      hasMore: false,
      nextBeforeId: null,
    };
  }

  if (!ctx.teamConversationId) {
    return {
      active: true,
      scope: ctx.scope,
      roomCode: ctx.roomCode,
      teamMode: ctx.teamMode,
      team: ctx.team,
      conversationId: null,
      channel: "team",
      messages: [],
      hasMore: false,
      nextBeforeId: null,
    };
  }

  const [blockedIds, remoteConfig] = await Promise.all([
    chatRepo.findBlockedPeerIds(playerId),
    warmModerationConfigCache(),
  ]);
  const page = await chatRepo.listMessages({
    conversationId: ctx.teamConversationId,
    beforeId,
    limit,
    excludeSenderIds: blockedIds,
  });

  return {
    active: true,
    scope: ctx.scope,
    roomCode: ctx.roomCode,
    teamMode: ctx.teamMode,
    team: ctx.team,
    conversationId: ctx.teamConversationId,
    channel: "team",
    messages: page.rows.map((r) => formatMessage(r, playerId, remoteConfig)),
    hasMore: page.hasMore,
    nextBeforeId: page.nextBeforeId,
  };
}

export async function sendTeamMessage({
  playerId,
  text = null,
  stickerId = null,
}) {
  const ctx = resolveActiveTeamContext(playerId);
  if (!ctx) {
    throw new AppError(
      "Bạn cần tạo/vào Phòng Custom hoặc đang trong Tổ Đội để chat ở kênh này!",
      403,
    );
  }

  const rawText = typeof text === "string" ? text.trim() : "";
  const cleanStickerId =
    typeof stickerId === "string" && stickerId.trim() ? stickerId.trim() : null;

  if (!rawText && !cleanStickerId) {
    throw new AppError(
      "Vui lòng nhập nội dung tin nhắn hoặc chọn nhãn dán!",
      400,
    );
  }

  if (cleanStickerId) {
    const sticker = await chatRepo.findStickerById(cleanStickerId);
    if (!sticker) {
      throw new AppError("Nhãn dán không tồn tại!", 400);
    }
  }

  const moderation = await moderateChatMessage({
    playerId,
    text: rawText || null,
    isSticker: Boolean(cleanStickerId) && !rawText,
    channel: "team",
  });

  if (!moderation.ok) {
    throw new AppError(
      moderation.warningMessage || "Tin nhắn vi phạm quy tắc cộng đồng!",
      moderation.statusCode || 400,
    );
  }

  let convId = ctx.teamConversationId;
  if (!convId) {
    const conv = await chatRepo.createTeamConversation({
      matchId: ctx.matchId,
    });
    convId = conv.id;
    ctx.setTeamConversationId(convId);
  }

  const [created, blockedIds] = await Promise.all([
    chatRepo.createChannelMessage({
      conversationId: convId,
      senderId: playerId,
      text: moderation.text,
      stickerId: cleanStickerId,
    }),
    chatRepo.findBlockedPeerIds(playerId),
  ]);

  const messageForSender = formatMessage(created, playerId);
  const messageForOthers = formatMessage(created, null);

  for (const memberId of ctx.memberIds) {
    if (memberId === playerId || blockedIds.has(memberId)) continue;
    sendToPlayer(memberId, "team_chat_message", {
      conversationId: convId,
      channel: "team",
      scope: ctx.scope,
      roomCode: ctx.roomCode,
      message: messageForOthers,
    });
  }

  return {
    conversationId: convId,
    channel: "team",
    scope: ctx.scope,
    roomCode: ctx.roomCode,
    message: messageForSender,
    moderated: Boolean(moderation.moderated),
    moderationNotice: moderation.warningMessage ?? null,
  };
}

const REPORT_SAME_TARGET_COOLDOWN_MS = 5 * 60 * 1000;
const REPORT_HOURLY_WINDOW_MS = 60 * 60 * 1000;
const MAX_REPORTS_PER_HOUR = 10;
const reporterActivityMap = new Map();

const reportStateSweepTimer = setInterval(
  () => {
    const now = Date.now();
    for (const [reporterId, entry] of reporterActivityMap.entries()) {
      const recent = entry.timestamps.filter(
        (ts) => now - ts <= REPORT_HOURLY_WINDOW_MS,
      );
      if (recent.length === 0) {
        reporterActivityMap.delete(reporterId);
      } else {
        entry.timestamps = recent;
        for (const [targetId, ts] of entry.byTarget.entries()) {
          if (now - ts > REPORT_SAME_TARGET_COOLDOWN_MS) {
            entry.byTarget.delete(targetId);
          }
        }
      }
    }
  },
  10 * 60 * 1000,
);
reportStateSweepTimer.unref?.();

export async function reportChatAbuse({
  reporterId,
  targetPlayerId,
  messageId = null,
  channel = "world",
  reason = "profanity",
  details = null,
  alsoBlock = false,
}) {
  if (!targetPlayerId || targetPlayerId === reporterId) {
    throw new AppError("Không thể tự báo cáo chính mình!", 400);
  }

  const target = await friendRepo.findPlayerById(targetPlayerId);
  if (!target) {
    throw new AppError("Không tìm thấy người chơi bị báo cáo!", 404);
  }

  const now = Date.now();
  let state = reporterActivityMap.get(reporterId);
  if (!state) {
    state = { timestamps: [], byTarget: new Map() };
    reporterActivityMap.set(reporterId, state);
  }
  state.timestamps = state.timestamps.filter(
    (ts) => now - ts <= REPORT_HOURLY_WINDOW_MS,
  );
  const lastTargetAt = state.byTarget.get(targetPlayerId) ?? 0;
  if (now - lastTargetAt < REPORT_SAME_TARGET_COOLDOWN_MS) {
    throw new AppError(
      "Bạn vừa báo cáo người chơi này rồi. Hệ thống đang xử lý!",
      429,
    );
  }
  if (state.timestamps.length >= MAX_REPORTS_PER_HOUR) {
    throw new AppError(
      "Bạn đã gửi quá nhiều báo cáo trong 1 giờ. Vui lòng thử lại sau!",
      429,
    );
  }

  let messageExcerpt = null;
  let verifiedMessageId = null;
  if (messageId) {
    const msg = await chatRepo.findChatMessageById(messageId);
    if (msg && msg.sender_id === targetPlayerId) {
      verifiedMessageId = msg.id.toString();
      messageExcerpt = msg.text
        ? String(msg.text).slice(0, 300)
        : msg.sticker_id
          ? `[sticker:${msg.sticker_id}]`
          : null;
    }
  }

  const reportEntry = {
    id: crypto.randomUUID(),
    reporterId,
    targetPlayerId,
    targetDisplayName: target.display_name,
    targetPlayerCode: target.player_code,
    channel,
    messageId: verifiedMessageId ?? messageId ?? null,
    messageExcerpt,
    reason,
    details: details ? String(details).trim().slice(0, 300) : null,
    alsoBlock: Boolean(alsoBlock),
    createdAt: new Date(now).toISOString(),
  };

  await chatRepo.appendChatAbuseReport(reportEntry);
  state.timestamps.push(now);
  state.byTarget.set(targetPlayerId, now);

  let blocked = false;
  if (alsoBlock) {
    await friendRepo.upsertBlockedFriendship({
      blockerId: reporterId,
      targetId: targetPlayerId,
    });
    blocked = true;
  }

  return {
    reportId: reportEntry.id,
    blocked,
    message: blocked
      ? "Đã gửi báo cáo vi phạm và chặn người chơi này!"
      : "Đã ghi nhận báo cáo vi phạm. Cảm ơn bạn đã góp phần giữ cộng đồng văn minh!",
  };
}
