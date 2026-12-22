import prisma from "../config/db.js";
import { ensureRequiredMaps } from "../utils/mapCatalog.js";

export async function getBootstrapData() {
  await ensureRequiredMaps().catch(() => {});
  const now = new Date();

  const [configs, characters, skins, items, maps, rankTiers, currentSeason] =
    await Promise.all([
      prisma.app_config.findMany(),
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
