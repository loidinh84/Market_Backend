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
          email: true,
          password_hash: true,
          google_sub: true,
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

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_PRIVACY_SETTINGS = Object.freeze({
  publicProfile: true,
  showMatchHistory: true,
  showRankStats: true,
  showCharacters: true,
  allowFriendRequests: true,
});

export function normalizePrivacySettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    publicProfile:
      typeof src.publicProfile === "boolean" ? src.publicProfile : true,
    showMatchHistory:
      typeof src.showMatchHistory === "boolean" ? src.showMatchHistory : true,
    showRankStats:
      typeof src.showRankStats === "boolean" ? src.showRankStats : true,
    showCharacters:
      typeof src.showCharacters === "boolean" ? src.showCharacters : true,
    allowFriendRequests:
      typeof src.allowFriendRequests === "boolean"
        ? src.allowFriendRequests
        : true,
  };
}

let privacyTableEnsured = false;

async function ensurePrivacyTable() {
  if (privacyTableEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS player_privacy_settings (
      player_id UUID PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
      settings JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  privacyTableEnsured = true;
}

export async function getPlayerPrivacySettings(playerId) {
  try {
    await ensurePrivacyTable();
    const rows = await prisma.$queryRaw`
      SELECT settings
      FROM player_privacy_settings
      WHERE player_id = ${playerId}::uuid
      LIMIT 1
    `;
    if (!rows || rows.length === 0) {
      return { ...DEFAULT_PRIVACY_SETTINGS };
    }
    return normalizePrivacySettings(rows[0].settings);
  } catch (err) {
    console.error(
      "[Privacy] getPlayerPrivacySettings fallback:",
      err?.message || err,
    );
    return { ...DEFAULT_PRIVACY_SETTINGS };
  }
}

export async function upsertPlayerPrivacySettings(playerId, partial) {
  await ensurePrivacyTable();
  const current = await getPlayerPrivacySettings(playerId);
  const merged = normalizePrivacySettings({
    ...current,
    ...(partial && typeof partial === "object" ? partial : {}),
  });
  const jsonStr = JSON.stringify(merged);
  await prisma.$executeRaw`
    INSERT INTO player_privacy_settings (player_id, settings, updated_at)
    VALUES (${playerId}::uuid, ${jsonStr}::jsonb, NOW())
    ON CONFLICT (player_id)
    DO UPDATE SET settings = EXCLUDED.settings, updated_at = NOW()
  `;
  return merged;
}

let cosmeticsTableEnsured = false;

async function ensureCosmeticsTable() {
  if (cosmeticsTableEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS player_cosmetics (
      player_id UUID PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
      avatar_frame_index INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  cosmeticsTableEnsured = true;
}

export async function getPlayerAvatarFrameIndex(playerId) {
  try {
    await ensureCosmeticsTable();
    const rows = await prisma.$queryRaw`
      SELECT avatar_frame_index
      FROM player_cosmetics
      WHERE player_id = ${playerId}::uuid
      LIMIT 1
    `;
    if (!rows || rows.length === 0) return 0;
    const raw = Number(rows[0].avatar_frame_index ?? 0);
    return Number.isInteger(raw) && raw >= 0 && raw <= 50 ? raw : 0;
  } catch (err) {
    console.error(
      "[Cosmetics] getPlayerAvatarFrameIndex fallback:",
      err?.message || err,
    );
    return 0;
  }
}

export async function upsertPlayerAvatarFrameIndex(playerId, avatarFrameIndex) {
  await ensureCosmeticsTable();
  const clamped = Math.max(0, Math.min(50, Math.trunc(Number(avatarFrameIndex) || 0)));
  await prisma.$executeRaw`
    INSERT INTO player_cosmetics (player_id, avatar_frame_index, updated_at)
    VALUES (${playerId}::uuid, ${clamped}, NOW())
    ON CONFLICT (player_id)
    DO UPDATE SET avatar_frame_index = EXCLUDED.avatar_frame_index, updated_at = NOW()
  `;
  return clamped;
}

export function findPublicPlayerTarget(targetIdOrCode) {
  const clean = String(targetIdOrCode ?? "").trim();
  if (!clean) return Promise.resolve(null);

  const isUuid = UUID_REGEX.test(clean);
  const where = isUuid
    ? { id: clean }
    : { player_code: clean.replace(/^#/, "").toUpperCase() };

  return prisma.players.findFirst({
    where,
    select: {
      id: true,
      player_code: true,
      display_name: true,
      avatar_style_index: true,
      level: true,
      rank_tier: true,
      rank_points: true,
      highest_rank_tier: true,
      total_matches: true,
      total_wins: true,
      selected_character_id: true,
      equipped_skin_id: true,
      users: {
        select: {
          status: true,
        },
      },
      player_characters: {
        orderBy: { character_id: "asc" },
        select: {
          character_id: true,
          damage_level: true,
          health_level: true,
          defense_level: true,
        },
      },
    },
  });
}
