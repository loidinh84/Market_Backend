import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import * as matchRepo from "../repositories/matchRepository.js";
import {
  MAPS_2V2_ONLY_IDS,
  ensureRequiredMaps,
  isMapAllowedForTeamMode,
} from "../utils/mapCatalog.js";

const RANK_REQUIRED_LEVEL = 10;

const MATCH_REWARD_TABLE = {
  Bot: {
    win: { coins: 80, rau: 3, exp: 90, rp: 0 },
    draw: { coins: 40, rau: 0, exp: 50, rp: 0 },
    lose: { coins: 25, rau: 0, exp: 35, rp: 0 },
    left: { coins: 0, rau: 0, exp: 0, rp: 0 },
  },
  Normal: {
    win: { coins: 150, rau: 8, exp: 160, rp: 0 },
    draw: { coins: 75, rau: 2, exp: 80, rp: 0 },
    lose: { coins: 50, rau: 0, exp: 60, rp: 0 },
    left: { coins: 0, rau: 0, exp: 0, rp: 0 },
  },
  Ranked: {
    win: { coins: 220, rau: 15, exp: 220, rp: 35 },
    draw: { coins: 100, rau: 4, exp: 100, rp: 5 },
    lose: { coins: 60, rau: 0, exp: 80, rp: -20 },
    left: { coins: 0, rau: 0, exp: 0, rp: -35 },
  },
  Custom: {
    win: { coins: 0, rau: 0, exp: 0, rp: 0 },
    draw: { coins: 0, rau: 0, exp: 0, rp: 0 },
    lose: { coins: 0, rau: 0, exp: 0, rp: 0 },
    left: { coins: 0, rau: 0, exp: 0, rp: 0 },
  },
};

export const FIRST_WIN_HERO_CANDIDATES = [1, 2]; // 1: Chú Tư Bán Cá (Đỡ đòn), 2: Bé Ba Bán Hoa (Xạ thủ)
export const WIN_BONUS_ITEM_POOL = ["item_tra_da", "item_nuoc_mia", "item_gio_hang"];

export function getVietnamDateKey(date = new Date()) {
  const vnMs = date.getTime() + 7 * 60 * 60 * 1000;
  return new Date(vnMs).toISOString().slice(0, 10);
}

function applyExpProgress(currentLevel, currentExp, expGain) {
  let level = currentLevel;
  let exp = currentExp + Math.max(0, expGain);

  while (exp >= 500 + level * 125) {
    exp -= 500 + level * 125;
    level += 1;
  }

  return {
    nextLevel: level,
    nextExp: exp,
    expToNextLevel: 500 + level * 125,
  };
}

function resolveRankTier(rankPoints, rankTiers) {
  let tier = 0;
  for (const t of rankTiers) {
    if (rankPoints >= t.min_rp) {
      tier = t.tier;
    }
  }
  return tier;
}

export function computeMatchOutcome({ playType, result, player, rankTiers }) {
  const modeRewards = MATCH_REWARD_TABLE[playType] ?? MATCH_REWARD_TABLE.Normal;
  const reward = modeRewards[result] ?? { coins: 0, rau: 0, exp: 0, rp: 0 };

  const { nextLevel, nextExp, expToNextLevel } = applyExpProgress(
    player.level,
    player.exp,
    reward.exp,
  );

  const nextRankPoints = Math.max(0, player.rank_points + reward.rp);
  const nextRankTier =
    playType === "Ranked"
      ? resolveRankTier(nextRankPoints, rankTiers)
      : player.rank_tier;
  const nextHighestRankTier = Math.max(player.highest_rank_tier, nextRankTier);

  return {
    coinsDelta: reward.coins,
    rauDelta: reward.rau ?? 0,
    expDelta: reward.exp,
    rpDelta: reward.rp,
    nextLevel,
    nextExp,
    expToNextLevel,
    nextRankPoints,
    nextRankTier,
    nextHighestRankTier,
  };
}

