import { AppError } from "../utils/appError.js";
import * as seasonRepo from "../repositories/seasonRepository.js";

export async function getLeaderboard({ playerId, page = 1, limit = 20 }) {
  const [season, board] = await Promise.all([
    seasonRepo.findCurrentSeason(),
    seasonRepo.findLeaderboardPage({ playerId, page, limit }),
  ]);

  const offset = (page - 1) * limit;
  const totalPages = Math.ceil(board.total / limit);

  return {
    season: season
      ? {
          id: season.id,
          name: season.name,
          startsAt: season.starts_at,
          endsAt: season.ends_at,
        }
      : null,
    items: board.players.map((p, idx) => ({
      rank: offset + idx + 1,
      playerId: p.id,
      playerCode: p.player_code,
      displayName: p.display_name,
      avatarStyleIndex: p.avatar_style_index,
      level: p.level,
      rankTier: p.rank_tier,
      rankPoints: p.rank_points,
      totalMatches: p.total_matches,
      totalWins: p.total_wins,
      winRatePercent:
        p.total_matches > 0
          ? Number(((p.total_wins * 100) / p.total_matches).toFixed(1))
          : 0,
      isMe: p.id === playerId,
    })),
    myStanding: board.me
      ? {
          rank: board.myRank,
          playerCode: board.me.player_code,
          displayName: board.me.display_name,
          rankTier: board.me.rank_tier,
          rankPoints: board.me.rank_points,
          highestRankTier: board.me.highest_rank_tier,
        }
      : null,
    pagination: {
      page,
      limit,
      total: board.total,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}

export async function claimSeasonReward({ playerId, tier }) {
  const season = await seasonRepo.findCurrentSeason();
  if (!season) {
    throw new AppError(
      "Hiện không có mùa giải xếp hạng nào đang diễn ra!",
      404,
    );
  }

  return seasonRepo.claimSeasonRankRewardInTx({
    playerId,
    seasonId: season.id,
    tier,
  });
}
