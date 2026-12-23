import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AFFINITY_LIKE_DELTA,
  AFFINITY_MATCH_2V2_DELTA,
  COUPLE_FRAME_MILESTONES,
  computeAffinityLevel,
  getUnlockedCoupleFrames,
  normalizeAffinityPairKey,
  addPairAffinity,
  likeMatchPlayer,
  getPairAffinitiesForPlayer,
} from "../src/services/affinityService.js";

function createMockDb(initialMatches = []) {
  const appConfigStore = new Map();
  const claimsStore = new Set();
  const matchesStore = new Map();
  for (const m of initialMatches) {
    matchesStore.set(m.id, m);
  }

  const tx = {
    matches: {
      async findUnique({ where }) {
        const row = matchesStore.get(where.id);
        if (!row) return null;
        return {
          ...row,
          match_participants: (row.match_participants ?? []).filter(
            (p) => !p.is_spectator,
          ),
        };
      },
    },
    app_config: {
      async findUnique({ where }) {
        return appConfigStore.get(where.key) ?? null;
      },
      async findMany({ where }) {
        const keys = where?.key?.in ?? [];
        return keys
          .filter((k) => appConfigStore.has(k))
          .map((k) => appConfigStore.get(k));
      },
      async upsert({ where, update, create }) {
        const existing = appConfigStore.get(where.key);
        const row = existing
          ? { key: where.key, ...existing, ...update }
          : { key: where.key, ...create };
        appConfigStore.set(where.key, row);
        return row;
      },
    },
    player_one_time_claims: {
      async createMany({ data, skipDuplicates }) {
        let count = 0;
        for (const item of data) {
          const composite = `${item.player_id}::${item.claim_key}`;
          if (claimsStore.has(composite)) {
            if (!skipDuplicates) {
              throw new Error("Duplicate claim");
            }
            continue;
          }
          claimsStore.add(composite);
          count += 1;
        }
        return { count };
      },
    },
  };

  return {
    appConfigStore,
    claimsStore,
    ...tx,
    async $transaction(fn) {
      return fn(tx);
    },
  };
}

describe("affinity constants & pure helpers", () => {
  it("exports expected constants", () => {
    assert.equal(AFFINITY_LIKE_DELTA, 5);
    assert.equal(AFFINITY_MATCH_2V2_DELTA, 10);
    assert.deepEqual(COUPLE_FRAME_MILESTONES, [
      { frameIndex: 15, points: 50, claimKey: "avatar_frame_unlock:15" },
      { frameIndex: 16, points: 150, claimKey: "avatar_frame_unlock:16" },
    ]);
  });

  it("computeAffinityLevel handles boundaries accurately", () => {
    assert.equal(computeAffinityLevel(-10), 0);
    assert.equal(computeAffinityLevel(0), 0);
    assert.equal(computeAffinityLevel(49), 0);
    assert.equal(computeAffinityLevel(50), 1);
    assert.equal(computeAffinityLevel(149), 1);
    assert.equal(computeAffinityLevel(150), 2);
    assert.equal(computeAffinityLevel(999), 2);
    assert.equal(computeAffinityLevel(NaN), 0);
  });

  it("getUnlockedCoupleFrames returns unlocked frame indices at thresholds", () => {
    assert.deepEqual(getUnlockedCoupleFrames(0), []);
    assert.deepEqual(getUnlockedCoupleFrames(49), []);
    assert.deepEqual(getUnlockedCoupleFrames(50), [15]);
    assert.deepEqual(getUnlockedCoupleFrames(149), [15]);
    assert.deepEqual(getUnlockedCoupleFrames(150), [15, 16]);
    assert.deepEqual(getUnlockedCoupleFrames(300), [15, 16]);
  });

  it("normalizeAffinityPairKey is order-independent and lowercase", () => {
    const a = "B2222222-2222-4222-8222-222222222222";
    const b = "a1111111-1111-4111-8111-111111111111";
    const k1 = normalizeAffinityPairKey(a, b);
    const k2 = normalizeAffinityPairKey(b, a);
    assert.equal(k1, k2);
    assert.equal(k1, `duo_affinity:${b.toLowerCase()}:${a.toLowerCase()}`);
  });
});

describe("addPairAffinity & couple frame unlock milestones", () => {
  const pA = "11111111-1111-4111-8111-111111111111";
  const pB = "22222222-2222-4222-8222-222222222222";

  it("accumulates points, likes, matches and unlocks frames 15 & 16 for both players", async () => {
    const db = createMockDb();

    const r1 = await addPairAffinity({
      playerA: pA,
      playerB: pB,
      pointsDelta: 45,
      matchesDelta: 4,
      tx: db,
    });
    assert.deepEqual(r1, {
      affinityPoints: 45,
      affinityLevel: 0,
      newlyUnlockedFrameIndices: [],
    });
    assert.equal(db.claimsStore.size, 0);

    const r2 = await addPairAffinity({
      playerA: pA,
      playerB: pB,
      pointsDelta: 10,
      matchesDelta: 1,
      tx: db,
    });
    assert.deepEqual(r2, {
      affinityPoints: 55,
      affinityLevel: 1,
      newlyUnlockedFrameIndices: [15],
    });
    assert.equal(db.claimsStore.has(`${pA}::avatar_frame_unlock:15`), true);
    assert.equal(db.claimsStore.has(`${pB}::avatar_frame_unlock:15`), true);

    const r3 = await addPairAffinity({
      playerA: pB,
      playerB: pA,
      pointsDelta: 95,
      likesDelta: 1,
      tx: db,
    });
    assert.deepEqual(r3, {
      affinityPoints: 150,
      affinityLevel: 2,
      newlyUnlockedFrameIndices: [16],
    });
    assert.equal(db.claimsStore.has(`${pA}::avatar_frame_unlock:16`), true);
    assert.equal(db.claimsStore.has(`${pB}::avatar_frame_unlock:16`), true);

    const stored = db.appConfigStore.get(normalizeAffinityPairKey(pA, pB));
    assert.deepEqual(stored.value, {
      points: 150,
      likesCount: 1,
      matchesTogether: 5,
    });
  });
});

