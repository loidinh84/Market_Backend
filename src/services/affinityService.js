import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";

export const AFFINITY_LIKE_DELTA = 5;
export const AFFINITY_MATCH_2V2_DELTA = 10;
export const COUPLE_FRAME_MILESTONES = [
  { frameIndex: 15, points: 50, claimKey: "avatar_frame_unlock:15" },
  { frameIndex: 16, points: 150, claimKey: "avatar_frame_unlock:16" },
];

export function computeAffinityLevel(points) {
  const pts = Number.isFinite(Number(points)) ? Math.max(0, Number(points)) : 0;
  if (pts < 50) return 0;
  if (pts < 150) return 1;
  return 2;
}

export function getUnlockedCoupleFrames(points) {
  const pts = Number.isFinite(Number(points)) ? Math.max(0, Number(points)) : 0;
  return COUPLE_FRAME_MILESTONES.filter((m) => pts >= m.points).map(
    (m) => m.frameIndex,
  );
}

export function normalizeAffinityPairKey(playerA, playerB) {
  const a = String(playerA ?? "").trim().toLowerCase();
  const b = String(playerB ?? "").trim().toLowerCase();
  const [low, high] = a <= b ? [a, b] : [b, a];
  return `duo_affinity:${low}:${high}`;
}

function parseAffinityValue(rawValue) {
  if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) {
    return { points: 0, likesCount: 0, matchesTogether: 0 };
  }
  return {
    points: Math.max(0, Number(rawValue.points) || 0),
    likesCount: Math.max(0, Number(rawValue.likesCount) || 0),
    matchesTogether: Math.max(0, Number(rawValue.matchesTogether) || 0),
  };
}

export async function addPairAffinity({
  playerA,
  playerB,
  pointsDelta,
  likesDelta = 0,
  matchesDelta = 0,
  tx = prisma,
}) {
  const aNorm = String(playerA ?? "").trim().toLowerCase();
  const bNorm = String(playerB ?? "").trim().toLowerCase();
  if (!aNorm || !bNorm || aNorm === bNorm) {
    return {
      affinityPoints: 0,
      affinityLevel: 0,
      newlyUnlockedFrameIndices: [],
    };
  }

  const key = normalizeAffinityPairKey(playerA, playerB);
  const existing = await tx.app_config.findUnique({ where: { key } });
  const prev = parseAffinityValue(existing?.value);

  const nextPoints = Math.max(0, prev.points + (Number(pointsDelta) || 0));
  const nextLikesCount = Math.max(
    0,
    prev.likesCount + (Number(likesDelta) || 0),
  );
  const nextMatchesTogether = Math.max(
    0,
    prev.matchesTogether + (Number(matchesDelta) || 0),
  );

  const nextValue = {
    points: nextPoints,
    likesCount: nextLikesCount,
    matchesTogether: nextMatchesTogether,
  };
  const now = new Date();

  await tx.app_config.upsert({
    where: { key },
    update: {
      value: nextValue,
      updated_at: now,
    },
    create: {
      key,
      value: nextValue,
      updated_at: now,
    },
  });

  const newlyUnlockedMilestones = COUPLE_FRAME_MILESTONES.filter(
    (m) => prev.points < m.points && nextPoints >= m.points,
  );
  const newlyUnlockedFrameIndices = newlyUnlockedMilestones.map(
    (m) => m.frameIndex,
  );

  if (newlyUnlockedMilestones.length > 0) {
    const reachedMilestones = COUPLE_FRAME_MILESTONES.filter(
      (m) => nextPoints >= m.points,
    );
    const claimRows = [];
    for (const milestone of reachedMilestones) {
      claimRows.push(
        { player_id: playerA, claim_key: milestone.claimKey },
        { player_id: playerB, claim_key: milestone.claimKey },
      );
    }
    await tx.player_one_time_claims.createMany({
      data: claimRows,
      skipDuplicates: true,
    });
  }

  return {
    affinityPoints: nextPoints,
    affinityLevel: computeAffinityLevel(nextPoints),
    newlyUnlockedFrameIndices,
  };
}

