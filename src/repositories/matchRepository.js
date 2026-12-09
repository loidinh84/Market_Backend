import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { addCurrencyInTx } from "./economyRepository.js";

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

export function finishMatchInTx({
  matchId,
  playerId,
  result,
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
        tx.rank_tiers.findMany({
          orderBy: { min_rp: "asc" },
        }),
      ]);

      const outcome = computeOutcomeFn({
        playType: match.play_type,
        result,
        player,
        rankTiers,
      });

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
  const where = { player_id: playerId };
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
