import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { addCurrencyInTx } from "./economyRepository.js";

const RENAME_CARD_ITEM_ID = "item_the_doi_ten";

export function findFullProfileById(playerId) {
  return prisma.players.findUnique({
    where: { id: playerId },
    include: {
      users: {
        select: {
          id: true,
          username: true,
          status: true,
          matchmaking_penalty_until: true,
        },
      },

      player_characters: {
        orderBy: { character_id: "asc" },
      },
      player_skins: {
        orderBy: { skin_id: "asc" },
      },
      player_inventory: {
        where: { quantity: { gt: 0 } },
        orderBy: { last_received_at: "desc" },
      },

      player_match_preferences: true,
      player_one_time_claims: true,
      season_reward_claims: true,
    },
  });
}

export function findPlayerSummaryById(playerId) {
  return prisma.players.findUnique({
    where: {
      id: playerId,
    },
    select: {
      id: true,
      display_name: true,
      level: true,
    },
  });
}

export async function renamePlayerWithCard(playerId, newDisplayName) {
  return prisma.$transaction(async (tx) => {
    const consumed = await tx.player_inventory.updateMany({
      where: {
        player_id: playerId,
        item_id: RENAME_CARD_ITEM_ID,
        quantity: { gte: 1 },
      },
      data: {
        quantity: { decrement: 1 },
      },
    });

    if (consumed.count === 0) {
      return null;
    }

    const updatePlayer = await tx.players.update({
      where: { id: playerId },
      data: {
        display_name: newDisplayName,
        updated_at: new Date(),
      },
      select: {
        id: true,
        display_name: true,
      },
    });

    const cardRow = await tx.player_inventory.findUnique({
      where: {
        player_id_item_id: {
          player_id: playerId,
          item_id: RENAME_CARD_ITEM_ID,
        },
      },
      select: { quantity: true },
    });

    return {
      displayName: updatePlayer.display_name,
      remainingRenameCards: cardRow ? cardRow.quantity : 0,
    };
  });
}

export function findOwnedCharacter(playerId, characterId) {
  return prisma.player_characters.findUnique({
    where: {
      player_id_character_id: {
        player_id: playerId,
        character_id: characterId,
      },
    },
  });
}

export function updateSelectedCharacter(playerId, characterId) {
  return prisma.players.update({
    where: { id: playerId },
    data: {
      selected_character_id: characterId,
      updated_at: new Date(),
    },
    select: {
      selected_character_id: true,
    },
  });
}

export function findMapById(mapId) {
  return prisma.maps.findUnique({
    where: { id: mapId },
  });
}

export function upsertMatchPreferences(playerId, prefs) {
  return prisma.player_match_preferences.upsert({
    where: { player_id: playerId },
    update: {
      play_type: prefs.playType,
      team_mode: prefs.teamMode,
      map_id: prefs.mapId,
      bot_difficulty: prefs.botDifficulty,
      custom_config: prefs.customConfig,
      updated_at: new Date(),
    },
    create: {
      player_id: playerId,
      play_type: prefs.playType,
      team_mode: prefs.teamMode,
      map_id: prefs.mapId,
      bot_difficulty: prefs.botDifficulty,
      custom_config: prefs.customConfig,
    },
  });
}

export function findOwnedSkin(playerId, skinId) {
  return prisma.player_skins.findUnique({
    where: {
      player_id_skin_id: {
        player_id: playerId,
        skin_id: skinId,
      },
    },
  });
}

export function updateEquippedSkin(playerId, skinId) {
  return prisma.players.update({
    where: { id: playerId },
    data: {
      equipped_skin_id: skinId,
      updated_at: new Date(),
    },
    select: {
      equipped_skin_id: true,
    },
  });
}

export function updateAvatarStyleIndex(playerId, avatarStyleIndex) {
  return prisma.players.update({
    where: { id: playerId },
    data: {
      avatar_style_index: avatarStyleIndex,
      updated_at: new Date(),
    },
    select: {
      avatar_style_index: true,
    },
  });
}

export function findAppConfigByKey(key) {
  return prisma.app_config.findUnique({
    where: { key },
  });
}

