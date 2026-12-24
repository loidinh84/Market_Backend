import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { getOrSetCache } from "../utils/memoryCache.js";
import { addCurrencyInTx } from "./economyRepository.js";
import { applyPartyFriendBonus } from "../services/matchService.js";
import {
  addPairAffinity,
  AFFINITY_MATCH_2V2_DELTA,
} from "../services/affinityService.js";
import {
  DEFAULT_1V1_MAP_ID,
  MAPS_2V2_ONLY_IDS,
  ensureRequiredMaps,
  getDefaultMapForTeamMode,
  isMapAllowedForTeamMode,
  normalizeMapIdForTeamMode,
} from "../utils/mapCatalog.js";

const RANK_TIERS_CACHE_TTL_MS = 5 * 60 * 1000;

export function findCachedRankTiers() {
  return getOrSetCache("catalog:rank_tiers", RANK_TIERS_CACHE_TTL_MS, () =>
    prisma.rank_tiers.findMany({
      orderBy: { min_rp: "asc" },
    }),
  );
}

export function findMatchStartPrerequisites({
  playerId,
  mapId,
  characterIds,
  itemIds,
}) {
  const now = new Date();
  return Promise.all([
    prisma.players.findUnique({
      where: { id: playerId },
      select: { id: true, level: true },
    }),
    prisma.maps.findUnique({
      where: { id: mapId },
    }),
    prisma.player_characters.findMany({
      where: {
        player_id: playerId,
        character_id: { in: characterIds },
      },
      select: { character_id: true },
    }),
    itemIds.length > 0
      ? prisma.items.findMany({
          where: {
            id: { in: itemIds },
            kind: "battle",
          },
          select: { id: true },
        })
      : Promise.resolve([]),
    prisma.seasons.findFirst({
      where: {
        starts_at: { lte: now },
        ends_at: { gte: now },
      },
      orderBy: { id: "desc" },
      select: { id: true },
    }),
  ]);
}

export function startMatchInTx({
  playerId,
  playType,
  teamMode,
  mapId,
  botDifficulty = null,
  customConfig = null,
  seasonId = null,
  characterIds,
  itemIds,
}) {
  return prisma.$transaction(async (tx) => {
    for (const itemId of itemIds) {
      const consumed = await tx.player_inventory.updateMany({
        where: {
          player_id: playerId,
          item_id: itemId,
          quantity: { gte: 1 },
        },
        data: {
          quantity: { decrement: 1 },
        },
      });

      if (consumed.count === 0) {
        throw new AppError(
          `Bạn không đủ vật phẩm '${itemId}' để mang vào trận!`,
          400,
        );
      }
    }

    const match = await tx.matches.create({
      data: {
        play_type: playType,
        team_mode: teamMode,
        map_id: mapId,
        bot_difficulty: playType === "Bot" ? botDifficulty : null,
        custom_config: customConfig,
        season_id: seasonId,
      },
    });

    await tx.match_participants.create({
      data: {
        match_id: match.id,
        player_id: playerId,
        team: 1,
        is_spectator: false,
        loadout: { characterIds, itemIds },
      },
    });

    return match;
  });
}