export function applyPartyFriendBonus(outcome, isFriendDuo) {
  if (!outcome || typeof outcome !== "object") {
    return outcome;
  }

  const baseCoins = Number(outcome.coinsDelta ?? 0);
  const baseExp = Number(outcome.expDelta ?? 0);

  if (!isFriendDuo || (baseCoins <= 0 && baseExp <= 0)) {
    return {
      ...outcome,
      partyBonusApplied: false,
      partyBonusCoins: 0,
      partyBonusExp: 0,
    };
  }

  const boostedCoins = baseCoins > 0 ? Math.round(baseCoins * 1.2) : baseCoins;
  const boostedExp = baseExp > 0 ? Math.round(baseExp * 1.15) : baseExp;
  const partyBonusCoins = Math.max(0, boostedCoins - baseCoins);
  const partyBonusExp = Math.max(0, boostedExp - baseExp);

  let levelPatch = {};
  if (
    partyBonusExp > 0 &&
    Number.isFinite(outcome.nextLevel) &&
    Number.isFinite(outcome.nextExp)
  ) {
    levelPatch = applyExpProgress(
      outcome.nextLevel,
      outcome.nextExp,
      partyBonusExp,
    );
  }

  return {
    ...outcome,
    coinsDelta: boostedCoins,
    expDelta: boostedExp,
    ...levelPatch,
    partyBonusApplied: true,
    partyBonusCoins,
    partyBonusExp,
  };
}

export async function startMatch({
  playerId,
  playType,
  teamMode,
  mapId,
  botDifficulty = "Easy",
  customConfig = null,
  characterIds,
  itemIds = [],
}) {
  if (playType !== "Bot") {
    throw new AppError(
      "Lỗi trận đấu!",
      403,
    );
  }

  if (!isMapAllowedForTeamMode(mapId, teamMode)) {
    throw new AppError(
      teamMode === "2v2"
        ? "Bản đồ này chỉ dành cho chế độ 1v1, vui lòng chọn bản đồ 2v2!"
        : "Bản đồ này chỉ dành cho chế độ 2v2!",
      400,
    );
  }

  if (MAPS_2V2_ONLY_IDS.has(mapId)) {
    await ensureRequiredMaps().catch(() => {});
  }

  const uniqueCharIds = [...new Set(characterIds)];
  const uniqueItemIds = [...new Set(itemIds)];

  const [player, map, ownedChars, validItems, activeSeason] =
    await matchRepo.findMatchStartPrerequisites({
      playerId,
      mapId,
      characterIds: uniqueCharIds,
      itemIds: uniqueItemIds,
    });

  if (!player) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  if (!map || map.is_coming_soon) {
    throw new AppError("Bản đồ sắp ra mắt, bạn đợi nhé!", 400);
  }

  if (playType === "Ranked") {
    if (player.level < RANK_REQUIRED_LEVEL) {
      throw new AppError("Chế độ Xếp hạng yêu cầu đạt cấp 10!", 403);
    }
    if (!map.allow_in_ranked) {
      throw new AppError("Bản đồ này chưa mở cho chế độ Xếp hạng!", 400);
    }
  }

  if (ownedChars.length !== uniqueCharIds.length) {
    throw new AppError("Đội hình có nhân vật bạn chưa sở hữu!", 403);
  }

  if (validItems.length !== uniqueItemIds.length) {
    throw new AppError("Có vật phẩm không dùng được trong trận đấu!", 400);
  }

  const match = await matchRepo.startMatchInTx({
    playerId,
    playType,
    teamMode,
    mapId,
    botDifficulty,
    customConfig,
    seasonId: activeSeason?.id ?? null,
    characterIds: uniqueCharIds,
    itemIds: uniqueItemIds,
  });

  return {
    matchId: match.id,
    playType: match.play_type,
    teamMode: match.team_mode,
    mapId: match.map_id,
    botDifficulty: match.bot_difficulty,
    seasonId: match.season_id,
    startedAt: match.started_at,
    loadout: {
      characterIds: uniqueCharIds,
      itemIds: uniqueItemIds,
    },
  };
}

