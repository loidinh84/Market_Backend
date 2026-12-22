import test from "node:test";
import assert from "node:assert/strict";
import { computeUnlockedSquadSlots } from "../src/services/playerService.js";

test("computeUnlockedSquadSlots unlocks defaults for new players", () => {
  const res = computeUnlockedSquadSlots({
    level: 2,
    totalWins: 1,
    rankTier: 0,
    highestRankTier: 0,
    ownedCharsCount: 2,
    claimKeys: new Set(),
  });
  assert.equal(res.unlockedCharSlots, 3);
  assert.equal(res.unlockedItemSlots, 3);
  assert.equal(res.charSlot4Unlocked, false);
  assert.equal(res.charSlot5Unlocked, false);
  assert.equal(res.itemSlot4Unlocked, false);
  assert.deepEqual(res.newClaimKeys, []);
});

test("computeUnlockedSquadSlots unlocks slot 4, slot 5, and item 4 on thresholds", () => {
  const res = computeUnlockedSquadSlots({
    level: 15,
    totalWins: 10,
    rankTier: 1,
    highestRankTier: 3,
    ownedCharsCount: 4,
    claimKeys: new Set(),
  });
  assert.equal(res.unlockedCharSlots, 5);
  assert.equal(res.unlockedItemSlots, 4);
  assert.equal(res.charSlot4Unlocked, true);
  assert.equal(res.charSlot5Unlocked, true);
  assert.equal(res.itemSlot4Unlocked, true);
  assert.deepEqual(res.newClaimKeys, [
    "squad_char_slot_4",
    "squad_char_slot_5",
    "squad_item_slot_4",
  ]);
});

test("computeUnlockedSquadSlots preserves previously claimed slots even if stats lower", () => {
  const res = computeUnlockedSquadSlots({
    level: 1,
    totalWins: 0,
    rankTier: 0,
    highestRankTier: 0,
    ownedCharsCount: 1,
    claimKeys: new Set(["squad_char_slot_4", "squad_item_slot_4"]),
  });
  assert.equal(res.unlockedCharSlots, 4);
  assert.equal(res.unlockedItemSlots, 4);
  assert.deepEqual(res.newClaimKeys, []);
});
