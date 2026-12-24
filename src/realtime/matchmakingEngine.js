/**
 * MOBA-grade Matchmaking Engine (pure, deterministic, zero side effects).
 * Supports:
 * - MMR calculation for Normal & Ranked (with Duo premade synergy offset)
 * - Expanding MMR spread window by wait duration (prevents starvation)
 * - Optimal 2v2 party bin-packing: (2 vs 2), (2 vs 1+1), (1+1 vs 1+1 balanced)
 * - Priority re-queue ordering (priority DESC, joinedAt ASC)
 * - Rematch avoidance (hard avoid within 35s, soft penalty afterwards)
 * - Progressive queue-dodge penalty ladder (30s -> 90s -> 300s)
 */

export const DUO_SYNERGY_MMR_OFFSET = 45;
export const REMATCH_HARD_AVOID_SEC = 35;
export const REMATCH_SOFT_PENALTY = 220;
export const REMATCH_HISTORY_TTL_MS = 15 * 60 * 1000;
export const MAX_RECENT_MATCHES = 2;

export const DODGE_WINDOW_MS = 30 * 60 * 1000;
export const DODGE_PENALTY_LADDER_SEC = [30, 90, 300];

export function computePlayerMmr(player, playType = "Normal") {
  const rankPoints = Number.isFinite(Number(player?.rankPoints))
    ? Number(player.rankPoints)
    : 0;
  const rankTier = Number.isFinite(Number(player?.rankTier))
    ? Number(player.rankTier)
    : 0;
  const level = Number.isFinite(Number(player?.level))
    ? Math.max(1, Number(player.level))
    : 1;

  if (playType === "Ranked") {
    return Math.round(rankPoints + rankTier * 120);
  }
  return Math.round(rankPoints * 0.65 + level * 25);
}

export function computeTicketMmr(members, playType = "Normal") {
  if (!Array.isArray(members) || members.length === 0) return 0;
  let sum = 0;
  for (const m of members) {
    sum += computePlayerMmr(m?.player ?? m, playType);
  }
  const avg = Math.round(sum / members.length);
  return members.length === 2 ? avg + DUO_SYNERGY_MMR_OFFSET : avg;
}

export function computeAllowedMmrSpread(waitSeconds, playType = "Normal") {
  const w = Math.max(0, Number.isFinite(waitSeconds) ? waitSeconds : 0);
  const isRanked = playType === "Ranked";
  if (w < 15) return isRanked ? 160 : 240;
  if (w < 35) return isRanked ? 360 : 520;
  if (w < 60) return isRanked ? 700 : 1000;
  return Infinity;
}

export class RematchHistoryTracker {
  constructor({
    ttlMs = REMATCH_HISTORY_TTL_MS,
    maxRecentMatches = MAX_RECENT_MATCHES,
  } = {}) {
    this.ttlMs = ttlMs;
    this.maxRecentMatches = maxRecentMatches;
    this.history = new Map(); // playerId -> Array<{ opponentIds: string[], playedAt: number }>
  }

  _prune(playerId, nowMs) {
    const entries = this.history.get(playerId);
    if (!entries) return [];
    const alive = entries.filter((e) => nowMs - e.playedAt <= this.ttlMs);
    if (alive.length === 0) {
      this.history.delete(playerId);
      return [];
    }
    const trimmed = alive.slice(-this.maxRecentMatches);
    this.history.set(playerId, trimmed);
    return trimmed;
  }

  recordMatch(team1Ids, team2Ids, nowMs = Date.now()) {
    const t1 = (team1Ids || []).filter(Boolean);
    const t2 = (team2Ids || []).filter(Boolean);
    if (t1.length === 0 || t2.length === 0) return;

    const push = (id, oppIds) => {
      const list = this._prune(id, nowMs);
      list.push({ opponentIds: [...oppIds], playedAt: nowMs });
      this.history.set(id, list.slice(-this.maxRecentMatches));
    };

    for (const id of t1) push(id, t2);
    for (const id of t2) push(id, t1);
  }