export function claimGiftcodeInTx({
  playerId,
  code,
  coins = 0,
  rau = 0,
  gachaTickets = 0,
}) {
  const claimKey = `giftcode:${code}`;
  return prisma.$transaction(async (tx) => {
    const existing = await tx.player_one_time_claims.findUnique({
      where: {
        player_id_claim_key: {
          player_id: playerId,
          claim_key: claimKey,
        },
      },
    });
    if (existing) {
      throw new AppError("Bạn đã sử dụng mã quà tặng này rồi!", 409);
    }

    try {
      await tx.player_one_time_claims.create({
        data: {
          player_id: playerId,
          claim_key: claimKey,
        },
      });
    } catch (err) {
      if (err?.code === "P2002") {
        throw new AppError("Bạn đã sử dụng mã quà tặng này rồi!", 409);
      }
      throw err;
    }

    let latestBalance = null;
    if (coins > 0) {
      latestBalance = await addCurrencyInTx(tx, {
        playerId,
        currency: "coins",
        amount: coins,
        reason: "giftcode",
        refType: "giftcode",
        refId: code,
        idempotencyKey: `giftcode:${playerId}:${code}:coins`,
      });
    }
    if (rau > 0) {
      latestBalance = await addCurrencyInTx(tx, {
        playerId,
        currency: "rau",
        amount: rau,
        reason: "giftcode",
        refType: "giftcode",
        refId: code,
        idempotencyKey: `giftcode:${playerId}:${code}:rau`,
      });
    }

    let currentTickets = null;
    if (gachaTickets > 0) {
      const updated = await tx.players.update({
        where: { id: playerId },
        data: {
          gacha_tickets: { increment: gachaTickets },
          updated_at: new Date(),
        },
        select: { coins: true, rau: true, gacha_tickets: true },
      });
      latestBalance = {
        coins: Number(updated.coins),
        rau: Number(updated.rau),
      };
      currentTickets = updated.gacha_tickets;
    } else {
      const p = await tx.players.findUnique({
        where: { id: playerId },
        select: { coins: true, rau: true, gacha_tickets: true },
      });
      if (!latestBalance && p) {
        latestBalance = { coins: Number(p.coins), rau: Number(p.rau) };
      }
      currentTickets = p?.gacha_tickets ?? 0;
    }

    return {
      code,
      claimKey,
      reward: { coins, rau, gachaTickets },
      balance: latestBalance ?? { coins: 0, rau: 0 },
      gachaTickets: currentTickets,
    };
  });
}

export function findOneTimeClaimsByPlayer(playerId) {
  return prisma.player_one_time_claims.findMany({
    where: { player_id: playerId },
    orderBy: { claimed_at: "asc" },
  });
}

