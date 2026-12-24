import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DUO_SYNERGY_MMR_OFFSET,
  RematchHistoryTracker,
  DodgePenaltyTracker,
  computePlayerMmr,
  computeTicketMmr,
  computeAllowedMmrSpread,
  findBestMatchInQueue,
} from "../src/realtime/matchmakingEngine.js";

function soloTicket(id, mmr, joinedAt, priority = false) {
  return {
    ticketId: `t_${id}`,
    playType: "Ranked",
    teamMode: "2v2",
    mapId: "map_2v2_cho_phien",
    partyRoomCode: null,
    members: [{ player: { id, level: 15, rankPoints: mmr, rankTier: 0 } }],
    size: 1,
    mmr,
    joinedAt,
    priority,
  };
}

function duoTicket(id1, id2, mmr, joinedAt, priority = false) {
  return {
    ticketId: `t_${id1}_${id2}`,
    playType: "Ranked",
    teamMode: "2v2",
    mapId: "map_2v2_cho_phien",
    partyRoomCode: `ROOM_${id1}`,
    members: [
      { player: { id: id1, level: 15, rankPoints: mmr, rankTier: 0 } },
      { player: { id: id2, level: 15, rankPoints: mmr, rankTier: 0 } },
    ],
    size: 2,
    mmr,
    joinedAt,
    priority,
  };
}

describe("matchmakingEngine MMR & expanding spread", () => {
  it("computes Ranked/Normal MMR and adds Duo synergy offset", () => {
    const p1 = { rankPoints: 1000, rankTier: 2, level: 10 };
    const p2 = { rankPoints: 1200, rankTier: 2, level: 10 };

    assert.equal(computePlayerMmr(p1, "Ranked"), 1240);
    assert.equal(computePlayerMmr(p1, "Normal"), 900);
    assert.equal(
      computeTicketMmr([{ player: p1 }, { player: p2 }], "Ranked"),
      1340 + DUO_SYNERGY_MMR_OFFSET,
    );
  });

  it("expands allowed MMR spread over wait duration to prevent starvation", () => {
    assert.equal(computeAllowedMmrSpread(0, "Ranked"), 160);
    assert.equal(computeAllowedMmrSpread(20, "Ranked"), 360);
    assert.equal(computeAllowedMmrSpread(45, "Ranked"), 700);
    assert.equal(computeAllowedMmrSpread(65, "Ranked"), Infinity);
  });
});