  getRecentOpponents(playerId, nowMs = Date.now()) {
    const set = new Set();
    const entries = this._prune(playerId, nowMs);
    for (const entry of entries) {
      for (const oppId of entry.opponentIds) {
        set.add(oppId);
      }
    }
    return set;
  }

  countRematchPairs(team1Ids, team2Ids, nowMs = Date.now()) {
    let count = 0;
    for (const id1 of team1Ids) {
      const recent = this.getRecentOpponents(id1, nowMs);
      if (recent.size === 0) continue;
      for (const id2 of team2Ids) {
        if (recent.has(id2)) count += 1;
      }
    }
    return count;
  }
}

export function countRematchPairsFromMap(team1Ids, team2Ids, recentOpponentsMap, nowMs = Date.now()) {
  if (!recentOpponentsMap) return 0;
  if (typeof recentOpponentsMap.countRematchPairs === "function") {
    return recentOpponentsMap.countRematchPairs(team1Ids, team2Ids, nowMs);
  }
  if (recentOpponentsMap instanceof Map) {
    let count = 0;
    for (const id1 of team1Ids) {
      const set = recentOpponentsMap.get(id1);
      if (!set || set.size === 0) continue;
      for (const id2 of team2Ids) {
        if (set.has(id2)) count += 1;
      }
    }
    return count;
  }
  return 0;
}

export class DodgePenaltyTracker {
  constructor({
    windowMs = DODGE_WINDOW_MS,
    ladderSec = DODGE_PENALTY_LADDER_SEC,
  } = {}) {
    this.windowMs = windowMs;
    this.ladderSec = ladderSec;
    this.records = new Map(); // playerId -> { timestamps: number[], penaltyUntil: number }
  }

  recordDodge(playerId, nowMs = Date.now()) {
    if (!playerId) return { penaltySeconds: 0, dodgeCount: 0, expiresAt: nowMs };
    const prev = this.records.get(playerId) ?? { timestamps: [], penaltyUntil: 0 };
    const activeTimestamps = prev.timestamps.filter((t) => nowMs - t <= this.windowMs);
    activeTimestamps.push(nowMs);

    const dodgeCount = activeTimestamps.length;
    const idx = Math.min(dodgeCount - 1, this.ladderSec.length - 1);
    const penaltySeconds = this.ladderSec[idx];
    const expiresAt = nowMs + penaltySeconds * 1000;

    this.records.set(playerId, {
      timestamps: activeTimestamps,
      penaltyUntil: Math.max(prev.penaltyUntil, expiresAt),
    });

    return { penaltySeconds, dodgeCount, expiresAt: Math.max(prev.penaltyUntil, expiresAt) };
  }

  getRemainingPenaltySeconds(playerId, nowMs = Date.now()) {
    const rec = this.records.get(playerId);
    if (!rec) return 0;

    const remainingMs = rec.penaltyUntil - nowMs;
    if (remainingMs <= 0) {
      const activeTimestamps = rec.timestamps.filter((t) => nowMs - t <= this.windowMs);
      if (activeTimestamps.length === 0) {
        this.records.delete(playerId);
      } else {
        rec.timestamps = activeTimestamps;
        rec.penaltyUntil = 0;
      }
      return 0;
    }
    return Math.ceil(remainingMs / 1000);
  }
}

function getTicketWaitSec(ticket, nowMs) {
  return Math.max(0, (nowMs - (ticket.joinedAt ?? nowMs)) / 1000);
}

function getMemberIds(members) {
  return members.map((m) => m?.player?.id ?? m?.id).filter(Boolean);
}

function avgMmrOfTickets(tickets) {
  if (tickets.length === 0) return 0;
  let sum = 0;
  for (const t of tickets) sum += t.mmr;
  return sum / tickets.length;
}

function compareTickets(a, b) {
  const prioA = a.priority ? 1 : 0;
  const prioB = b.priority ? 1 : 0;
  if (prioA !== prioB) return prioB - prioA;
  return (a.joinedAt ?? 0) - (b.joinedAt ?? 0);
}