export async function setInitialDisplayNameInTx(playerId, newDisplayName) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM players WHERE id = ${playerId}::uuid FOR UPDATE
    `;

    const [pending, alreadySet] = await Promise.all([
      tx.player_one_time_claims.findUnique({
        where: {
          player_id_claim_key: {
            player_id: playerId,
            claim_key: "onboarding_name_pending",
          },
        },
      }),
      tx.player_one_time_claims.findUnique({
        where: {
          player_id_claim_key: {
            player_id: playerId,
            claim_key: "onboarding_name_set",
          },
        },
      }),
    ]);

    if (!pending || alreadySet) {
      return null;
    }

    const updated = await tx.players.update({
      where: { id: playerId },
      data: {
        display_name: newDisplayName,
        updated_at: new Date(),
      },
      select: {
        id: true,
        display_name: true,
      },
    });

    await tx.player_one_time_claims.deleteMany({
      where: {
        player_id: playerId,
        claim_key: "onboarding_name_pending",
      },
    });

    try {
      await tx.player_one_time_claims.create({
        data: {
          player_id: playerId,
          claim_key: "onboarding_name_set",
        },
      });
    } catch (err) {
      if (err?.code === "P2002") {
        return null;
      }
      throw err;
    }

    return {
      displayName: updated.display_name,
    };
  });
}

export async function claimDailyLoginRewardInTx({
  playerId,
  prefix,
  totalDays,
  rewardsTable,
  buildStateFn,
}) {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw`
      SELECT id FROM players WHERE id = ${playerId}::uuid FOR UPDATE
    `;
    if (!locked || locked.length === 0) {
      throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
    }

    const claims = await tx.player_one_time_claims.findMany({
      where: { player_id: playerId },
      orderBy: { claimed_at: "asc" },
    });

    const state = buildStateFn(claims, now);
    if (state.claimedDays >= totalDays) {
      throw new AppError("Bạn đã nhận đủ toàn bộ 14 ngày quà đăng nhập!", 400);
    }
    if (!state.canClaimToday) {
      throw new AppError(
        "Hôm nay bạn đã điểm danh nhận quà rồi, hẹn quay lại ngày mai nhé!",
        400,
      );
    }

    const day = state.nextDay;
    const reward = rewardsTable[day - 1];
    const claimKey = `${prefix}${String(day).padStart(2, "0")}`;

    try {
      await tx.player_one_time_claims.create({
        data: {
          player_id: playerId,
          claim_key: claimKey,
          claimed_at: now,
        },
      });
    } catch (err) {
      if (err?.code === "P2002") {
        throw new AppError("Quà điểm danh ngày này đã được nhận trước đó!", 409);
      }
      throw err;
    }

    const coinsGain = Number(reward.coins || 0);
    const rauGain = Number(reward.rau || 0);
    const ticketGain = Number(reward.gachaTickets || 0);

    const updatedPlayer = await tx.players.update({
      where: { id: playerId },
      data: {
        ...(coinsGain > 0 ? { coins: { increment: BigInt(coinsGain) } } : {}),
        ...(rauGain > 0 ? { rau: { increment: BigInt(rauGain) } } : {}),
        ...(ticketGain > 0 ? { gacha_tickets: { increment: ticketGain } } : {}),
        updated_at: now,
      },
      select: {
        coins: true,
        rau: true,
        gacha_tickets: true,
      },
    });

    if (coinsGain > 0) {
      await tx.currency_transactions.create({
        data: {
          player_id: playerId,
          currency: "coins",
          delta: BigInt(coinsGain),
          balance_after: updatedPlayer.coins,
          reason: `daily_login_day_${day}`,
          ref_type: "daily_login",
          ref_id: claimKey,
          idempotency_key: `daily_login:${playerId}:${claimKey}:coins`,
        },
      });
    }

    if (rauGain > 0) {
      await tx.currency_transactions.create({
        data: {
          player_id: playerId,
          currency: "rau",
          delta: BigInt(rauGain),
          balance_after: updatedPlayer.rau,
          reason: `daily_login_day_${day}`,
          ref_type: "daily_login",
          ref_id: claimKey,
          idempotency_key: `daily_login:${playerId}:${claimKey}:rau`,
        },
      });
    }

    if (ticketGain > 0) {
      await tx.currency_transactions.create({
        data: {
          player_id: playerId,
          currency: "gacha_tickets",
          delta: BigInt(ticketGain),
          balance_after: BigInt(updatedPlayer.gacha_tickets),
          reason: `daily_login_day_${day}`,
          ref_type: "daily_login",
          ref_id: claimKey,
          idempotency_key: `daily_login:${playerId}:${claimKey}:tickets`,
        },
      });
    }

    const grantedItems = [];
    if (reward.itemId && Number(reward.itemAmount || 0) > 0) {
      const amount = Number(reward.itemAmount);
      const itemRow = await tx.player_inventory.upsert({
        where: {
          player_id_item_id: {
            player_id: playerId,
            item_id: reward.itemId,
          },
        },
        update: {
          quantity: { increment: amount },
          last_received_at: now,
        },
        create: {
          player_id: playerId,
          item_id: reward.itemId,
          quantity: amount,
          last_received_at: now,
        },
      });
      grantedItems.push({
        itemId: itemRow.item_id,
        amount,
        quantityAfter: itemRow.quantity,
      });
    }

    const updatedClaims = [
      ...claims,
      { claim_key: claimKey, claimed_at: now },
    ];

    return {
      day,
      reward,
      balance: {
        coins: Number(updatedPlayer.coins),
        rau: Number(updatedPlayer.rau),
        gachaTickets: updatedPlayer.gacha_tickets,
      },
      grantedItems,
      dailyLogin: buildStateFn(updatedClaims, now),
    };
  });
}

export function upsertAppConfig(key, value) {
  return prisma.app_config.upsert({
    where: { key },
    update: {
      value,
      updated_at: new Date(),
    },
    create: {
      key,
      value,
      updated_at: new Date(),
    },
  });
}

export function ensureOneTimeClaims(playerId, claimKeys) {
  if (!playerId || !Array.isArray(claimKeys) || claimKeys.length === 0) {
    return Promise.resolve({ count: 0 });
  }
  return prisma.player_one_time_claims.createMany({
    data: claimKeys.map((claim_key) => ({ player_id: playerId, claim_key })),
    skipDuplicates: true,
  });
}

export function findPublicProfileTarget(idOrCode) {
  const clean = String(idOrCode ?? "").trim();
  if (!clean) return Promise.resolve(null);
  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      clean,
    );
  const where = isUuid ? { id: clean } : { player_code: clean.toUpperCase() };

  return prisma.players.findUnique({
    where,
    include: {
      users: { select: { status: true } },
      player_characters: { orderBy: { character_id: "asc" } },
    },
  });
}

export function findFriendshipBetween(playerA, playerB) {
  if (!playerA || !playerB || playerA === playerB) {
    return Promise.resolve(null);
  }
  const [player_low, player_high] =
    playerA < playerB ? [playerA, playerB] : [playerB, playerA];
  return prisma.friendships.findUnique({
    where: {
      player_low_player_high: { player_low, player_high },
    },
  });
}

export function findRecentMatchesForPublicProfile(playerId, limit = 10) {
  return prisma.match_participants.findMany({
    where: {
      player_id: playerId,
      is_spectator: false,
      matches: { ended_at: { not: null } },
    },
    orderBy: { matches: { started_at: "desc" } },
    take: Math.min(20, Math.max(1, limit)),
    include: {
      matches: {
        include: {
          maps: { select: { id: true, name: true } },
          match_participants: {
            where: { is_spectator: false },
            include: {
              players: { select: { id: true, display_name: true } },
            },
          },
        },
      },
    },
  });
}
