import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyPartyFriendBonus } from "../src/services/matchService.js";
import {
  VALID_ACTIONS,
  assignPlayerSlotIndices,
} from "../src/realtime/battleRoomManager.js";

describe("applyPartyFriendBonus", () => {
  it("applies +20% coins and +15% exp when isFriendDuo is true", () => {
    const baseOutcome = {
      coinsDelta: 150,
      rauDelta: 0,
      expDelta: 160,
      rpDelta: 35,
      nextLevel: 2,
      nextExp: 100,
      expToNextLevel: 750,
    };

    const boosted = applyPartyFriendBonus(baseOutcome, true);

    assert.equal(boosted.coinsDelta, 180);
    assert.equal(boosted.expDelta, 184);
    assert.equal(boosted.rpDelta, 35);
    assert.equal(boosted.partyBonusApplied, true);
    assert.equal(boosted.partyBonusCoins, 30);
    assert.equal(boosted.partyBonusExp, 24);
    assert.equal(boosted.nextLevel, 2);
    assert.equal(boosted.nextExp, 124);
  });

  it("rounds bonus coins/exp and updates level progression on overflow", () => {
    const baseOutcome = {
      coinsDelta: 50,
      expDelta: 35,
      nextLevel: 1,
      nextExp: 622,
      expToNextLevel: 625,
    };

    const boosted = applyPartyFriendBonus(baseOutcome, true);

    assert.equal(boosted.coinsDelta, Math.round(50 * 1.2));
    assert.equal(boosted.expDelta, Math.round(35 * 1.15));
    assert.equal(boosted.partyBonusApplied, true);
    assert.equal(boosted.partyBonusCoins, 10);
    assert.equal(boosted.partyBonusExp, 5);
    assert.equal(boosted.nextLevel, 2);
    assert.equal(boosted.nextExp, 2);
    assert.equal(boosted.expToNextLevel, 750);
  });

  it("does not apply bonus when isFriendDuo is false", () => {
    const baseOutcome = {
      coinsDelta: 150,
      expDelta: 160,
      rpDelta: 0,
    };

    const result = applyPartyFriendBonus(baseOutcome, false);

    assert.equal(result.coinsDelta, 150);
    assert.equal(result.expDelta, 160);
    assert.equal(result.partyBonusApplied, false);
    assert.equal(result.partyBonusCoins, 0);
    assert.equal(result.partyBonusExp, 0);
  });

  it("does not apply bonus when base rewards are 0 (e.g. Custom/left)", () => {
    const baseOutcome = {
      coinsDelta: 0,
      expDelta: 0,
      rpDelta: -35,
    };

    const result = applyPartyFriendBonus(baseOutcome, true);

    assert.equal(result.coinsDelta, 0);
    assert.equal(result.expDelta, 0);
    assert.equal(result.partyBonusApplied, false);
    assert.equal(result.partyBonusCoins, 0);
    assert.equal(result.partyBonusExp, 0);
  });
});

describe("assignPlayerSlotIndices", () => {
  it("assigns 0, 1 for team 1 and 2, 3 for team 2 in 2v2 regardless of input order", () => {
    const players = [
      { player: { id: "p1" }, team: 1 },
      { player: { id: "p3" }, team: 2 },
      { player: { id: "p2" }, team: 1 },
      { player: { id: "p4" }, team: 2 },
    ];

    const slotted = assignPlayerSlotIndices(players, "2v2");
    const byId = Object.fromEntries(slotted.map((m) => [m.player.id, m.slotIndex]));

    assert.deepEqual(byId, {
      p1: 0,
      p2: 1,
      p3: 2,
      p4: 3,
    });
  });

  it("assigns 0 for team 1 and 1 for team 2 in 1v1", () => {
    const players = [
      { player: { id: "p2" }, team: 2 },
      { player: { id: "p1" }, team: 1 },
    ];

    const slotted = assignPlayerSlotIndices(players, "1v1");
    const byId = Object.fromEntries(slotted.map((m) => [m.player.id, m.slotIndex]));

    assert.deepEqual(byId, {
      p1: 0,
      p2: 1,
    });
  });
});

describe("VALID_ACTIONS", () => {
  it("includes team_ping and sticker while preserving existing actions", () => {
    assert.equal(VALID_ACTIONS.has("team_ping"), true);
    assert.equal(VALID_ACTIONS.has("sticker"), true);
    assert.equal(VALID_ACTIONS.has("spawn_unit"), true);
    assert.equal(VALID_ACTIONS.has("state_sync"), true);
    assert.equal(VALID_ACTIONS.has("base_hp_sync"), true);
  });
});
