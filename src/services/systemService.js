import * as systemRepo from "../repositories/systemRepository.js";
import {
  isGoogleBrowserOAuthEnabled,
  isGoogleIdTokenAuthEnabled,
} from "../utils/googleAuth.js";
import { getOrSetCache } from "../utils/memoryCache.js";

const BOOTSTRAP_CACHE_TTL_MS = 60 * 1000;

export async function getBootstrap() {
  const raw = await getOrSetCache("bootstrap:raw", BOOTSTRAP_CACHE_TTL_MS, () =>
    systemRepo.getBootstrapData(),
  );

  const config = Object.fromEntries(
    raw.configs.map((row) => [row.key, row.value]),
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
      maps: raw.maps.map((m) => ({
        id: m.id,
        name: m.name,
        allowInRanked: m.allow_in_ranked,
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
