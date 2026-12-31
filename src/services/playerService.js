import { AppError } from "../utils/appError.js";
import * as playerRepo from "../repositories/playerRepository.js";
import * as friendRepo from "../repositories/friendRepository.js";
import * as matchRepo from "../repositories/matchRepository.js";
import { validateDisplayName } from "../utils/chatModeration.js";
import { isPlayerOnline, syncOnlinePlayerProfile } from "../realtime/wsServer.js";
import { notifyCustomRoomPlayerUpdated } from "../realtime/matchmakingManager.js";
import { isPlayerInBattle } from "../realtime/battleRoomManager.js";
import { getPairAffinitiesForPlayer } from "./affinityService.js";
import {
  MAPS_2V2_ONLY_IDS,
  ensureRequiredMaps,
  isMapAllowedForTeamMode,
} from "../utils/mapCatalog.js";

export function computeUnlockedSquadSlots({
  level = 1,
  totalWins = 0,
  rankTier = 0,
  highestRankTier = 0,
  ownedCharsCount = 1,
  claimKeys = new Set(),
}) {
  const bestRank = Math.max(Number(rankTier) || 0, Number(highestRankTier) || 0);
  const unlockChar4 =
    claimKeys.has("squad_char_slot_4") || level >= 15 || totalWins >= 10;
  const unlockChar5 =
    claimKeys.has("squad_char_slot_5") || bestRank >= 3 || totalWins >= 25;
  const unlockItem4 =
    claimKeys.has("squad_item_slot_4") || level >= 12 || ownedCharsCount >= 4;

  const newClaimKeys = [];
  if (unlockChar4 && !claimKeys.has("squad_char_slot_4"))
    newClaimKeys.push("squad_char_slot_4");
  if (unlockChar5 && !claimKeys.has("squad_char_slot_5"))
    newClaimKeys.push("squad_char_slot_5");
  if (unlockItem4 && !claimKeys.has("squad_item_slot_4"))
    newClaimKeys.push("squad_item_slot_4");

  const unlockedCharSlots =
    3 + (unlockChar4 ? 1 : 0) + (unlockChar5 ? 1 : 0);
  const unlockedItemSlots = unlockItem4 ? 4 : 3;

  return {
    unlockedCharSlots,
    unlockedItemSlots,
    charSlot4Unlocked: unlockChar4,
    charSlot5Unlocked: unlockChar5,
    itemSlot4Unlocked: unlockItem4,
    newClaimKeys,
  };
}

const RANK_REQUIRED_LEVEL = 10;
const DAILY_LOGIN_PREFIX = "daily_login_day_";
const DAILY_LOGIN_TOTAL_DAYS = 14;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

const DAILY_LOGIN_REWARDS = [
  { day: 1,  coins: 200,  rau: 0,   gachaTickets: 0, itemId: null,            itemAmount: 0 },
  { day: 2,  coins: 0,    rau: 0,   gachaTickets: 0, itemId: "item_tra_da",   itemAmount: 2 },
  { day: 3,  coins: 0,    rau: 30,  gachaTickets: 0, itemId: null,            itemAmount: 0 },
  { day: 4,  coins: 400,  rau: 0,   gachaTickets: 0, itemId: null,            itemAmount: 0 },
  { day: 5,  coins: 0,    rau: 0,   gachaTickets: 0, itemId: "item_nuoc_mia", itemAmount: 2 },
  { day: 6,  coins: 0,    rau: 0,   gachaTickets: 1, itemId: null,            itemAmount: 0 },
  { day: 7,  coins: 500,  rau: 0,   gachaTickets: 0, itemId: "gift_loc_cho",  itemAmount: 1 },
  { day: 8,  coins: 600,  rau: 0,   gachaTickets: 0, itemId: null,            itemAmount: 0 },
  { day: 9,  coins: 0,    rau: 60,  gachaTickets: 0, itemId: null,            itemAmount: 0 },
  { day: 10, coins: 0,    rau: 0,   gachaTickets: 0, itemId: "item_bua_x2",   itemAmount: 2 },
  { day: 11, coins: 900,  rau: 0,   gachaTickets: 0, itemId: null,            itemAmount: 0 },
  { day: 12, coins: 0,    rau: 0,   gachaTickets: 2, itemId: null,            itemAmount: 0 },
  { day: 13, coins: 0,    rau: 120, gachaTickets: 0, itemId: null,            itemAmount: 0 },
  { day: 14, coins: 2000, rau: 0,   gachaTickets: 3, itemId: "gift_loc_cho",  itemAmount: 2 },
];