describe("matchmakingEngine 2v2 bin-packing & balancing", () => {
  it("balances 4 solos optimally as (Top1 + Top4) vs (Top2 + Top3)", () => {
    const now = 100_000;
    const queue = [
      soloTicket("a", 1000, now - 5000),
      soloTicket("b", 1050, now - 4000),
      soloTicket("c", 1100, now - 3000),
      soloTicket("d", 1150, now - 2000),
    ];

    const match = findBestMatchInQueue(queue, { teamMode: "2v2", playType: "Ranked", nowMs: now });
    assert.ok(match);
    assert.equal(match.composition, "2v2_solos");
    assert.equal(match.mmrDiff, 0);

    const t1 = match.team1Members.map((m) => m.player.id).sort();
    const t2 = match.team2Members.map((m) => m.player.id).sort();
    assert.deepEqual([t1, t2].sort(), [["a", "d"], ["b", "c"]].sort());
  });

  it("matches Duo + 2 Solos while keeping Duo locked on the same team", () => {
    const now = 100_000;
    const queue = [
      duoTicket("p1", "p2", 1200, now - 6000),
      soloTicket("s1", 1180, now - 5000),
      soloTicket("s2", 1220, now - 4000),
    ];

    const match = findBestMatchInQueue(queue, { teamMode: "2v2", playType: "Ranked", nowMs: now });
    assert.ok(match);
    assert.equal(match.composition, "2v2_duo_vs_solos");
    const t1 = match.team1Members.map((m) => m.player.id).sort();
    const t2 = match.team2Members.map((m) => m.player.id).sort();
    assert.deepEqual(t1, ["p1", "p2"]);
    assert.deepEqual(t2, ["s1", "s2"]);
  });

  it("prefers Duo vs Duo over Duo vs 2 Solos when both fit within MMR spread", () => {
    const now = 100_000;
    const queue = [
      duoTicket("a1", "a2", 1200, now - 5000),
      soloTicket("s1", 1200, now - 4000),
      soloTicket("s2", 1200, now - 3500),
      duoTicket("b1", "b2", 1210, now - 3000),
    ];

    const match = findBestMatchInQueue(queue, { teamMode: "2v2", playType: "Ranked", nowMs: now });
    assert.ok(match);
    assert.equal(match.composition, "2v2_duo_vs_duo");
    assert.deepEqual(match.team1Members.map((m) => m.player.id).sort(), ["a1", "a2"]);
    assert.deepEqual(match.team2Members.map((m) => m.player.id).sort(), ["b1", "b2"]);
  });

  it("respects priority re-queue flag ahead of earlier non-priority tickets", () => {
    const now = 100_000;
    const queue = [
      soloTicket("old1", 1000, now - 10_000, false),
      soloTicket("old2", 1000, now - 9_000, false),
      soloTicket("old3", 1000, now - 8_000, false),
      soloTicket("old4", 1000, now - 7_000, false),
      soloTicket("prio", 1000, now - 1_000, true),
    ];

    const match = findBestMatchInQueue(queue, { teamMode: "2v2", playType: "Ranked", nowMs: now });
    assert.ok(match);
    const allIds = [
      ...match.team1Members.map((m) => m.player.id),
      ...match.team2Members.map((m) => m.player.id),
    ];
    assert.ok(allIds.includes("prio"));
  });

  it("holds wide MMR gap at 0s then matches once wait window expands", () => {
    const now = 200_000;
    const queue = [
      soloTicket("low", 1000, now - 2_000),
      soloTicket("high", 1500, now - 2_000),
    ];

    assert.equal(
      findBestMatchInQueue(queue, { teamMode: "1v1", playType: "Ranked", nowMs: now }),
      null,
    );

    const agedQueue = [
      soloTicket("low", 1000, now - 40_000),
      soloTicket("high", 1500, now - 40_000),
    ];
    const match = findBestMatchInQueue(agedQueue, { teamMode: "1v1", playType: "Ranked", nowMs: now });
    assert.ok(match);
  });
});

describe("RematchHistoryTracker & DodgePenaltyTracker", () => {
  it("avoids recent rematches under 35s and relaxes after 35s", () => {
    const now = 300_000;
    const tracker = new RematchHistoryTracker();
    tracker.recordMatch(["a"], ["b"], now);

    const freshQueue = [
      soloTicket("a", 1000, now + 5_000),
      soloTicket("b", 1000, now + 5_000),
    ];
    assert.equal(
      findBestMatchInQueue(freshQueue, {
        teamMode: "1v1",
        playType: "Ranked",
        nowMs: now + 10_000,
        recentOpponentsMap: tracker,
      }),
      null,
    );

    const relaxed = findBestMatchInQueue(freshQueue, {
      teamMode: "1v1",
      playType: "Ranked",
      nowMs: now + 45_000,
      recentOpponentsMap: tracker,
    });
    assert.ok(relaxed);
    assert.equal(relaxed.rematchPairs, 1);
  });

  it("escalates dodge penalty 30s -> 90s -> 300s and clears after expiry", () => {
    const now = 500_000;
    const tracker = new DodgePenaltyTracker();

    const d1 = tracker.recordDodge("u1", now);
    assert.equal(d1.penaltySeconds, 30);
    assert.equal(tracker.getRemainingPenaltySeconds("u1", now + 10_000), 20);
    assert.equal(tracker.getRemainingPenaltySeconds("u1", now + 31_000), 0);

    const d2 = tracker.recordDodge("u1", now + 60_000);
    assert.equal(d2.penaltySeconds, 90);

    const d3 = tracker.recordDodge("u1", now + 180_000);
    assert.equal(d3.penaltySeconds, 300);
    assert.equal(tracker.getRemainingPenaltySeconds("u1", now + 481_000), 0);
  });
});
