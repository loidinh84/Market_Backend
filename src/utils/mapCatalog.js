import prisma from "../config/db.js";
import { invalidateCache } from "./memoryCache.js";

export const DEFAULT_1V1_MAP_ID = "map_cho_dau_moi";
export const DEFAULT_2V2_MAP_ID = "map_2v2_cho_phien";

export const MAPS_2V2_ONLY_IDS = new Set(["map_2v2_cho_phien"]);

// Các map mẫu trùng scene đã được gom gọn; không hiển thị trong danh sách chơi trừ khi được kích hoạt lại
export const DEPRECATED_MAP_IDS = new Set([
  "map_cho_ben_thanh",
  "map_cho_noi_cai_rang",
  "map_pho_co_hoi_an",
  "map_cho_dong_xuan",
  "map_cho_dem_da_lat",
]);

export function isMapVisibleInPublicBootstrap(mapRow) {
  if (!mapRow?.id) return false;
  if (DEPRECATED_MAP_IDS.has(mapRow.id)) return false;
  return true;
}

export const REQUIRED_MAPS = [
  {
    id: "map_2v2_cho_phien",
    name: "Ngã Tư Chợ Phiên",
    allow_in_ranked: true,
    is_coming_soon: false,
    sort_order: 100,
  },
];

export function getMapTeamModes(mapId) {
  const id = String(mapId ?? "").trim();
  if (id === "map_sap_ra_mat") {
    return { allowIn1v1: true, allowIn2v2: true };
  }
  if (MAPS_2V2_ONLY_IDS.has(id)) {
    return { allowIn1v1: false, allowIn2v2: true };
  }
  return { allowIn1v1: true, allowIn2v2: false };
}

export function isMapAllowedForTeamMode(mapId, teamMode) {
  const mode = String(teamMode ?? "1v1").trim().toLowerCase();
  const { allowIn1v1, allowIn2v2 } = getMapTeamModes(mapId);
  return mode === "2v2" ? allowIn2v2 : allowIn1v1;
}

export function getDefaultMapForTeamMode(teamMode) {
  const mode = String(teamMode ?? "1v1").trim().toLowerCase();
  return mode === "2v2" ? DEFAULT_2V2_MAP_ID : DEFAULT_1V1_MAP_ID;
}

export function normalizeMapIdForTeamMode(mapId, teamMode) {
  const clean = typeof mapId === "string" ? mapId.trim() : "";
  if (
    clean &&
    clean !== "map_sap_ra_mat" &&
    !DEPRECATED_MAP_IDS.has(clean) &&
    isMapAllowedForTeamMode(clean, teamMode)
  ) {
    return clean;
  }
  return getDefaultMapForTeamMode(teamMode);
}

let ensureMapsPromise = null;

export async function ensureRequiredMaps(db = prisma) {
  if (!db?.maps?.upsert) return;
  if (db === prisma && ensureMapsPromise) {
    return ensureMapsPromise;
  }

  const run = (async () => {
    for (const m of REQUIRED_MAPS) {
      await db.maps.upsert({
        where: { id: m.id },
        update: {
          name: m.name,
          allow_in_ranked: m.allow_in_ranked,
          is_coming_soon: m.is_coming_soon,
          sort_order: m.sort_order,
        },
        create: m,
      });
    }
    invalidateCache("bootstrap:raw");
  })();

  if (db === prisma) {
    ensureMapsPromise = run.catch((err) => {
      ensureMapsPromise = null;
      throw err;
    });
    return ensureMapsPromise;
  }

  return run;
}
