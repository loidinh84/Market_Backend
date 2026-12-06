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
