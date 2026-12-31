import prisma from "../config/db.js";
import { getOrSetCache } from "../utils/memoryCache.js";

const STICKER_CACHE_TTL_MS = 5 * 60 * 1000;

const PEER_PLAYER_SELECT = {
  id: true,
  player_code: true,
  display_name: true,
  avatar_style_index: true,
  level: true,
  rank_tier: true,
  rank_points: true,
};

let cachedWorldConversationId = null;

export async function findOrCreateWorldConversation() {
  if (cachedWorldConversationId) {
    return { id: cachedWorldConversationId, kind: "world" };
  }

  let conv = await prisma.chat_conversations.findFirst({
    where: { kind: "world" },
    orderBy: { created_at: "asc" },
  });

  if (!conv) {
    conv = await prisma.chat_conversations.create({
      data: {
        kind: "world",
        match_id: null,
        dm_low: null,
        dm_high: null,
      },
    });
  }

  cachedWorldConversationId = conv.id;
  return conv;
}

export function createTeamConversation({ matchId = null } = {}) {
  return prisma.chat_conversations.create({
    data: {
      kind: "team",
      match_id: matchId ?? null,
      dm_low: null,
      dm_high: null,
    },
  });
}

export async function findBlockedPeerIds(playerId) {
  const rows = await prisma.friendships.findMany({
    where: {
      status: "blocked",
      OR: [{ player_low: playerId }, { player_high: playerId }],
    },
    select: { player_low: true, player_high: true },
  });

  const blocked = new Set();
  for (const r of rows) {
    blocked.add(r.player_low === playerId ? r.player_high : r.player_low);
  }
  return blocked;
}

export function createChannelMessage({
  conversationId,
  senderId,
  text = null,
  stickerId = null,
}) {
  return prisma.chat_messages.create({
    data: {
      conversation_id: conversationId,
      sender_id: senderId,
      text: text ?? null,
      sticker_id: stickerId ?? null,
    },
    include: {
      players: {
        select: {
          id: true,
          player_code: true,
          display_name: true,
          avatar_style_index: true,
        },
      },
    },
  });
}

export function normalizeDmPair(playerA, playerB) {
  const a = String(playerA).toLowerCase();
  const b = String(playerB).toLowerCase();
  return a < b ? { dmLow: a, dmHigh: b } : { dmLow: b, dmHigh: a };
}

export async function findOrCreateDirectConversation(playerA, playerB) {
  const { dmLow, dmHigh } = normalizeDmPair(playerA, playerB);

  let conversation = await prisma.chat_conversations.findUnique({
    where: {
      dm_low_dm_high: {
        dm_low: dmLow,
        dm_high: dmHigh,
      },
    },
  });

  if (!conversation) {
    try {
      conversation = await prisma.chat_conversations.create({
        data: {
          kind: "direct",
          dm_low: dmLow,
          dm_high: dmHigh,
        },
      });
    } catch (err) {
      if (err?.code === "P2002") {
        conversation = await prisma.chat_conversations.findUnique({
          where: {
            dm_low_dm_high: {
              dm_low: dmLow,
              dm_high: dmHigh,
            },
          },
        });
      } else {
        throw err;
      }
    }
  }

  await prisma.conversation_members.createMany({
    data: [
      { conversation_id: conversation.id, player_id: dmLow },
      { conversation_id: conversation.id, player_id: dmHigh },
    ],
    skipDuplicates: true,
  });

  return conversation;
}

export function findDirectConversationWithMembers(conversationId, playerId) {
  return prisma.chat_conversations.findFirst({
    where: {
      id: conversationId,
      kind: "direct",
      conversation_members: {
        some: { player_id: playerId },
      },
    },
    include: {
      players_chat_conversations_dm_lowToplayers: {
        select: PEER_PLAYER_SELECT,
      },
      players_chat_conversations_dm_highToplayers: {
        select: PEER_PLAYER_SELECT,
      },
      conversation_members: true,
    },
  });
}

