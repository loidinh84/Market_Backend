import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { addCurrencyInTx } from "./economyRepository.js";

export function findCurrentSeason() {
  const now = new Date();
  return prisma.seasons.findFirst({
    where: {
      starts_at: { lte: now },
      ends_at: { gte: now },
    },
    orderBy: { id: "desc" },
  });
}

export async function findLeaderboardPage({ playerId, page = 1, limit = 20 }) {
  const skip = (page - 1) * limit;
  const activeWhere = { users: { status: "active" } };

  const [players, total, me] = await Promise.all([
    prisma.players.findMany({
      where: activeWhere,
      orderBy: [{ rank_points: "desc" }, { id: "asc" }],
      skip,
      take: limit,
      select: {
        id: true,
        player_code: true,
        display_name: true,
        avatar_style_index: true,
        level: true,
        rank_tier: true,
        rank_points: true,
        total_matches: true,
        total_wins: true,
      },
    }),
    prisma.players.count({ where: activeWhere }),
    prisma.players.findUnique({
      where: { id: playerId },
      select: {
        id: true,
        player_code: true,
        display_name: true,
        level: true,
        rank_tier: true,
        rank_points: true,
        highest_rank_tier: true,
      },
    }),
  ]);

  let myRank = null;
  if (me) {
    const aheadCount = await prisma.players.count({
      where: {
        ...activeWhere,
        OR: [
          { rank_points: { gt: me.rank_points } },
          { rank_points: me.rank_points, id: { lt: me.id } },
        ],
      },
    });
    myRank = aheadCount + 1;
  }

  return { players, total, me, myRank };
}

export function claimSeasonRankRewardInTx({ playerId, seasonId, tier }) {
  return prisma.$transaction(async (tx) => {
    const [player, rankTier] = await Promise.all([
      tx.players.findUnique({
        where: { id: playerId },
        select: { rank_tier: true, highest_rank_tier: true },
      }),
      tx.rank_tiers.findUnique({
        where: { tier },
      }),
    ]);

    if (!player) {
      throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
    }

    if (!rankTier) {
      throw new AppError("Bậc xếp hạng không tồn tại!", 404);
    }

    const reachedTier = Math.max(player.rank_tier, player.highest_rank_tier);
    if (reachedTier < tier) {
      throw new AppError(
        `Bạn cần đạt bậc ${rankTier.name} để nhận phần thưởng này!`,
        403,
      );
    }

    try {
      await tx.season_reward_claims.create({
        data: {
          player_id: playerId,
          season_id: seasonId,
          tier,
        },
      });
    } catch (err) {
      if (err.code === "P2002") {
        throw new AppError(
          "Bạn đã nhận thưởng bậc Xếp hạng này ở mùa hiện tại rồi!",
          409,
        );
      }
      throw err;
    }

    const refId = `${seasonId}:${tier}`;
    const keyPrefix = `season_reward:${playerId}:${seasonId}:${tier}`;

    if (rankTier.reward_coins > 0) {
      await addCurrencyInTx(tx, {
        playerId,
        currency: "coins",
        amount: rankTier.reward_coins,
        reason: "season_rank_reward",
        refType: "season_reward",
        refId,
        idempotencyKey: `${keyPrefix}:coins`,
      });
    }

    if (rankTier.reward_rau > 0) {
      await addCurrencyInTx(tx, {
        playerId,
        currency: "rau",
        amount: rankTier.reward_rau,
        reason: "season_rank_reward",
        refType: "season_reward",
        refId,
        idempotencyKey: `${keyPrefix}:rau`,
      });
    }

    if (rankTier.reward_gacha_tickets > 0) {
      const updated = await tx.players.update({
        where: { id: playerId },
        data: {
          gacha_tickets: { increment: rankTier.reward_gacha_tickets },
          updated_at: new Date(),
        },
        select: { gacha_tickets: true },
      });

      await tx.currency_transactions.create({
        data: {
          player_id: playerId,
          currency: "gacha_tickets",
          delta: BigInt(rankTier.reward_gacha_tickets),
          balance_after: BigInt(updated.gacha_tickets),
          reason: "season_rank_reward",
          ref_type: "season_reward",
          ref_id: refId,
          idempotency_key: `${keyPrefix}:tickets`,
        },
      });
    }

    const latestPlayer = await tx.players.findUnique({
      where: { id: playerId },
      select: { coins: true, rau: true, gacha_tickets: true },
    });

    return {
      seasonId,
      tier,
      tierName: rankTier.name,
      reward: {
        coins: rankTier.reward_coins,
        rau: rankTier.reward_rau,
        gachaTickets: rankTier.reward_gacha_tickets,
      },
      playerState: {
        gachaTickets: latestPlayer.gacha_tickets,
        balance: {
          coins: Number(latestPlayer.coins),
          rau: Number(latestPlayer.rau),
        },
      },
    };
  });
}