function sanitizeSummarySnapshot(summary, rpByPlayerId = null) {
  if (!summary || typeof summary !== "object") return null;
  const clampInt = (v, min, max, fallback = 0) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  const rawRows = Array.isArray(summary.rows) ? summary.rows.slice(0, 6) : [];
  const rows = rawRows
    .filter((r) => r && typeof r === "object")
    .map((r) => {
      const pid = typeof r.playerId === "string" ? r.playerId.slice(0, 80) : "";
      const rpOverride =
        rpByPlayerId && pid && Object.prototype.hasOwnProperty.call(rpByPlayerId, pid)
          ? rpByPlayerId[pid]
          : null;
      return {
        playerId: pid,
        displayName: String(r.displayName || "Thương lái").slice(0, 60),
        level: clampInt(r.level, 1, 999, 1),
        avatarStyleIndex: clampInt(r.avatarStyleIndex, 0, 50, 0),
        team: clampInt(r.team, 1, 2, 1),
        unitsDeployed: clampInt(r.unitsDeployed, 0, 9999, 0),
        kills: clampInt(r.kills, 0, 9999, 0),
        damage: clampInt(r.damage, 0, 99999999, 0),
        marketLevel: clampInt(r.marketLevel, 1, 5, 1),
        rankPointsDelta:
          rpOverride !== null
            ? clampInt(rpOverride, -500, 500, 0)
            : clampInt(r.rankPointsDelta, -500, 500, 0),
        isMvp: Boolean(r.isMvp),
        isSvp: Boolean(r.isSvp),
      };
    });

  return {
    team1BaseHpPercent: clampInt(summary.team1BaseHpPercent, 0, 100, 0),
    team2BaseHpPercent: clampInt(summary.team2BaseHpPercent, 0, 100, 0),
    durationSeconds:
      summary.durationSeconds !== undefined
        ? clampInt(summary.durationSeconds, 0, 7200, 0)
        : undefined,
    rows,
  };
}

function mergeCustomConfigWithSummary(existingConfig, summary, rpByPlayerId = null) {
  const cleanSummary = sanitizeSummarySnapshot(summary, rpByPlayerId);
  if (!cleanSummary) return existingConfig ?? null;
  const base =
    existingConfig && typeof existingConfig === "object" && !Array.isArray(existingConfig)
      ? { ...existingConfig }
      : {};
  base.summary = cleanSummary;
  return base;
}

export function finishMatchInTx({
  matchId,
  playerId,
  result,
  summary = null,
  computeOutcomeFn,
}) {
  return prisma.$transaction(
    async (tx) => {
      const participant = await tx.match_participants.findUnique({
        where: {
          match_id_player_id: {
            match_id: matchId,
            player_id: playerId,
          },
        },
        include: {
          matches: true,
        },
      });

      if (!participant || !participant.matches) {
        throw new AppError("Không tìm thấy trận đấu của bạn!", 404);
      }

      const match = participant.matches;
      if (match.play_type !== "Bot") {
        throw new AppError(
          "Trận đấu đã kết thúc!",
          403,
        );
      }

      const endedAt = new Date();
      const MIN_REWARD_DURATION_MS = 15 * 1000;
      const durationMs = endedAt.getTime() - match.started_at.getTime();
      if (result !== "left" && durationMs < MIN_REWARD_DURATION_MS) {
        throw new AppError(
          "Trận đấu diễn ra quá ngắn để ghi nhận kết quả!",
          400,
        );
      }
      const winnerTeam =
        result === "win"
          ? participant.team
          : result === "lose" || result === "left"
            ? participant.team === 1
              ? 2
              : 1
            : null;

      const closed = await tx.matches.updateMany({
        where: {
          id: matchId,
          ended_at: null,
        },
        data: {
          ended_at: endedAt,
          winner_team: winnerTeam,
        },
      });

      if (closed.count === 0) {
        throw new AppError("Trận đấu này đã kết thúc trước đó rồi!", 409);
      }

      const [player, rankTiers] = await Promise.all([
        tx.players.findUnique({
          where: { id: playerId },
          select: {
            level: true,
            exp: true,
            coins: true,
            rau: true,
            rank_tier: true,
            rank_points: true,
            highest_rank_tier: true,
            total_matches: true,
            total_wins: true,
          },
        }),
        findCachedRankTiers(),
      ]);

      const outcome = computeOutcomeFn({
        playType: match.play_type,
        result,
        player,
        rankTiers,
      });

      if (summary) {
        await tx.matches.update({
          where: { id: matchId },
          data: {
            custom_config: mergeCustomConfigWithSummary(match.custom_config, summary, {
              [playerId]: outcome.rpDelta,
            }),
          },
        });
      }

      await tx.match_participants.update({
        where: {
          match_id_player_id: {
            match_id: matchId,
            player_id: playerId,
          },
        },
        data: {
          result,
          coins_delta: outcome.coinsDelta,
          rau_delta: outcome.rauDelta,
          exp_delta: outcome.expDelta,
          rp_delta: outcome.rpDelta,
        },
      });

      const isCountedMatch = match.play_type !== "Custom";
      await tx.players.update({
        where: { id: playerId },
        data: {
          level: outcome.nextLevel,
          exp: outcome.nextExp,
          rank_points: outcome.nextRankPoints,
          rank_tier: outcome.nextRankTier,
          highest_rank_tier: outcome.nextHighestRankTier,
          total_matches: isCountedMatch
            ? { increment: 1 }
            : player.total_matches,
          total_wins:
            isCountedMatch && result === "win"
              ? { increment: 1 }
              : player.total_wins,
          updated_at: new Date(),
        },
      });

      let latestCoins = Number(player.coins);
      let latestRau = Number(player.rau);

      if (outcome.coinsDelta > 0) {
        const resCoins = await addCurrencyInTx(tx, {
          playerId,
          currency: "coins",
          amount: outcome.coinsDelta,
          reason: "match_reward",
          refType: "match",
          refId: matchId,
          idempotencyKey: `match_reward:${matchId}:${playerId}:coins`,
        });
        latestCoins = resCoins.coins;
        latestRau = resCoins.rau;
      }

      return {
        matchId,
        playType: match.play_type,
        result,
        endedAt,
        rewards: {
          coinsDelta: outcome.coinsDelta,
          rauDelta: outcome.rauDelta,
          expDelta: outcome.expDelta,
          rpDelta: outcome.rpDelta,
        },
        progression: {
          level: outcome.nextLevel,
          leveledUp: outcome.nextLevel > player.level,
          exp: outcome.nextExp,
          expToNextLevel: outcome.expToNextLevel,
          rankTier: outcome.nextRankTier,
          rankPoints: outcome.nextRankPoints,
          highestRankTier: outcome.nextHighestRankTier,
        },
        balance: {
          coins: latestCoins,
          rau: latestRau,
        },
      };
    },
    { timeout: 15000 },
  );
}