export function findDirectConversationsForPlayer(playerId) {
  return prisma.conversation_members.findMany({
    where: {
      player_id: playerId,
      chat_conversations: {
        kind: "direct",
      },
    },
    include: {
      chat_conversations: {
        include: {
          players_chat_conversations_dm_lowToplayers: {
            select: PEER_PLAYER_SELECT,
          },
          players_chat_conversations_dm_highToplayers: {
            select: PEER_PLAYER_SELECT,
          },
          chat_messages: {
            orderBy: { id: "desc" },
            take: 1,
            include: {
              players: {
                select: {
                  id: true,
                  display_name: true,
                  avatar_style_index: true,
                },
              },
            },
          },
        },
      },
    },
  });
}

export async function getUnreadCountsByConversation(playerId) {
  const rows = await prisma.$queryRaw`
    SELECT cm.conversation_id::text AS conversation_id,
           COUNT(m.id)::int AS unread_count
    FROM conversation_members cm
    JOIN chat_conversations c ON c.id = cm.conversation_id
    LEFT JOIN chat_messages m
      ON m.conversation_id = cm.conversation_id
     AND m.sender_id <> cm.player_id
     AND (cm.last_read_message_id IS NULL OR m.id > cm.last_read_message_id)
    WHERE cm.player_id = ${playerId}::uuid
      AND c.kind = 'direct'
    GROUP BY cm.conversation_id
  `;

  const map = new Map();
  for (const row of rows) {
    map.set(row.conversation_id, Number(row.unread_count || 0));
  }
  return map;
}

export async function listMessages({
  conversationId,
  beforeId = null,
  limit = 40,
  excludeSenderIds = null,
}) {
  const takeCount = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const excludeList =
    excludeSenderIds && excludeSenderIds.size > 0
      ? Array.from(excludeSenderIds)
      : null;
  const where = {
    conversation_id: conversationId,
    ...(beforeId ? { id: { lt: BigInt(beforeId) } } : {}),
    ...(excludeList ? { sender_id: { notIn: excludeList } } : {}),
  };

  const rows = await prisma.chat_messages.findMany({
    where,
    orderBy: { id: "desc" },
    take: takeCount + 1,
    include: {
      players: {
        select: {
          id: true,
          player_code: true,
          display_name: true,
          avatar_style_index: true,
        },
      },
    },
  });

  const hasMore = rows.length > takeCount;
  const pageRows = hasMore ? rows.slice(0, takeCount) : rows;
  pageRows.reverse();

  return {
    rows: pageRows,
    hasMore,
    nextBeforeId:
      hasMore && pageRows.length > 0 ? pageRows[0].id.toString() : null,
  };
}

export async function createMessageAndRefreshMembers({
  conversationId,
  senderId,
  text = null,
  stickerId = null,
}) {
  return prisma.$transaction(async (tx) => {
    const created = await tx.chat_messages.create({
      data: {
        conversation_id: conversationId,
        sender_id: senderId,
        text: text ?? null,
        sticker_id: stickerId ?? null,
      },
      include: {
        players: {
          select: {
            id: true,
            player_code: true,
            display_name: true,
            avatar_style_index: true,
          },
        },
      },
    });

    // Hiện lại hộp thoại cho cả 2 phía nếu có người từng ẩn/xóa lịch sử inbox
    await tx.conversation_members.updateMany({
      where: { conversation_id: conversationId },
      data: { is_hidden: false },
    });

    // Đánh dấu người gửi đã đọc tới tin nhắn mới nhất của chính mình
    await tx.conversation_members.update({
      where: {
        conversation_id_player_id: {
          conversation_id: conversationId,
          player_id: senderId,
        },
      },
      data: {
        last_read_message_id: created.id,
        is_hidden: false,
      },
    });

    return created;
  });
}

export async function markConversationRead({
  conversationId,
  playerId,
  lastReadMessageId = null,
}) {
  let targetMessageId = null;

  if (lastReadMessageId) {
    const found = await prisma.chat_messages.findFirst({
      where: {
        id: BigInt(lastReadMessageId),
        conversation_id: conversationId,
      },
      select: { id: true },
    });
    if (found) targetMessageId = found.id;
  }

  if (!targetMessageId) {
    const latest = await prisma.chat_messages.findFirst({
      where: { conversation_id: conversationId },
      orderBy: { id: "desc" },
      select: { id: true },
    });
    if (!latest) return null;
    targetMessageId = latest.id;
  }

  const member = await prisma.conversation_members.findUnique({
    where: {
      conversation_id_player_id: {
        conversation_id: conversationId,
        player_id: playerId,
      },
    },
    select: { last_read_message_id: true },
  });

  if (
    member?.last_read_message_id &&
    member.last_read_message_id >= targetMessageId
  ) {
    return member.last_read_message_id;
  }

  const updated = await prisma.conversation_members.update({
    where: {
      conversation_id_player_id: {
        conversation_id: conversationId,
        player_id: playerId,
      },
    },
    data: {
      last_read_message_id: targetMessageId,
    },
    select: { last_read_message_id: true },
  });

  return updated.last_read_message_id;
}

