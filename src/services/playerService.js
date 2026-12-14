import { AppError } from "../utils/appError.js";
import * as playerRepo from "../repositories/playerRepository.js";
import { validateDisplayName } from "../utils/chatModeration.js";
import { syncOnlinePlayerProfile } from "../realtime/wsServer.js";

const RANK_REQUIRED_LEVEL = 10;

const DEFAULT_GIFTCODES = {
  CHOXUAN2026: { coins: 2000, rau: 0, gachaTickets: 0, active: true },
  TANTHU2026: { coins: 1000, rau: 50, gachaTickets: 0, active: true },
};

export async function getProfile(playerId) {
  const player = await playerRepo.findFullProfileById(playerId);

  if (!player || !player.users) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  if (player.users.status !== "active") {
    throw new AppError("Tài khoản đã bị khóa!", 403);
  }

  const prefs = player.player_match_preferences;

  return {
    user: {
      id: player.users.id,
      username: player.users.username,
      email: player.users.email ?? null,
      hasPassword: Boolean(player.users.password_hash),
      hasGoogleLinked: Boolean(player.users.google_sub),
      status: player.users.status,
      matchmakingPenaltyUntil: player.users.matchmaking_penalty_until,
    },
    profile: {
      id: player.id,
      playerCode: player.player_code,
      displayName: player.display_name,
      avatarStyleIndex: player.avatar_style_index,
      level: player.level,
      exp: player.exp,
      expToNextLevel: 500 + player.level * 125,
      coins: Number(player.coins),
      rau: Number(player.rau),
      gachaTickets: player.gacha_tickets,
      rankTier: player.rank_tier,
      rankPoints: player.rank_points,
      highestRankTier: player.highest_rank_tier,
      totalMatches: player.total_matches,
      totalWins: player.total_wins,
      selectedCharacterId: player.selected_character_id,
      equippedSkinId: player.equipped_skin_id,
    },
    characters: player.player_characters.map((c) => ({
      characterId: c.character_id,
      damageLevel: c.damage_level,
      healthLevel: c.health_level,
      defenseLevel: c.defense_level,
      unlockedAt: c.unlocked_at,
    })),

    unlockedSkinIds: player.player_skins.map((s) => s.skin_id),
    inventory: player.player_inventory.map((i) => ({
      itemId: i.item_id,
      quantity: i.quantity,
      lastReceivedAt: i.last_received_at,
    })),
    matchPreferences: prefs
      ? {
          playType: prefs.play_type,
          teamMode: prefs.team_mode,
          mapId: prefs.map_id,
          botDifficulty: prefs.bot_difficulty,
          customConfig: prefs.custom_config,
        }
      : null,

    oneTimeClaims: player.player_one_time_claims.map((c) => c.claim_key),
    seasonRewardClaims: player.season_reward_claims.map((c) => ({
      seasonId: c.season_id,
      tier: c.tier,
    })),
  };
}

export async function renamePlayer(playerId, newDisplayName) {
  const nameCheck = await validateDisplayName(newDisplayName);
  if (!nameCheck.ok) {
    throw new AppError(nameCheck.warningMessage, 400);
  }
  const cleanName = nameCheck.cleaned;

  const current = await playerRepo.findPlayerSummaryById(playerId);
  if (!current) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  if (current.display_name === cleanName) {
    throw new AppError("Tên mới trùng với tên hiện tại!", 400);
  }

  const result = await playerRepo.renamePlayerWithCard(playerId, cleanName);

  if (!result) {
    throw new AppError("Bạn không đủ thẻ đổi tên!", 400);
  }

  syncOnlinePlayerProfile(playerId, { displayName: result.displayName });
  return result;
}

export async function selectCharacter(playerId, characterId) {
  const owned = await playerRepo.findOwnedCharacter(playerId, characterId);

  if (!owned) {
    throw new AppError("Bạn chưa sở hữu nhân vật này!", 403);
  }

  const updated = await playerRepo.updateSelectedCharacter(
    playerId,
    characterId,
  );

  return { selectedCharacterId: updated.selected_character_id };
}

