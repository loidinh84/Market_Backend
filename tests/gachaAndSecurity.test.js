import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_GACHA_TICKET_PRICE,
  MIN_SAFE_GACHA_TICKET_PRICE,
  resolveEffectiveTicketPriceMap,
} from "../src/services/gachaService.js";
import { computeUnlockedSquadSlots } from "../src/services/playerService.js";
import { isTradableMarketItemId } from "../src/services/marketService.js";

test("gachaEconomy: ticket price floor blocks positive-EV infinite gold loop", () => {
  const fromStaleDb = resolveEffectiveTicketPriceMap({ coins: 100, rau: 10 });
  assert.equal(fromStaleDb.coins, MIN_SAFE_GACHA_TICKET_PRICE.coins);
  assert.equal(fromStaleDb.rau, MIN_SAFE_GACHA_TICKET_PRICE.rau);

  const fromDefault = resolveEffectiveTicketPriceMap(null);
  assert.equal(fromDefault.coins, DEFAULT_GACHA_TICKET_PRICE.coins);
  assert.equal(fromDefault.rau, DEFAULT_GACHA_TICKET_PRICE.rau);

  const fromHigherAdmin = resolveEffectiveTicketPriceMap({ coins: 400, rau: 30 });
  assert.equal(fromHigherAdmin.coins, 400);
  assert.equal(fromHigherAdmin.rau, 30);

  // Verify max liquid EV (even with duplicates & 50-pull pity) remains strictly below safe ticket cost
  const maxLiquidGoldEv = 0.30 * 150 + 0.13 * 400 + 0.05 * 275 + 0.02 * 1200 + (1200 / 50);
  assert.ok(
    maxLiquidGoldEv < fromStaleDb.coins,
    `Expected max liquid Gold EV (${maxLiquidGoldEv}) < min ticket price (${fromStaleDb.coins})`,
  );
});

test("squadSlots: unlocking slot 5 before slot 4 still grants 4 unlocked character slots", () => {
  const rankOnly = computeUnlockedSquadSlots({
    level: 10,
    totalWins: 5,
    rankTier: 3,
    highestRankTier: 3,
    ownedCharsCount: 2,
    claimKeys: new Set(),
  });
  assert.equal(rankOnly.charSlot4Unlocked, false);
  assert.equal(rankOnly.charSlot5Unlocked, true);
  assert.equal(rankOnly.unlockedCharSlots, 4);

  const bothUnlocked = computeUnlockedSquadSlots({
    level: 15,
    totalWins: 25,
    rankTier: 3,
    highestRankTier: 3,
    ownedCharsCount: 4,
    claimKeys: new Set(),
  });
  assert.equal(bothUnlocked.unlockedCharSlots, 5);
  assert.equal(bothUnlocked.unlockedItemSlots, 4);
});

test("marketService: gift bags are blocked from P2P Chợ Phiên trades", () => {
  assert.equal(isTradableMarketItemId("gift_tan_thu"), false);
  assert.equal(isTradableMarketItemId("gift_loc_cho"), false);
  assert.equal(isTradableMarketItemId("GIFT_SPECIAL"), false);
  assert.equal(isTradableMarketItemId("item_tra_da"), true);
  assert.equal(isTradableMarketItemId("item_nuoc_mia"), true);
});
