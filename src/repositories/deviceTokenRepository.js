import prisma from "../config/db.js";

export function upsertDeviceToken({
  playerId,
  token,
  platform = "android",
  pushEnabled = true,
}) {
  const now = new Date();
  return prisma.player_device_tokens.upsert({
    where: { token },
    update: {
      player_id: playerId,
      platform,
      push_enabled: pushEnabled,
      updated_at: now,
    },
    create: {
      player_id: playerId,
      token,
      platform,
      push_enabled: pushEnabled,
      created_at: now,
      updated_at: now,
    },
    select: {
      id: true,
      player_id: true,
      platform: true,
      push_enabled: true,
      updated_at: true,
    },
  });
}

export function deleteDeviceToken({ playerId, token }) {
  return prisma.player_device_tokens.deleteMany({
    where: {
      player_id: playerId,
      token,
    },
  });
}

export function deleteTokensByValue(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return Promise.resolve({ count: 0 });
  }
  return prisma.player_device_tokens.deleteMany({
    where: {
      token: { in: tokens },
    },
  });
}

export function updatePlayerPushPreference({ playerId, pushEnabled }) {
  return prisma.player_device_tokens.updateMany({
    where: { player_id: playerId },
    data: {
      push_enabled: pushEnabled,
      updated_at: new Date(),
    },
  });
}

export function findEnabledTokensForPlayer(playerId) {
  return prisma.player_device_tokens.findMany({
    where: {
      player_id: playerId,
      push_enabled: true,
    },
    select: {
      id: true,
      token: true,
      platform: true,
      last_friend_push_at: true,
    },
  });
}

export function touchFriendPushTimestamp(playerId, timestamp = new Date()) {
  return prisma.player_device_tokens.updateMany({
    where: { player_id: playerId },
    data: {
      last_friend_push_at: timestamp,
    },
  });
}

export function findItemNameById(itemId) {
  if (!itemId) return Promise.resolve(null);
  return prisma.items.findUnique({
    where: { id: itemId },
    select: { name: true },
  });
}