export async function updateMemberPreferences({
  conversationId,
  playerId,
  isPinned = undefined,
  isHidden = undefined,
}) {
  const data = {};

  if (isHidden === true) {
    // Ràng buộc DB: is_pinned OR pinned_order IS NULL
    data.is_hidden = true;
    data.is_pinned = false;
    data.pinned_order = null;
  } else {
    if (isHidden === false) {
      data.is_hidden = false;
    }
    if (isPinned === true) {
      const maxRow = await prisma.conversation_members.aggregate({
        where: { player_id: playerId, is_pinned: true },
        _max: { pinned_order: true },
      });
      const nextOrder = Math.min(32767, (maxRow._max.pinned_order ?? 0) + 1);
      data.is_pinned = true;
      data.pinned_order = nextOrder;
      data.is_hidden = false;
    } else if (isPinned === false) {
      data.is_pinned = false;
      data.pinned_order = null;
    }
  }

  return prisma.conversation_members.update({
    where: {
      conversation_id_player_id: {
        conversation_id: conversationId,
        player_id: playerId,
      },
    },
    data,
  });
}

const REQUIRED_MOBILE_STICKER_PACKS = [
  { id: "vit_non_la", name: "Vịt Nón Lá", count: 8 },
  { id: "cu_cai_cho", name: "Củ Cải Chợ", count: 8 },
];

let ensuredMobileStickers = false;

async function ensureRequiredMobileStickers() {
  if (ensuredMobileStickers) return;
  try {
    for (const pack of REQUIRED_MOBILE_STICKER_PACKS) {
      await prisma.sticker_packs.upsert({
        where: { id: pack.id },
        update: { name: pack.name },
        create: { id: pack.id, name: pack.name },
      });
      const rows = [];
      for (let i = 1; i <= pack.count; i++) {
        rows.push({
          id: `${pack.id}_${String(i).padStart(2, "0")}`,
          pack_id: pack.id,
        });
      }
      await prisma.stickers.createMany({
        data: rows,
        skipDuplicates: true,
      });
    }
    ensuredMobileStickers = true;
  } catch (err) {
    console.error("[chatRepository] Failed to ensure mobile stickers:", err);
  }
}

export async function findStickerById(stickerId) {
  if (!stickerId) return null;
  await ensureRequiredMobileStickers();
  const stickerMap = await getOrSetCache(
    "catalog:stickers_map",
    STICKER_CACHE_TTL_MS,
    async () => {
      const rows = await prisma.stickers.findMany({
        select: { id: true, pack_id: true },
      });
      return new Map(rows.map((r) => [r.id, r]));
    },
  );
  return stickerMap.get(stickerId) ?? null;
}

export function findChatMessageById(messageId) {
  return prisma.chat_messages.findUnique({
    where: { id: BigInt(messageId) },
    select: {
      id: true,
      conversation_id: true,
      sender_id: true,
      text: true,
      sticker_id: true,
      created_at: true,
    },
  });
}

const MAX_STORED_CHAT_REPORTS = 500;

export async function appendChatAbuseReport(reportEntry) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.app_config.findUnique({
      where: { key: "chat_abuse_reports" },
    });
    const list = Array.isArray(existing?.value) ? [...existing.value] : [];
    list.push(reportEntry);
    const trimmed =
      list.length > MAX_STORED_CHAT_REPORTS
        ? list.slice(list.length - MAX_STORED_CHAT_REPORTS)
        : list;

    await tx.app_config.upsert({
      where: { key: "chat_abuse_reports" },
      update: {
        value: trimmed,
        updated_at: new Date(),
      },
      create: {
        key: "chat_abuse_reports",
        value: trimmed,
      },
    });
    return reportEntry;
  });
}