function fitsAllowedSpread(tickets, mmrDiff, playType, nowMs) {
  let maxAllowed = 0;
  for (const t of tickets) {
    const allowed = computeAllowedMmrSpread(getTicketWaitSec(t, nowMs), playType);
    if (allowed > maxAllowed) maxAllowed = allowed;
  }
  return mmrDiff <= maxAllowed;
}

function evaluateCandidate({
  pickedTickets,
  team1Tickets,
  team2Tickets,
  composition,
  compositionBias,
  extraSpreadTerm = 0,
  playType,
  nowMs,
  recentOpponentsMap,
}) {
  const team1Members = team1Tickets.flatMap((t) => t.members);
  const team2Members = team2Tickets.flatMap((t) => t.members);
  const team1Mmr = avgMmrOfTickets(team1Tickets);
  const team2Mmr = avgMmrOfTickets(team2Tickets);
  const mmrDiff = Math.abs(team1Mmr - team2Mmr);

  // Pairwise/team spread check against expanding wait window
  let minTicketMmr = Infinity;
  let maxTicketMmr = -Infinity;
  let minWaitSec = Infinity;
  for (const t of pickedTickets) {
    if (t.mmr < minTicketMmr) minTicketMmr = t.mmr;
    if (t.mmr > maxTicketMmr) maxTicketMmr = t.mmr;
    const w = getTicketWaitSec(t, nowMs);
    if (w < minWaitSec) minWaitSec = w;
  }
  const rangeCheck = Math.max(mmrDiff, maxTicketMmr - minTicketMmr);
  if (!fitsAllowedSpread(pickedTickets, rangeCheck, playType, nowMs)) {
    return null;
  }

  const team1Ids = getMemberIds(team1Members);
  const team2Ids = getMemberIds(team2Members);
  const rematchPairs = countRematchPairsFromMap(team1Ids, team2Ids, recentOpponentsMap, nowMs);
  if (rematchPairs > 0 && minWaitSec < REMATCH_HARD_AVOID_SEC) {
    return null;
  }

  const rematchPenalty = rematchPairs * REMATCH_SOFT_PENALTY;
  const score = mmrDiff + compositionBias + extraSpreadTerm + rematchPenalty;

  return {
    pickedTickets,
    team1Members,
    team2Members,
    mmrDiff: Math.round(mmrDiff),
    rematchPairs,
    composition,
    score,
  };
}