export async function likeMatchPlayer({
  matchId,
  likerId,
  targetPlayerId,
  db = prisma,
}) {
  const likerNorm = String(likerId ?? "").trim().toLowerCase();
  const targetNorm = String(targetPlayerId ?? "").trim().toLowerCase();
  const matchNorm = String(matchId ?? "").trim().toLowerCase();

  if (!likerNorm || !targetNorm || likerNorm === targetNorm) {
    throw new AppError("Không thể tự thích chính mình!", 400);
  }

  const match = await db.matches.findUnique({
    where: { id: matchNorm },
    select: {
      id: true,
      ended_at: true,
      match_participants: {
        where: { is_spectator: false },
        select: { player_id: true },
      },
    },
  });

  if (!match) {
    throw new AppError("Không tìm thấy trận đấu hợp lệ!", 404);
  }

  if (!match.ended_at) {
    throw new AppError("Trận đấu chưa kết thúc, chưa thể gửi lượt thích!", 400);
  }

  const participantSet = new Set(
    (match.match_participants ?? []).map((p) =>
      String(p.player_id ?? "").trim().toLowerCase(),
    ),
  );
  if (!participantSet.has(likerNorm) || !participantSet.has(targetNorm)) {
    throw new AppError(
      "Chỉ có thể thích người chơi cùng tham gia trận đấu này!",
      403,
    );
  }

  const claimKey = `match_like:${matchNorm}:${targetNorm}`;

  return db.$transaction(async (tx) => {
    const inserted = await tx.player_one_time_claims.createMany({
      data: [
        {
          player_id: likerId,
          claim_key: claimKey,
        },
      ],
      skipDuplicates: true,
    });

    if (inserted.count === 0) {
      const pairKey = normalizeAffinityPairKey(likerId, targetPlayerId);
      const existingPair = await tx.app_config.findUnique({
        where: { key: pairKey },
      });
      const current = parseAffinityValue(existingPair?.value);
      return {
        matchId,
        targetPlayerId,
        alreadyLiked: true,
        affinityDelta: 0,
        affinityPoints: current.points,
        affinityLevel: computeAffinityLevel(current.points),
        newlyUnlockedFrameIndices: [],
      };
    }

    const affinity = await addPairAffinity({
      playerA: likerId,
      playerB: targetPlayerId,
      pointsDelta: AFFINITY_LIKE_DELTA,
      likesDelta: 1,
      matchesDelta: 0,
      tx,
    });

    return {
      matchId,
      targetPlayerId,
      alreadyLiked: false,
      affinityDelta: AFFINITY_LIKE_DELTA,
      affinityPoints: affinity.affinityPoints,
      affinityLevel: affinity.affinityLevel,
      newlyUnlockedFrameIndices: affinity.newlyUnlockedFrameIndices,
    };
  });
}

export async function getPairAffinitiesForPlayer(
  playerId,
  friendIds,
  db = prisma,
) {
  const result = new Map();
  if (!playerId || !Array.isArray(friendIds) || friendIds.length === 0) {
    return result;
  }

  const keyToFriendIds = new Map();
  const keys = [];

  for (const friendId of friendIds) {
    if (!friendId) continue;
    result.set(friendId, { affinityPoints: 0, affinityLevel: 0 });
    const key = normalizeAffinityPairKey(playerId, friendId);
    if (!keyToFriendIds.has(key)) {
      keyToFriendIds.set(key, []);
      keys.push(key);
    }
    keyToFriendIds.get(key).push(friendId);
  }

  if (keys.length === 0) {
    return result;
  }

  const rows = await db.app_config.findMany({
    where: { key: { in: keys } },
  });

  for (const row of rows) {
    const parsed = parseAffinityValue(row?.value);
    const entry = {
      affinityPoints: parsed.points,
      affinityLevel: computeAffinityLevel(parsed.points),
    };
    const matchedFriends = keyToFriendIds.get(row.key) ?? [];
    for (const fid of matchedFriends) {
      result.set(fid, entry);
    }
  }

  return result;
}