describe("likeMatchPlayer", () => {
  const matchId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const pA = "11111111-1111-4111-8111-111111111111";
  const pB = "22222222-2222-4222-8222-222222222222";

  it("rejects self-like with 400 AppError", async () => {
    const db = createMockDb();
    await assert.rejects(
      () =>
        likeMatchPlayer({
          matchId,
          likerId: pA,
          targetPlayerId: pA.toUpperCase(),
          db,
        }),
      (err) => err?.statusCode === 400,
    );
  });

  it("adds +5 affinity on first like and blocks duplicate likes in the same match", async () => {
    const db = createMockDb([
      {
        id: matchId,
        ended_at: new Date(),
        match_participants: [
          { player_id: pA, is_spectator: false },
          { player_id: pB, is_spectator: false },
        ],
      },
    ]);

    const first = await likeMatchPlayer({
      matchId,
      likerId: pA,
      targetPlayerId: pB,
      db,
    });
    assert.equal(first.alreadyLiked, false);
    assert.equal(first.affinityDelta, 5);
    assert.equal(first.affinityPoints, 5);
    assert.equal(first.affinityLevel, 0);
    assert.deepEqual(first.newlyUnlockedFrameIndices, []);
    assert.equal(
      db.claimsStore.has(`${pA}::match_like:${matchId}:${pB}`),
      true,
    );

    const duplicate = await likeMatchPlayer({
      matchId: matchId.toUpperCase(),
      likerId: pA,
      targetPlayerId: pB.toUpperCase(),
      db,
    });
    assert.equal(duplicate.alreadyLiked, true);
    assert.equal(duplicate.affinityDelta, 0);
    assert.equal(duplicate.affinityPoints, 5);
    assert.equal(duplicate.affinityLevel, 0);
    assert.deepEqual(duplicate.newlyUnlockedFrameIndices, []);

    // Reverse like from pB -> pA in the same match is allowed and stacks to +10
    const reverse = await likeMatchPlayer({
      matchId,
      likerId: pB,
      targetPlayerId: pA,
      db,
    });
    assert.equal(reverse.alreadyLiked, false);
    assert.equal(reverse.affinityDelta, 5);
    assert.equal(reverse.affinityPoints, 10);
  });

  it("rejects non-existent match (404), unfinished match (400), and non-participants (403)", async () => {
    const ongoingId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const pOutsider = "33333333-3333-4333-8333-333333333333";
    const db = createMockDb([
      {
        id: matchId,
        ended_at: new Date(),
        match_participants: [
          { player_id: pA, is_spectator: false },
          { player_id: pB, is_spectator: false },
        ],
      },
      {
        id: ongoingId,
        ended_at: null,
        match_participants: [
          { player_id: pA, is_spectator: false },
          { player_id: pB, is_spectator: false },
        ],
      },
    ]);

    await assert.rejects(
      () =>
        likeMatchPlayer({
          matchId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          likerId: pA,
          targetPlayerId: pB,
          db,
        }),
      (err) => err?.statusCode === 404,
    );

    await assert.rejects(
      () =>
        likeMatchPlayer({
          matchId: ongoingId,
          likerId: pA,
          targetPlayerId: pB,
          db,
        }),
      (err) => err?.statusCode === 400,
    );

    await assert.rejects(
      () =>
        likeMatchPlayer({
          matchId,
          likerId: pOutsider,
          targetPlayerId: pB,
          db,
        }),
      (err) => err?.statusCode === 403,
    );

    await assert.rejects(
      () =>
        likeMatchPlayer({
          matchId,
          likerId: pA,
          targetPlayerId: pOutsider,
          db,
        }),
      (err) => err?.statusCode === 403,
    );
  });

  it("getPairAffinitiesForPlayer returns Map with defaults for missing pairs", async () => {
    const db = createMockDb();
    const pC = "33333333-3333-4333-8333-333333333333";

    await addPairAffinity({
      playerA: pA,
      playerB: pB,
      pointsDelta: 60,
      tx: db,
    });

    const map = await getPairAffinitiesForPlayer(pA, [pB, pC], db);
    assert.deepEqual(map.get(pB), { affinityPoints: 60, affinityLevel: 1 });
    assert.deepEqual(map.get(pC), { affinityPoints: 0, affinityLevel: 0 });
  });
});
