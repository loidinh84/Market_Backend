import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getMapTeamModes,
  isMapAllowedForTeamMode,
  normalizeMapIdForTeamMode,
  getDefaultMapForTeamMode,
} from "../src/utils/mapCatalog.js";

test("1v1 maps are not allowed in 2v2 and vice versa", () => {
  assert.equal(isMapAllowedForTeamMode("map_cho_dau_moi", "1v1"), true);
  assert.equal(isMapAllowedForTeamMode("map_cho_dau_moi", "2v2"), false);
  assert.equal(isMapAllowedForTeamMode("map_2v2_cho_phien", "2v2"), true);
  assert.equal(isMapAllowedForTeamMode("map_2v2_cho_phien", "1v1"), false);
});

test("normalizeMapIdForTeamMode falls back to the mode default", () => {
  assert.equal(normalizeMapIdForTeamMode("map_cho_dau_moi", "2v2"), "map_2v2_cho_phien");
  assert.equal(normalizeMapIdForTeamMode("map_2v2_cho_phien", "1v1"), "map_cho_dau_moi");
  assert.equal(normalizeMapIdForTeamMode("", "2v2"), "map_2v2_cho_phien");
  assert.equal(normalizeMapIdForTeamMode("map_sap_ra_mat", "1v1"), "map_cho_dau_moi");
  assert.equal(normalizeMapIdForTeamMode("map_nga_tu_thu_duc", "1v1"), "map_nga_tu_thu_duc");
});

test("team mode flags and defaults", () => {
  assert.deepEqual(getMapTeamModes("map_2v2_cho_phien"), { allowIn1v1: false, allowIn2v2: true });
  assert.equal(getDefaultMapForTeamMode("2v2"), "map_2v2_cho_phien");
  assert.equal(getDefaultMapForTeamMode("1v1"), "map_cho_dau_moi");
  assert.equal(normalizeMapIdForTeamMode("map_cho_noi_cai_rang", "1v1"), "map_cho_dau_moi");
  assert.equal(normalizeMapIdForTeamMode("map_pho_co_hoi_an", "2v2"), "map_2v2_cho_phien");
});
