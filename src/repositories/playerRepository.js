import prisma from "../config/db.js";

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

export function findOneTimeClaimsByPlayer(playerId) {
  return prisma.player_one_time_claims.findMany({
    where: { player_id: playerId },
    orderBy: { claimed_at: "asc" },
  });
}

export async function setInitialDisplayNameInTx(playerId, newDisplayName) {
  return prisma.$transaction(async (tx) => {
    const alreadySet = await tx.player_one_time_claims.findUnique({
      where: {
        player_id_claim_key: {
          player_id: playerId,
          claim_key: "onboarding_name_set",
        },
      },
    });

    if (alreadySet) {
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

    await tx.player_one_time_claims.create({
      data: {
        player_id: playerId,
        claim_key: "onboarding_name_set",
      },
    });

    return {
      displayName: updated.display_name,
    };
  });
}

export async function claimDailyLoginRewardInTx(playerId, day, claimKey, reward) {
  const now = new Date();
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
      return null;
    }

    await tx.player_one_time_claims.create({
      data: {
        player_id: playerId,
        claim_key: claimKey,
        claimed_at: now,
      },
    });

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

    return {
      claimedAt: now,
      balance: {
        coins: Number(updatedPlayer.coins),
        rau: Number(updatedPlayer.rau),
        gachaTickets: updatedPlayer.gacha_tickets,
      },
      grantedItems,
    };
  });
}
