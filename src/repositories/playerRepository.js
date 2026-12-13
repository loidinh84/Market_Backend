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