export async function updateMatchPreferences(playerId, prefs) {
  const [player, map] = await Promise.all([
    playerRepo.findPlayerSummaryById(playerId),
    playerRepo.findMapById(prefs.mapId),
  ]);

  if (!player) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  if (!map || map.is_coming_soon) {
    throw new AppError("Bản đồ sắp ra mắt, vui lòng chờ nhé!", 400);
  }

  if (prefs.playType === "Ranked") {
    if (player.level < RANK_REQUIRED_LEVEL) {
      throw new AppError("Chế độ xếp hạng yêu cầu level 10!", 403);
    }
    if (!map.allow_in_ranked) {
      throw new AppError("Bản đồ này chưa mở trong chế độ xếp hạng!", 400);
    }
  }

  const saved = await playerRepo.upsertMatchPreferences(playerId, prefs);

  return {
    playType: saved.play_type,
    teamMode: saved.team_mode,
    mapId: saved.map_id,
    botDifficulty: saved.bot_difficulty,
    customConfig: saved.custom_config,
  };
}

export async function equipSkin(playerId, skinId) {
  const owned = await playerRepo.findOwnedSkin(playerId, skinId);

  if (!owned) {
    throw new AppError("Bạn chưa sở hữu trang phục này!", 403);
  }

  const updated = await playerRepo.updateEquippedSkin(playerId, skinId);

  return { equippedSkinId: updated.equipped_skin_id };
}

export async function updateAvatar(playerId, avatarStyleIndex) {
  const updated = await playerRepo.updateAvatarStyleIndex(
    playerId,
    avatarStyleIndex,
  );
  syncOnlinePlayerProfile(playerId, {
    avatarStyleIndex: updated.avatar_style_index,
  });
  return { avatarStyleIndex: updated.avatar_style_index };
}

export async function redeemGiftcode(playerId, rawCode) {
  const code = String(rawCode ?? "").trim().toUpperCase();
  if (!code) {
    throw new AppError("Vui lòng nhập mã quà tặng!", 400);
  }

  const configRow = await playerRepo.findAppConfigByKey("giftcodes");
  const catalog =
    configRow?.value && typeof configRow.value === "object"
      ? { ...DEFAULT_GIFTCODES, ...configRow.value }
      : DEFAULT_GIFTCODES;

  const entry = catalog[code];
  if (!entry || entry.active === false) {
    throw new AppError("Mã quà tặng không hợp lệ hoặc đã hết hạn!", 404);
  }
  if (entry.expiresAt && new Date(entry.expiresAt).getTime() < Date.now()) {
    throw new AppError("Mã quà tặng đã hết hạn!", 400);
  }

  const coins = Number.isInteger(entry.coins) && entry.coins > 0 ? entry.coins : 0;
  const rau = Number.isInteger(entry.rau) && entry.rau > 0 ? entry.rau : 0;
  const gachaTickets =
    Number.isInteger(entry.gachaTickets) && entry.gachaTickets > 0
      ? entry.gachaTickets
      : 0;

  if (coins === 0 && rau === 0 && gachaTickets === 0) {
    throw new AppError("Mã quà tặng chưa có phần thưởng hợp lệ!", 400);
  }

  const result = await playerRepo.claimGiftcodeInTx({
    playerId,
    code,
    coins,
    rau,
    gachaTickets,
  });

  const parts = [];
  if (coins > 0) parts.push(`+${coins.toLocaleString("en-US")} Vàng`);
  if (rau > 0) parts.push(`+${rau.toLocaleString("en-US")} Rau`);
  if (gachaTickets > 0) parts.push(`+${gachaTickets} Vé quay`);

  return {
    ...result,
    message: `Nhận quà thành công: ${parts.join(" & ")}!`,
  };
}
