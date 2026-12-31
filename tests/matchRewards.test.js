import test from "node:test";
import assert from "node:assert/strict";
import {
  FIRST_WIN_HERO_CANDIDATES,
  WIN_BONUS_ITEM_POOL,
  applyPartyFriendBonus,
  computeMatchOutcome,
  getVietnamDateKey,
} from "../src/services/matchService.js";

const SAMPLE_RANK_TIERS = [
  { tier: 0, min_rp: 0 },
  { tier: 1, min_rp: 100 },
  { tier: 2, min_rp: 300 },
];

const BASE_PLAYER = {
  level: 1,
  exp: 0,
  rank_points: 0,
  rank_tier: 0,
  highest_rank_tier: 0,
};

test("matchRewards: computeMatchOutcome grants Rau for wins in Bot, Normal, and Ranked", () => {
  const botWin = computeMatchOutcome({
    playType: "Bot",
    result: "win",
    player: BASE_PLAYER,
    rankTiers: SAMPLE_RANK_TIERS,
  });
  assert.equal(botWin.coinsDelta, 80);
  assert.equal(botWin.rauDelta, 3);
  assert.equal(botWin.expDelta, 90);

  const normalWin = computeMatchOutcome({
    playType: "Normal",
    result: "win",
    player: BASE_PLAYER,
    rankTiers: SAMPLE_RANK_TIERS,
  });
  assert.equal(normalWin.coinsDelta, 150);
  assert.equal(normalWin.rauDelta, 8);

  const rankedWin = computeMatchOutcome({
    playType: "Ranked",
    result: "win",
    player: BASE_PLAYER,
    rankTiers: SAMPLE_RANK_TIERS,
  });
  assert.equal(rankedWin.coinsDelta, 220);
  assert.equal(rankedWin.rauDelta, 15);
  assert.equal(rankedWin.rpDelta, 35);

  const customWin = computeMatchOutcome({
    playType: "Custom",
    result: "win",
    player: BASE_PLAYER,
    rankTiers: SAMPLE_RANK_TIERS,
  });
  assert.equal(customWin.coinsDelta, 0);
  assert.equal(customWin.rauDelta, 0);
});

test("matchRewards: first-win hero candidates and bonus items use valid catalog IDs", () => {
  assert.deepEqual(FIRST_WIN_HERO_CANDIDATES, [1, 2]);
  assert.ok(WIN_BONUS_ITEM_POOL.includes("item_tra_da"));
  assert.ok(WIN_BONUS_ITEM_POOL.includes("item_nuoc_mia"));
  assert.ok(WIN_BONUS_ITEM_POOL.includes("item_gio_hang"));
});

test("matchRewards: getVietnamDateKey shifts UTC to UTC+7 correctly", () => {
  // 2026-12-31T18:30:00Z -> 2027-01-01 01:30:00 VN
  const key = getVietnamDateKey(new Date("2026-12-31T18:30:00.000Z"));
  assert.equal(key, "2027-01-01");
});

test("matchRewards: applyPartyFriendBonus preserves rauDelta and boosts coins/exp", () => {
  const base = computeMatchOutcome({
    playType: "Normal",
    result: "win",
    player: BASE_PLAYER,
    rankTiers: SAMPLE_RANK_TIERS,
  });
  const boosted = applyPartyFriendBonus(base, true);
  assert.equal(boosted.partyBonusApplied, true);
  assert.equal(boosted.rauDelta, 8);
  assert.equal(boosted.coinsDelta, 180);
  assert.equal(boosted.expDelta, 184);
});