export async function finishMatch({ matchId, playerId, result, summary = null }) {
  return matchRepo.finishMatchInTx({
    matchId,
    playerId,
    result,
    summary,
    computeOutcomeFn: computeMatchOutcome,
  });
}

export async function getMatchHistory({ playerId, page = 1, limit = 20 }) {
  const { items, total } = await matchRepo.findPlayerMatchHistory({
    playerId,
    page,
    limit,
  });

  const totalPages = Math.ceil(total / limit);

  return {
    items: items.map((row) => {
      const startedAt = row.matches.started_at;
      const endedAt = row.matches.ended_at;
      const durationSeconds =
        startedAt && endedAt
          ? Math.max(
              1,
              Math.round(
                (new Date(endedAt).getTime() - new Date(startedAt).getTime()) /
                  1000,
              ),
            )
          : null;

      const participants = (row.matches.match_participants ?? []).map((p) => ({
        playerId: p.player_id,
        playerCode: p.players?.player_code ?? "",
        displayName: p.players?.display_name ?? "Người chơi",
        avatarStyleIndex: p.players?.avatar_style_index ?? 0,
        level: p.players?.level ?? 1,
        rankTier: p.players?.rank_tier ?? 0,
        team: p.team,
        isSelf: p.player_id === playerId,
        result: p.result ?? null,
      }));

      const opponents = participants.filter((p) => p.team !== row.team);

      const savedSummary =
        row.matches.custom_config &&
        typeof row.matches.custom_config === "object" &&
        !Array.isArray(row.matches.custom_config) &&
        row.matches.custom_config.summary &&
        typeof row.matches.custom_config.summary === "object"
          ? row.matches.custom_config.summary
          : null;

      return {
        matchId: row.match_id,
        playType: row.matches.play_type,
        teamMode: row.matches.team_mode,
        mapId: row.matches.map_id,
        mapName: row.matches.maps?.name ?? row.matches.map_id,
        botDifficulty: row.matches.bot_difficulty ?? null,
        team: row.team,
        winnerTeam: row.matches.winner_team ?? null,
        result: row.result ?? "in_progress",
        coinsDelta: row.coins_delta,
        rauDelta: row.rau_delta,
        expDelta: row.exp_delta,
        rpDelta: row.rp_delta,
        loadout: row.loadout,
        durationSeconds,
        summary: savedSummary,
        participants,
        opponents,
        startedAt,
        endedAt,
      };
    }),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}

export async function reportMatchPlayer({
  matchId,
  reporterId,
  targetPlayerId,
  reason = "other",
  note = "",
}) {
  if (!targetPlayerId || targetPlayerId === reporterId) {
    throw new AppError("Không thể tự tố cáo chính mình!", 400);
  }

  const participants = await prisma.match_participants.findMany({
    where: {
      match_id: matchId,
      player_id: { in: [reporterId, targetPlayerId] },
    },
    select: { player_id: true },
  });
  const participantIds = new Set(participants.map((p) => p.player_id));
  if (!participantIds.has(reporterId) || !participantIds.has(targetPlayerId)) {
    throw new AppError(
      "Chỉ có thể tố cáo người chơi đã cùng tham gia trận đấu này!",
      403,
    );
  }

  const key = `match_report:${matchId}:${reporterId}:${targetPlayerId}`;
  const existing = await prisma.app_config.findUnique({
    where: { key },
    select: { key: true },
  });
  if (existing) {
    return {
      matchId,
      targetPlayerId,
      alreadyReported: true,
      message: "Bạn đã tố cáo người chơi này trong trận đấu rồi!",
    };
  }

  const payload = {
    matchId,
    reporterId,
    targetPlayerId,
    reason,
    note: typeof note === "string" ? note.trim().slice(0, 300) : "",
    createdAt: new Date().toISOString(),
  };

  await prisma.app_config.create({
    data: {
      key,
      value: payload,
    },
  });

  return {
    matchId,
    targetPlayerId,
    alreadyReported: false,
    reason,
    message: "Đã ghi nhận tố cáo. Ban Quản Trị sẽ xem xét!",
  };
}
