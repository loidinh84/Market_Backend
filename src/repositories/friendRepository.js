import prisma from "../config/db.js";

const PEER_PLAYER_SELECT = {
  id: true,
  player_code: true,
  display_name: true,
  avatar_style_index: true,
  level: true,
  rank_tier: true,
  rank_points: true,
};

export function normalizeFriendPair(playerA, playerB) {
  const a = playerA.toLowerCase();
  const b = playerB.toLowerCase();
  return a < b
    ? { playerLow: a, playerHigh: b }
    : { playerLow: b, playerHigh: a };
}

export function findPlayerById(playerId) {
  return prisma.players.findUnique({
    where: { id: playerId },
    select: PEER_PLAYER_SELECT,
  });
}

export function searchPlayersByQuery({ viewerId, query, limit = 20 }) {
  return prisma.players.findMany({
    where: {
      id: { not: viewerId },
      users: { status: "active" },
      OR: [
        { player_code: query },
        { display_name: { contains: query, mode: "insensitive" } },
      ],
    },
    select: PEER_PLAYER_SELECT,
    orderBy: [{ rank_points: "desc" }, { id: "asc" }],
    take: limit,
  });
}

export function findRelationshipsWithCandidates(viewerId, candidateIds) {
  if (candidateIds.length === 0) return Promise.resolve([]);

  return prisma.friendships.findMany({
    where: {
      OR: [
        { player_low: viewerId, player_high: { in: candidateIds } },
        { player_high: viewerId, player_low: { in: candidateIds } },
      ],
    },
  });
}

export function findAllPlayerFriendships(playerId) {
  return prisma.friendships.findMany({
    where: {
      OR: [{ player_low: playerId }, { player_high: playerId }],
      status: { in: ["pending", "accepted", "blocked"] },
    },
    include: {
      players_friendships_player_lowToplayers: {
        select: PEER_PLAYER_SELECT,
      },
      players_friendships_player_highToplayers: {
        select: PEER_PLAYER_SELECT,
      },
    },
    orderBy: { created_at: "desc" },
  });
}

export function findFriendshipPair(playerA, playerB) {
  const { playerLow, playerHigh } = normalizeFriendPair(playerA, playerB);
  return prisma.friendships.findUnique({
    where: {
      player_low_player_high: {
        player_low: playerLow,
        player_high: playerHigh,
      },
    },
  });
}

export function createFriendship({ playerA, playerB, requestedBy }) {
  const { playerLow, playerHigh } = normalizeFriendPair(playerA, playerB);
  return prisma.friendships.create({
    data: {
      player_low: playerLow,
      player_high: playerHigh,
      requested_by: requestedBy,
      status: "pending",
    },
  });
}

export function updateFriendshipStatus({
  playerA,
  playerB,
  status,
  requestedBy = undefined,
  respondedAt = undefined,
}) {
  const { playerLow, playerHigh } = normalizeFriendPair(playerA, playerB);
  return prisma.friendships.update({
    where: {
      player_low_player_high: {
        player_low: playerLow,
        player_high: playerHigh,
      },
    },
    data: {
      status,
      ...(requestedBy !== undefined ? { requested_by: requestedBy } : {}),
      ...(respondedAt !== undefined ? { responded_at: respondedAt } : {}),
    },
  });
}

export function upsertBlockedFriendship({ blockerId, targetId }) {
  const { playerLow, playerHigh } = normalizeFriendPair(blockerId, targetId);
  const now = new Date();
  return prisma.friendships.upsert({
    where: {
      player_low_player_high: {
        player_low: playerLow,
        player_high: playerHigh,
      },
    },
    update: {
      requested_by: blockerId,
      status: "blocked",
      responded_at: now,
    },
    create: {
      player_low: playerLow,
      player_high: playerHigh,
      requested_by: blockerId,
      status: "blocked",
      responded_at: now,
    },
  });
}

export function deleteFriendshipPair(playerA, playerB) {
  const { playerLow, playerHigh } = normalizeFriendPair(playerA, playerB);
  return prisma.friendships.delete({
    where: {
      player_low_player_high: {
        player_low: playerLow,
        player_high: playerHigh,
      },
    },
  });
}