export async function findPlayerMatchHistory({
  playerId,
  page = 1,
  limit = 20,
}) {
  // Chỉ trả về các trận đã kết thúc (có kết quả win/lose/draw/left), bỏ qua bản ghi đang đấu dở
  const where = { player_id: playerId, result: { not: null } };
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    prisma.match_participants.findMany({
      where,
      include: {
        matches: {
          include: {
            maps: {
              select: { id: true, name: true },
            },
            match_participants: {
              select: {
                player_id: true,
                team: true,
                result: true,
                players: {
                  select: {
                    id: true,
                    player_code: true,
                    display_name: true,
                    avatar_style_index: true,
                    level: true,
                    rank_tier: true,
                  },
                },
              },
            },
          },
        },
      },
      orderBy: {
        matches: {
          started_at: "desc",
        },
      },
      skip,
      take: limit,
    }),
    prisma.match_participants.count({ where }),
  ]);

  return { items, total };
}

export async function createPvpMatchInTx({
  playType,
  teamMode,
  mapId,
  customConfig = null,
  players,
}) {
  const requestedMapId = normalizeMapIdForTeamMode(mapId, teamMode);
  if (MAPS_2V2_ONLY_IDS.has(requestedMapId)) {
    await ensureRequiredMaps().catch(() => {});
  }

  const now = new Date();
  const [map, activeSeason] = await Promise.all([
    prisma.maps.findUnique({
      where: { id: requestedMapId },
      select: { id: true, is_coming_soon: true },
    }),
    prisma.seasons.findFirst({
      where: {
        starts_at: { lte: now },
        ends_at: { gte: now },
      },
      orderBy: { id: "desc" },
      select: { id: true },
    }),
  ]);

  let safeMapId =
    map && !map.is_coming_soon && isMapAllowedForTeamMode(map.id, teamMode)
      ? map.id
      : getDefaultMapForTeamMode(teamMode);

  if (safeMapId !== map?.id) {
    const fallbackRow = await prisma.maps.findUnique({
      where: { id: safeMapId },
      select: { id: true },
    });
    if (!fallbackRow) {
      safeMapId = DEFAULT_1V1_MAP_ID;
    }
  }

  return prisma.$transaction(async (tx) => {
    const match = await tx.matches.create({
      data: {
        play_type: playType,
        team_mode: teamMode,
        map_id: safeMapId,
        bot_difficulty: null,
        custom_config: customConfig,
        season_id: activeSeason?.id ?? null,
      },
    });

    await tx.match_participants.createMany({
      data: players.map((m) => ({
        match_id: match.id,
        player_id: m.player.id,
        team: m.team,
        is_spectator: false,
        loadout: { characterIds: [], itemIds: [] },
      })),
    });

    return match;
  });
}