function chooseBestSoloPartition(solos, playType, nowMs, recentOpponentsMap) {
  // All 3 unique partitions of 4 solo players into two teams of 2
  const partitions = [
    [[0, 1], [2, 3]],
    [[0, 2], [1, 3]],
    [[0, 3], [1, 2]],
  ];

  let best = null;
  for (const [p1, p2] of partitions) {
    const t1 = [solos[p1[0]], solos[p1[1]]];
    const t2 = [solos[p2[0]], solos[p2[1]]];
    const candidate = evaluateCandidate({
      pickedTickets: solos,
      team1Tickets: t1,
      team2Tickets: t2,
      composition: "2v2_solos",
      compositionBias: 0,
      playType,
      nowMs,
      recentOpponentsMap,
    });
    if (!candidate) continue;
    if (!best || candidate.score < best.score) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Finds the best valid match in a queue snapshot without mutating the input array.
 * Returns { pickedTickets, team1Members, team2Members, mmrDiff, rematchPairs, composition } or null.
 */
export function findBestMatchInQueue(
  tickets,
  {
    teamMode = "1v1",
    playType = "Normal",
    nowMs = Date.now(),
    recentOpponentsMap = null,
  } = {},
) {
  if (!Array.isArray(tickets) || tickets.length < 2) return null;

  const sorted = [...tickets].sort(compareTickets);

  if (teamMode === "1v1") {
    const solos = sorted.filter((t) => (t.size ?? t.members?.length ?? 0) === 1);
    if (solos.length < 2) return null;

    for (let i = 0; i < solos.length; i++) {
      const a = solos[i];
      let best = null;
      for (let j = 0; j < solos.length; j++) {
        if (i === j) continue;
        const b = solos[j];
        const candidate = evaluateCandidate({
          pickedTickets: [a, b],
          team1Tickets: [a],
          team2Tickets: [b],
          composition: "1v1",
          compositionBias: 0,
          playType,
          nowMs,
          recentOpponentsMap,
        });
        if (!candidate) continue;
        if (!best || candidate.score < best.score) {
          best = candidate;
        }
      }
      if (best) {
        const { score: _s, ...result } = best;
        return result;
      }
    }
    return null;
  }

  // 2v2: try matching around the highest-priority / longest-waiting anchor ticket
  const duos = sorted.filter((t) => (t.size ?? t.members?.length ?? 0) === 2);
  const solos = sorted.filter((t) => (t.size ?? t.members?.length ?? 0) === 1);
  if (duos.length * 2 + solos.length < 4) return null;

  for (const anchor of sorted) {
    const anchorSize = anchor.size ?? anchor.members?.length ?? 0;
    let best = null;

    if (anchorSize === 2) {
      // 1) Prefer Duo vs Duo (2 vs 2)
      for (const otherDuo of duos) {
        if (otherDuo === anchor) continue;
        const c = evaluateCandidate({
          pickedTickets: [anchor, otherDuo],
          team1Tickets: [anchor],
          team2Tickets: [otherDuo],
          composition: "2v2_duo_vs_duo",
          compositionBias: -40,
          playType,
          nowMs,
          recentOpponentsMap,
        });
        if (c && (!best || c.score < best.score)) best = c;
      }

      // 2) Fallback Duo vs 2 Solos (2 vs 1+1)
      for (let i = 0; i < solos.length; i++) {
        for (let j = i + 1; j < solos.length; j++) {
          const s1 = solos[i];
          const s2 = solos[j];
          const c = evaluateCandidate({
            pickedTickets: [anchor, s1, s2],
            team1Tickets: [anchor],
            team2Tickets: [s1, s2],
            composition: "2v2_duo_vs_solos",
            compositionBias: 35,
            extraSpreadTerm: Math.abs(s1.mmr - s2.mmr) * 0.25,
            playType,
            nowMs,
            recentOpponentsMap,
          });
          if (c && (!best || c.score < best.score)) best = c;
        }
      }
    } else if (anchorSize === 1) {
      const otherSolos = solos.filter((s) => s !== anchor);

      // 1) 4 Solos -> optimal balanced split (e.g. (Top1 + Top4) vs (Top2 + Top3))
      if (otherSolos.length >= 3) {
        const pool = otherSolos.slice(0, 8); // bound combinatorial search cleanly
        for (let i = 0; i < pool.length; i++) {
          for (let j = i + 1; j < pool.length; j++) {
            for (let k = j + 1; k < pool.length; k++) {
              const c = chooseBestSoloPartition(
                [anchor, pool[i], pool[j], pool[k]],
                playType,
                nowMs,
                recentOpponentsMap,
              );
              if (c && (!best || c.score < best.score)) best = c;
            }
          }
        }
      }

      // 2) Solo anchor paired with another Solo vs Duo (2 vs 1+1)
      if (duos.length >= 1 && otherSolos.length >= 1) {
        for (const duo of duos) {
          for (const partner of otherSolos) {
            const c = evaluateCandidate({
              pickedTickets: [duo, anchor, partner],
              team1Tickets: [duo],
              team2Tickets: [anchor, partner],
              composition: "2v2_duo_vs_solos",
              compositionBias: 35,
              extraSpreadTerm: Math.abs(anchor.mmr - partner.mmr) * 0.25,
              playType,
              nowMs,
              recentOpponentsMap,
            });
            if (c && (!best || c.score < best.score)) best = c;
          }
        }
      }
    }

    if (best) {
      const { score: _s, ...result } = best;
      return result;
    }
  }

  return null;
}
