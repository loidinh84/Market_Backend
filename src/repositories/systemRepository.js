import prisma from "../config/db.js";
import { ensureRequiredMaps } from "../utils/mapCatalog.js";

export async function getBootstrapData() {
  await ensureRequiredMaps().catch(() => {});
  const now = new Date();

  const [configs, characters, skins, items, maps, rankTiers, currentSeason] =
    await Promise.all([
      prisma.app_config.findMany({
        where: {
          NOT: [
            {
              key: {
                in: ["giftcodes", "chat_abuse_reports", "system_broadcasts"],
              },
            },
            { key: { startsWith: "duo_affinity:" } },
            { key: { startsWith: "player_privacy:" } },
            { key: { startsWith: "player_avatar_frame:" } },
            { key: { startsWith: "match_report:" } },
            { key: { startsWith: "match_like:" } },
          ],
        },
      }),
      prisma.characters.findMany({
        orderBy: { id: "asc" },
      }),
      prisma.skins.findMany({
        orderBy: [{ is_default: "desc" }, { id: "asc" }],
      }),
      prisma.items.findMany({
        orderBy: [{ sort_order: "asc" }, { id: "asc" }],
      }),
      prisma.maps.findMany({
        orderBy: [{ sort_order: "asc" }, { id: "asc" }],
      }),
      prisma.rank_tiers.findMany({
        orderBy: { tier: "asc" },
      }),
      prisma.seasons.findFirst({
        where: {
          starts_at: { lte: now },
          ends_at: { gte: now },
        },
        orderBy: { id: "desc" },
      }),
    ]);

  return {
    configs,
    characters,
    skins,
    items,
    maps,
    rankTiers,
    currentSeason,
  };
}