export function savePvpLoadoutInTx({
  matchId,
  playerId,
  characterIds = [],
  itemIds = [],
  consumeItems = true,
}) {
  const reqCharIds = [
    ...new Set(
      (Array.isArray(characterIds) ? characterIds : [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id >= 0),
    ),
  ].slice(0, 5);

  const reqItemIds = [
    ...new Set(
      (Array.isArray(itemIds) ? itemIds : [])
        .filter((id) => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim()),
    ),
  ].slice(0, 3);

  return prisma.$transaction(async (tx) => {
    const [player, ownedChars, validBattleItems] = await Promise.all([
      tx.players.findUnique({
        where: { id: playerId },
        select: { equipped_skin_id: true },
      }),
      tx.player_characters.findMany({
        where: { player_id: playerId },
        orderBy: { character_id: "asc" },
        select: {
          character_id: true,
          damage_level: true,
          health_level: true,
          defense_level: true,
        },
      }),
      reqItemIds.length > 0
        ? tx.items.findMany({
            where: { id: { in: reqItemIds }, kind: "battle" },
            select: { id: true },
          })
        : Promise.resolve([]),
    ]);

    const ownedMap = new Map(ownedChars.map((c) => [c.character_id, c]));
    let selectedChars = reqCharIds
      .map((id) => ownedMap.get(id))
      .filter(Boolean);

    if (selectedChars.length === 0) {
      selectedChars = ownedChars.slice(0, 5);
    }

    const validItemSet = new Set(validBattleItems.map((i) => i.id));
    const finalItemIds = [];

    for (const itemId of reqItemIds) {
      if (!validItemSet.has(itemId)) continue;
      if (consumeItems) {
        const consumed = await tx.player_inventory.updateMany({
          where: {
            player_id: playerId,
            item_id: itemId,
            quantity: { gte: 1 },
          },
          data: { quantity: { decrement: 1 } },
        });
        if (consumed.count === 0) continue;
      }
      finalItemIds.push(itemId);
    }

    const finalCharIds = selectedChars.map((c) => c.character_id);

    await tx.match_participants.update({
      where: {
        match_id_player_id: {
          match_id: matchId,
          player_id: playerId,
        },
      },
      data: {
        loadout: { characterIds: finalCharIds, itemIds: finalItemIds },
      },
    });

    return {
      characterIds: finalCharIds,
      itemIds: finalItemIds,
      equippedSkinId: player?.equipped_skin_id ?? null,
      characters: selectedChars.map((c) => ({
        characterId: c.character_id,
        damageLevel: c.damage_level,
        healthLevel: c.health_level,
        defenseLevel: c.defense_level,
      })),
    };
  });
}

export async function settlePvpMatchInTx({
  matchId,
  winnerTeam = null,
  leaverPlayerIds = [],
  summary = null,
  computeOutcomeFn,
  applyPartyBonusFn = applyPartyFriendBonus,
}) {
  const leaverSet = new Set(leaverPlayerIds);

  const settledPayload = await prisma.$transaction(
    async (tx) => {
      const endedAt = new Date();
      const closed = await tx.matches.updateMany({
        where: {
          id: matchId,
          ended_at: null,
        },
        data: {
          ended_at: endedAt,
          winner_team: winnerTeam,
        },
      });

      if (closed.count === 0) {
        return null;
      }

      const [match, participants, rankTiers] = await Promise.all([
        tx.matches.findUnique({ where: { id: matchId } }),
        tx.match_participants.findMany({
          where: { match_id: matchId },
          include: {
            players: {
              select: {
                id: true,
                level: true,
                exp: true,
                coins: true,
                rau: true,
                rank_tier: true,
                rank_points: true,
                highest_rank_tier: true,
                total_matches: true,
                total_wins: true,
              },
            },
          },
        }),
        findCachedRankTiers(),
      ]);

      const MIN_REWARD_DURATION_MS = 15 * 1000;
      const durationMs = endedAt.getTime() - match.started_at.getTime();
      const grantRewards =
        leaverSet.size > 0 || durationMs >= MIN_REWARD_DURATION_MS;
      const isCountedMatch = match.play_type !== "Custom";

      const friendDuoPlayerIds = new Set();
      if (match.team_mode === "2v2") {
        const teamGroups = new Map();
        for (const p of participants) {
          if (!teamGroups.has(p.team)) teamGroups.set(p.team, []);
          teamGroups.get(p.team).push(p.player_id);
        }

        const pairFilters = [];
        for (const memberIds of teamGroups.values()) {
          if (memberIds.length < 2) continue;
          for (let i = 0; i < memberIds.length; i += 1) {
            for (let j = i + 1; j < memberIds.length; j += 1) {
              const a = memberIds[i].toLowerCase();
              const b = memberIds[j].toLowerCase();
              const [playerLow, playerHigh] = a < b ? [a, b] : [b, a];
              pairFilters.push({
                player_low: playerLow,
                player_high: playerHigh,
              });
            }
          }
        }

        if (pairFilters.length > 0) {
          const acceptedFriendships = await tx.friendships.findMany({
            where: {
              status: "accepted",
              OR: pairFilters,
            },
            select: {
              player_low: true,
              player_high: true,
            },
          });

          for (const f of acceptedFriendships) {
            friendDuoPlayerIds.add(f.player_low.toLowerCase());
            friendDuoPlayerIds.add(f.player_high.toLowerCase());
          }
        }
      }

      const resultsByPlayerId = {};

      for (const p of participants) {
        const player = p.players;
        const result = leaverSet.has(p.player_id)
          ? "left"
          : winnerTeam === null
            ? "draw"
            : p.team === winnerTeam
              ? "win"
              : "lose";

        const rawOutcome = computeOutcomeFn({
          playType: match.play_type,
          result,
          player,
          rankTiers,
        });

        const baseOutcome = grantRewards
          ? rawOutcome
          : {
              ...rawOutcome,
              coinsDelta: 0,
              rauDelta: 0,
              expDelta: 0,
              rpDelta: 0,
              nextLevel: player.level,
              nextExp: player.exp,
              nextRankPoints: player.rank_points,
              nextRankTier: player.rank_tier,
              nextHighestRankTier: player.highest_rank_tier,
            };

        const isFriendDuo = friendDuoPlayerIds.has(p.player_id.toLowerCase());
        const outcome = applyPartyBonusFn(baseOutcome, isFriendDuo);

        await tx.match_participants.update({
          where: {
            match_id_player_id: {
              match_id: matchId,
              player_id: p.player_id,
            },
          },
          data: {
            result,
            coins_delta: outcome.coinsDelta,
            rau_delta: outcome.rauDelta,
            exp_delta: outcome.expDelta,
            rp_delta: outcome.rpDelta,
          },
        });

        await tx.players.update({
          where: { id: p.player_id },
          data: {
            level: outcome.nextLevel,
            exp: outcome.nextExp,
            rank_points: outcome.nextRankPoints,
            rank_tier: outcome.nextRankTier,
            highest_rank_tier: outcome.nextHighestRankTier,
            total_matches: isCountedMatch
              ? { increment: 1 }
              : player.total_matches,
            total_wins:
              isCountedMatch && result === "win"
                ? { increment: 1 }
                : player.total_wins,
            updated_at: endedAt,
          },
        });

        let latestCoins = Number(player.coins);
        let latestRau = Number(player.rau);

        if (outcome.coinsDelta > 0) {
          const resCoins = await addCurrencyInTx(tx, {
            playerId: p.player_id,
            currency: "coins",
            amount: outcome.coinsDelta,
            reason: "match_reward",
            refType: "match",
            refId: matchId,
            idempotencyKey: `match_reward:${matchId}:${p.player_id}:coins`,
          });
          latestCoins = resCoins.coins;
          latestRau = resCoins.rau;
        }

        resultsByPlayerId[p.player_id] = {
          matchId,
          playType: match.play_type,
          team: p.team,
          winnerTeam,
          result,
          endedAt,
          rewards: {
            coinsDelta: outcome.coinsDelta,
            rauDelta: outcome.rauDelta,
            expDelta: outcome.expDelta,
            rpDelta: outcome.rpDelta,
            partyBonusApplied: Boolean(outcome.partyBonusApplied),
            partyBonusCoins: outcome.partyBonusCoins ?? 0,
            partyBonusExp: outcome.partyBonusExp ?? 0,
          },
          progression: {
            level: outcome.nextLevel,
            leveledUp: outcome.nextLevel > player.level,
            exp: outcome.nextExp,
            expToNextLevel: outcome.expToNextLevel,
            rankTier: outcome.nextRankTier,
            rankPoints: outcome.nextRankPoints,
            highestRankTier: outcome.nextHighestRankTier,
          },
          balance: {
            coins: latestCoins,
            rau: latestRau,
          },
        };
      }

      if (summary) {
        const rpByPlayerId = {};
        for (const [pid, resObj] of Object.entries(resultsByPlayerId)) {
          rpByPlayerId[pid] = resObj?.rewards?.rpDelta ?? 0;
        }
        await tx.matches.update({
          where: { id: matchId },
          data: {
            custom_config: mergeCustomConfigWithSummary(
              match.custom_config,
              summary,
              rpByPlayerId,
            ),
          },
        });
      }

      const duoAffinityPairs = [];
      if (match.team_mode === "2v2") {
        const teamRealPlayers = new Map();
        for (const p of participants) {
          if (p.is_spectator || !p.player_id) continue;
          if (!teamRealPlayers.has(p.team)) teamRealPlayers.set(p.team, []);
          teamRealPlayers.get(p.team).push(p.player_id);
        }

        for (const memberIds of teamRealPlayers.values()) {
          if (memberIds.length === 2) {
            duoAffinityPairs.push([memberIds[0], memberIds[1]]);
          }
        }
      }

      return {
        settled: {
          matchId,
          playType: match.play_type,
          winnerTeam,
          endedAt,
          resultsByPlayerId,
        },
        duoAffinityPairs,
      };
    },
    { timeout: 15000 },
  );

  if (!settledPayload) return null;

  const { settled, duoAffinityPairs } = settledPayload;

  // Chạy cập nhật Điểm Thân Thiết NGOÀI $transaction chốt trận để bất kỳ lỗi phụ nào cũng không làm rollback thưởng trận (tránh bẫy PostgreSQL 25P02)
  for (const [playerA, playerB] of duoAffinityPairs) {
    try {
      const affinity = await addPairAffinity({
        playerA,
        playerB,
        pointsDelta: AFFINITY_MATCH_2V2_DELTA,
        matchesDelta: 1,
      });
      if (affinity?.newlyUnlockedFrameIndices?.length > 0) {
        for (const pid of [playerA, playerB]) {
          const entry = settled.resultsByPlayerId[pid];
          if (!entry) continue;
          const merged = new Set([
            ...(entry.newlyUnlockedFrameIndices ?? []),
            ...affinity.newlyUnlockedFrameIndices,
          ]);
          entry.newlyUnlockedFrameIndices = Array.from(merged);
        }
      }
    } catch (err) {
      console.error(
        "[matchRepository] Failed to add 2v2 pair affinity post-settlement:",
        err,
      );
    }
  }

  return settled;
}
