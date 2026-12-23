import prisma from "../config/db.js";
import * as systemRepo from "../repositories/systemRepository.js";
import {
  broadcastToAll,
  getOnlineCount,
  sendToPlayer,
} from "../realtime/wsServer.js";
import {
  forceCloseBattleByMatchId,
  getActiveBattleRoomCount,
} from "../realtime/battleRoomManager.js";
import {
  isGoogleBrowserOAuthEnabled,
  isGoogleIdTokenAuthEnabled,
} from "../utils/googleAuth.js";
import { getOrSetCache } from "../utils/memoryCache.js";
import { getMapTeamModes, isMapVisibleInPublicBootstrap } from "../utils/mapCatalog.js";
import { AppError } from "../utils/appError.js";

const BOOTSTRAP_CACHE_TTL_MS = 60 * 1000;
const PRIVATE_CONFIG_KEYS = new Set([
  "giftcodes",
  "chat_abuse_reports",
  "system_broadcasts",
]);
const PRIVATE_CONFIG_PREFIXES = [
  "duo_affinity:",
  "player_privacy:",
  "player_avatar_frame:",
  "match_report:",
  "match_like:",
];

function isPublicBootstrapConfigKey(key) {
  if (!key || PRIVATE_CONFIG_KEYS.has(key)) return false;
  return !PRIVATE_CONFIG_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export async function getBootstrap() {
  const raw = await getOrSetCache("bootstrap:raw", BOOTSTRAP_CACHE_TTL_MS, () =>
    systemRepo.getBootstrapData(),
  );

  const config = Object.fromEntries(
    raw.configs
      .filter((row) => isPublicBootstrapConfigKey(row.key))
      .map((row) => [row.key, row.value]),
  );
  config.google_auth_enabled = isGoogleBrowserOAuthEnabled();
  config.google_id_token_enabled = isGoogleIdTokenAuthEnabled();

  return {
    serverTime: new Date().toISOString(),
    config,
    currentSeason: raw.currentSeason
      ? {
          id: raw.currentSeason.id,
          name: raw.currentSeason.name,
          startAt: raw.currentSeason.starts_at,
          endsAt: raw.currentSeason.ends_at,
        }
      : null,
    catalog: {
      characters: raw.characters.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        role: c.role,
        baseDamage: c.base_damage,
        baseHealth: c.base_health,
        baseDefense: c.base_defense,
        spawnCostRed: c.spawn_cost_red,
        spawnCostWhite: c.spawn_cost_white,
        cooldownMs: c.cooldown_ms,
        priceCoins: c.price_coins,
        priceRau: c.price_rau,
        isDefault: c.is_default,
      })),
      skins: raw.skins.map((s) => ({
        id: s.id,
        name: s.name,
        priceCoins: s.price_coins,
        priceRau: s.price_rau,
        isDefault: s.is_default,
      })),
      items: raw.items.map((i) => ({
        id: i.id,
        name: i.name,
        kind: i.kind,
        description: i.description,
        sortOrder: i.sort_order,
      })),
      maps: raw.maps
        .filter((m) => isMapVisibleInPublicBootstrap(m))
        .map((m) => ({
          id: m.id,
          name: m.name,
          allowInRanked: m.allow_in_ranked,
          ...getMapTeamModes(m.id),
          isComingSoon: m.is_coming_soon,
          sortOrder: m.sort_order,
        })),
      rankTiers: raw.rankTiers.map((r) => ({
        tier: r.tier,
        name: r.name,
        minRp: r.min_rp,
        rewardCoins: r.reward_coins,
        rewardRau: r.reward_rau,
        rewardGachaTickets: r.reward_gacha_tickets,
      })),
    },
  };
}

export function getOnlineStats() {
  return {
    onlineCount: getOnlineCount(),
    activeBattleRooms: getActiveBattleRoomCount(),
    serverTime: new Date().toISOString(),
  };
}

export async function dispatchAdminPlayerNotice(body = {}) {
  const playerId = String(body.playerId ?? "").trim();
  const title = String(body.title ?? "Thông báo hệ thống").trim().slice(0, 120);
  const content = String(body.body ?? body.message ?? "").trim().slice(0, 400);
  if (!playerId || !content) {
    throw new AppError("Thiếu playerId hoặc nội dung thông báo!", 400);
  }
  const payload = {
    id: `notice_${Date.now()}`,
    title,
    body: content,
    category: String(body.category ?? "system"),
    currency: body.currency ?? null,
    delta: body.delta ?? null,
    reason: body.reason ?? null,
    balance: body.balance ?? null,
    createdAt: new Date().toISOString(),
  };
  const wsDelivered = sendToPlayer(playerId, "admin_notice", payload);
  return {
    playerId,
    wsDelivered,
    pushDelivered: false,
    sentAt: payload.createdAt,
  };
}

export async function dispatchAdminBroadcast(body = {}) {
  const title = String(body.title ?? "").trim().slice(0, 120);
  const content = String(body.body ?? body.message ?? "").trim().slice(0, 500);
  const category = String(body.category ?? "event").trim();
  const topic = String(body.topic ?? "all_players").trim();
  if (!title || !content) {
    throw new AppError("Cần nhập đủ tiêu đề và nội dung thông báo!", 400);
  }
  const entry = {
    id: `bc_${Date.now()}`,
    title,
    body: content,
    category,
    topic,
    data: body.data && typeof body.data === "object" ? body.data : {},
    createdAt: new Date().toISOString(),
  };

  const wsDeliveredCount = broadcastToAll("admin_notice", entry);

  // Lưu lịch sử 25 thông báo toàn server gần nhất vào app_config để người chơi offline có thể tra lại
  try {
    const existing = await prisma.app_config.findUnique({
      where: { key: "system_broadcasts" },
    });
    const list = Array.isArray(existing?.value) ? existing.value : [];
    const nextList = [entry, ...list].slice(0, 25);
    await prisma.app_config.upsert({
      where: { key: "system_broadcasts" },
      update: { value: nextList, updated_at: new Date() },
      create: {
        key: "system_broadcasts",
        value: nextList,
        updated_at: new Date(),
      },
    });
  } catch {
    // Không chặn broadcast realtime nếu ghi lịch sử gặp lỗi phụ
  }

  return {
    broadcastId: entry.id,
    wsDeliveredCount,
    topic,
    sentAt: entry.createdAt,
  };
}

export function forceCloseActiveMatch(matchId, reason) {
  return forceCloseBattleByMatchId(matchId, reason);
}