function toVnDateKey(date) {
  const d = new Date(date.getTime() + VN_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function buildDailyLoginState(claims = [], now = new Date()) {
  const dailyClaims = claims.filter(
    (c) =>
      typeof c.claim_key === "string" &&
      c.claim_key.startsWith(DAILY_LOGIN_PREFIX),
  );
  const claimedDays = Math.min(DAILY_LOGIN_TOTAL_DAYS, dailyClaims.length);

  let latestClaimDate = null;
  for (const c of dailyClaims) {
    if (c.claimed_at) {
      const dt = new Date(c.claimed_at);
      if (!latestClaimDate || dt > latestClaimDate) {
        latestClaimDate = dt;
      }
    }
  }

  const todayKey = toVnDateKey(now);
  const lastClaimDateKey = latestClaimDate
    ? toVnDateKey(latestClaimDate)
    : null;
  const claimedToday = lastClaimDateKey === todayKey;
  const canClaimToday = claimedDays < DAILY_LOGIN_TOTAL_DAYS && !claimedToday;
  const nextDay =
    claimedDays < DAILY_LOGIN_TOTAL_DAYS
      ? claimedDays + 1
      : DAILY_LOGIN_TOTAL_DAYS;

  return {
    claimedDays,
    totalDays: DAILY_LOGIN_TOTAL_DAYS,
    canClaimToday,
    nextDay,
    lastClaimDate: lastClaimDateKey,
  };
}

const DEFAULT_GIFTCODES = {
  CHOXUAN2026: { coins: 2000, rau: 0, gachaTickets: 0, active: true },
  TANTHU2026: { coins: 1000, rau: 50, gachaTickets: 1, active: true },
  CHOMOI2026: { coins: 1500, rau: 30, gachaTickets: 1, active: true },
};

function normalizeGiftcodeRaw(rawCode) {
  return String(rawCode ?? "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, "")
    .replace(/^(?:mã\s*(?:quà(?:\s*tặng)?)?|gift\s*code|code)\s*[:=\-]?\s*/iu, "")
    .trim()
    .replace(/^["'`«»()\[\]{}]+|["'`«»()\[\]{}]+$/g, "")
    .replace(/\s+/g, "")
    .toUpperCase();
}

function compactGiftcodeKey(code) {
  return String(code ?? "").replace(/[\s\-_]+/g, "").toUpperCase();
}

export async function getProfile(playerId) {
  const [player, privacySettings, avatarFrameIndex] = await Promise.all([
    playerRepo.findFullProfileById(playerId),
    playerRepo.getPlayerPrivacySettings(playerId),
    playerRepo.getPlayerAvatarFrameIndex(playerId),
  ]);

  if (!player || !player.users) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  if (player.users.status !== "active") {
    throw new AppError("Tài khoản đã bị khóa!", 403);
  }

  const prefs = player.player_match_preferences;
  const claimKeysSet = new Set(
    player.player_one_time_claims.map((c) => c.claim_key),
  );
  const squadUnlock = computeUnlockedSquadSlots({
    level: player.level,
    totalWins: player.total_wins,
    rankTier: player.rank_tier,
    highestRankTier: player.highest_rank_tier,
    ownedCharsCount: player.player_characters.length,
    claimKeys: claimKeysSet,
  });
  if (squadUnlock.newClaimKeys.length > 0) {
    await playerRepo
      .ensureOneTimeClaims(playerId, squadUnlock.newClaimKeys)
      .catch(() => {});
    for (const k of squadUnlock.newClaimKeys) claimKeysSet.add(k);
  }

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
      avatarFrameIndex,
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

    oneTimeClaims: Array.from(claimKeysSet),
    unlockedCharSlots: squadUnlock.unlockedCharSlots,
    unlockedItemSlots: squadUnlock.unlockedItemSlots,
    privacySettings,
    needsInitialNameSetup:
      claimKeysSet.has("onboarding_name_pending") &&
      !claimKeysSet.has("onboarding_name_set"),
    dailyLogin: buildDailyLoginState(player.player_one_time_claims),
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
  notifyCustomRoomPlayerUpdated(playerId);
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

  syncOnlinePlayerProfile(playerId, {
    selectedCharacterId: updated.selected_character_id,
  });
  notifyCustomRoomPlayerUpdated(playerId);

  return { selectedCharacterId: updated.selected_character_id };
}

export async function updateMatchPreferences(playerId, prefs) {
  if (MAPS_2V2_ONLY_IDS.has(prefs.mapId)) {
    await ensureRequiredMaps().catch(() => {});
  }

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

  if (!isMapAllowedForTeamMode(prefs.mapId, prefs.teamMode)) {
    throw new AppError(
      prefs.teamMode === "2v2"
        ? "Bản đồ này chỉ dành cho chế độ 1v1, vui lòng chọn bản đồ 2v2!"
        : "Bản đồ này chỉ dành cho chế độ 2v2!",
      400,
    );
  }

  if (prefs.playType === "Ranked") {
    if (player.level < RANK_REQUIRED_LEVEL) {
      throw new AppError("Chế độ xếp hạng mở khóa từ Cấp 10!", 403);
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

export async function updateAvatar(
  playerId,
  avatarStyleIndex,
  avatarFrameIndex,
) {
  let finalStyleIndex = avatarStyleIndex;
  let finalFrameIndex = avatarFrameIndex;

  if (avatarStyleIndex !== undefined) {
    const updated = await playerRepo.updateAvatarStyleIndex(
      playerId,
      avatarStyleIndex,
    );
    finalStyleIndex = updated.avatar_style_index;
    syncOnlinePlayerProfile(playerId, {
      avatarStyleIndex: finalStyleIndex,
    });
  } else {
    const existing = await playerRepo.findFullProfileById(playerId);
    finalStyleIndex = existing?.avatar_style_index ?? 0;
  }

  if (avatarFrameIndex !== undefined) {
    const requestedFrame = Math.trunc(Number(avatarFrameIndex) || 0);
    if (requestedFrame > 8) {
      const fullProfile = await playerRepo.findFullProfileById(playerId);
      const claimKeys = new Set(
        (fullProfile?.player_one_time_claims ?? []).map((c) => c.claim_key),
      );
      if (!claimKeys.has(`avatar_frame_unlock:${requestedFrame}`)) {
        throw new AppError("Bạn chưa mở khóa khung ảnh đại diện này!", 403);
      }
    }
    finalFrameIndex = await playerRepo.upsertPlayerAvatarFrameIndex(
      playerId,
      requestedFrame,
    );
    syncOnlinePlayerProfile(playerId, {
      avatarFrameIndex: finalFrameIndex,
    });
  } else {
    finalFrameIndex = await playerRepo.getPlayerAvatarFrameIndex(playerId);
  }

  notifyCustomRoomPlayerUpdated(playerId);

  return {
    avatarStyleIndex: finalStyleIndex,
    avatarFrameIndex: finalFrameIndex,
  };
}

export async function redeemGiftcode(playerId, rawCode) {
  const cleanedCode = normalizeGiftcodeRaw(rawCode);
  if (!cleanedCode || cleanedCode.length < 2) {
    throw new AppError("Vui lòng nhập mã quà tặng hợp lệ!", 400);
  }

  const configRow = await playerRepo.findAppConfigByKey("giftcodes");
  const catalog =
    configRow?.value &&
    typeof configRow.value === "object" &&
    !Array.isArray(configRow.value)
      ? configRow.value
      : DEFAULT_GIFTCODES;

  // Tra cứu thông minh không phân biệt hoa/thường và bỏ qua khoảng trắng / dấu gạch ngang dư
  const targetCompact = compactGiftcodeKey(cleanedCode);
  let matchedCanonicalKey = null;
  let entry = null;

  for (const [key, val] of Object.entries(catalog)) {
    const upperKey = String(key).trim().toUpperCase();
    if (upperKey === cleanedCode) {
      matchedCanonicalKey = upperKey;
      entry = val;
      break;
    }
  }
  if (!entry) {
    for (const [key, val] of Object.entries(catalog)) {
      const upperKey = String(key).trim().toUpperCase();
      if (compactGiftcodeKey(upperKey) === targetCompact) {
        matchedCanonicalKey = upperKey;
        entry = val;
        break;
      }
    }
  }

  const code = matchedCanonicalKey || cleanedCode;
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

export async function setInitialName(playerId, newDisplayName) {
  const nameCheck = await validateDisplayName(newDisplayName);
  if (!nameCheck.ok) {
    throw new AppError(nameCheck.warningMessage, 400);
  }
  const cleanName = nameCheck.cleaned;

  const current = await playerRepo.findPlayerSummaryById(playerId);
  if (!current) {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  const result = await playerRepo.setInitialDisplayNameInTx(
    playerId,
    cleanName,
  );
  if (!result) {
    throw new AppError("Bạn đã hoàn tất đặt tên lần đầu rồi!", 400);
  }

  syncOnlinePlayerProfile(playerId, { displayName: result.displayName });
  return result;
}

export async function claimDailyLogin(playerId) {
  return playerRepo.claimDailyLoginRewardInTx({
    playerId,
    prefix: DAILY_LOGIN_PREFIX,
    totalDays: DAILY_LOGIN_TOTAL_DAYS,
    rewardsTable: DAILY_LOGIN_REWARDS,
    buildStateFn: buildDailyLoginState,
  });
}

export async function updatePrivacySettings(playerId, payload) {
  const updated = await playerRepo.upsertPlayerPrivacySettings(
    playerId,
    payload,
  );
  return { privacySettings: updated };
}

function mapPublicRelationship(row, viewerId, isSelf) {
  if (isSelf) return "self";
  if (!row || row.status === "rejected") return "none";
  if (row.status === "accepted") return "friend";
  if (row.status === "blocked") return "blocked";
  return row.requested_by === viewerId ? "pending_sent" : "pending_received";
}

export async function getPublicProfile(viewerId, targetIdOrCode) {
  const target = await playerRepo.findPublicPlayerTarget(targetIdOrCode);
  if (!target || !target.users || target.users.status !== "active") {
    throw new AppError("Không tìm thấy hồ sơ người chơi!", 404);
  }

  const isSelf = target.id === viewerId;
  const [privacy, friendship, affinityMap, avatarFrameIndex] = await Promise.all([
    playerRepo.getPlayerPrivacySettings(target.id),
    isSelf
      ? Promise.resolve(null)
      : friendRepo.findFriendshipPair(viewerId, target.id),
    isSelf
      ? Promise.resolve(new Map())
      : getPairAffinitiesForPlayer(viewerId, [target.id]).catch(() => new Map()),
    playerRepo.getPlayerAvatarFrameIndex(target.id),
  ]);

  const relationship = mapPublicRelationship(friendship, viewerId, isSelf);
  const isBlocked = relationship === "blocked";
  const affinity = affinityMap.get(target.id) ?? {
    affinityPoints: 0,
    affinityLevel: 0,
  };

  const canViewProfile = isSelf || (!isBlocked && privacy.publicProfile);
  const canViewRank =
    isSelf || (canViewProfile && privacy.showRankStats);
  const canViewCharacters =
    isSelf || (canViewProfile && privacy.showCharacters);
  const canViewHistory =
    isSelf || (canViewProfile && privacy.showMatchHistory);

  let recentMatches = [];
  if (canViewHistory) {
    const historyResult = await matchRepo.findPlayerMatchHistory({
      playerId: target.id,
      page: 1,
      limit: 8,
    });
    recentMatches = (historyResult.items ?? []).map((row) => {
      const startedAt = row.matches.started_at;
      const endedAt = row.matches.ended_at;
      const durationSeconds =
        startedAt && endedAt
          ? Math.max(
              1,
              Math.round(
                (new Date(endedAt).getTime() - new Date(startedAt).getTime()) /
                  1000,
              ),
            )
          : null;
      const opponents = (row.matches.match_participants ?? [])
        .filter((p) => p.team !== row.team)
        .map((p) => p.players?.display_name || "Người chơi");

      return {
        matchId: row.match_id,
        playType: row.matches.play_type,
        teamMode: row.matches.team_mode,
        mapId: row.matches.map_id,
        mapName: row.matches.maps?.name ?? row.matches.map_id,
        result: row.result ?? "lose",
        rpDelta: row.rp_delta ?? 0,
        durationSeconds,
        opponentName:
          opponents.length > 0
            ? opponents.join(", ")
            : row.matches.play_type === "Bot"
              ? "Đấu máy"
              : "Đối thủ",
        startedAt,
      };
    });
  }

  const online = isPlayerOnline(target.id);
  const totalMatches = Number(target.total_matches ?? 0);
  const totalWins = Number(target.total_wins ?? 0);

  return {
    id: target.id,
    playerCode: target.player_code,
    displayName: target.display_name,
    avatarStyleIndex: target.avatar_style_index,
    avatarFrameIndex,
    level: target.level,
    isOnline: online,
    isInMatch: online ? isPlayerInBattle(target.id) : false,
    isSelf,
    relationship,
    affinityPoints: affinity.affinityPoints,
    affinityLevel: affinity.affinityLevel,
    privacy: {
      isProfileHidden: !canViewProfile,
      isRankHidden: !canViewRank,
      isCharactersHidden: !canViewCharacters,
      isHistoryHidden: !canViewHistory,
      allowFriendRequests: !isBlocked && privacy.allowFriendRequests,
    },
    rank: canViewRank
      ? {
          rankTier: target.rank_tier,
          rankPoints: target.rank_points,
          highestRankTier: target.highest_rank_tier,
          totalMatches,
          totalWins,
          winRate:
            totalMatches > 0 ? Math.round((totalWins / totalMatches) * 100) : 0,
        }
      : null,
    selectedCharacterId: canViewCharacters
      ? target.selected_character_id
      : null,
    characters: canViewCharacters
      ? target.player_characters.map((c) => ({
          characterId: c.character_id,
          damageLevel: c.damage_level,
          healthLevel: c.health_level,
          defenseLevel: c.defense_level,
        }))
      : [],
    recentMatches,
  };
}
