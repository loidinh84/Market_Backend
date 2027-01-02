import * as matchRepo from "../repositories/matchRepository.js";
import { computeMatchOutcome } from "../services/matchService.js";
import {
  sendToSocket,
  sendToPlayer,
  isPlayerOnline,
  syncOnlinePlayerProfile,
  registerMessageHandler,
  registerConnectHandler,
  registerDisconnectHandler,
} from "./wsServer.js";
import { recordMatchLeavePenalty } from "./matchmakingManager.js";

const PREP_TIMEOUT_MS = 35 * 1000;
const LOAD_TIMEOUT_MS = 12 * 1000;
const DISCONNECT_GRACE_MS = 15 * 1000;
const FINISH_CONFIRM_MS = 2500;
const MAX_GAMEPLAY_ACTIONS_PER_SECOND = 25;
const MAX_STATE_SYNC_PER_SECOND = 24;
const TEAM_PING_COOLDOWN_MS = 1500;
const STICKER_COOLDOWN_MS = 2000;

export const VALID_ACTIONS = new Set([
  "spawn_unit",
  "upgrade_stat",
  "use_item",
  "defense_branch",
  "defense_burst",
  "quick_repair",
  "mid_flag",
  "base_hp_sync",
  "state_sync",
  "team_ping",
  "sticker",
  "redirect_unit",
]);

export function assignPlayerSlotIndices(players, teamMode = "1v1") {
  const is2v2 = teamMode === "2v2";
  const teamOffsets = is2v2 ? { 1: 0, 2: 2 } : { 1: 0, 2: 1 };
  const teamCounters = { 1: 0, 2: 0 };

  return players.map((m) => {
    const team = m.team === 2 ? 2 : 1;
    const slotIndex = teamOffsets[team] + teamCounters[team];
    teamCounters[team] += 1;
    return {
      ...m,
      slotIndex,
    };
  });
}

const battleRooms = new Map();
const playerRoomId = new Map();

function broadcastToRoom(room, type, payload, excludePlayerId = null) {
  for (const m of room.players) {
    if (excludePlayerId && m.player.id === excludePlayerId) continue;
    if (room.forfeitedPlayerIds?.has(m.player.id)) continue;
    sendToPlayer(m.player.id, type, payload);
  }
}

function electActiveHost(room) {
  if (!room || !room.players || room.players.length === 0) return null;
  const isEligible = (m) =>
    !room.forfeitedPlayerIds?.has(m.player.id) &&
    isPlayerOnline(m.player.id);

  const onlineTeam1 = room.players.find((m) => m.team === 1 && isEligible(m));
  if (onlineTeam1) return onlineTeam1;

  const onlineAny = room.players.find((m) => isEligible(m));
  if (onlineAny) return onlineAny;

  return room.players.find((m) => m.team === 1) ?? room.players[0];
}

function ensureActiveHost(room) {
  if (!room || room.settling) return;
  const current = room.players.find((m) => m.player.id === room.hostPlayerId);
  const currentActive =
    current &&
    !room.forfeitedPlayerIds?.has(current.player.id) &&
    isPlayerOnline(current.player.id);
  if (currentActive) return;

  const nextHost = electActiveHost(room);
  if (!nextHost || nextHost.player.id === room.hostPlayerId) return;

  room.hostPlayerId = nextHost.player.id;
  room.hostTeam = nextHost.team;
  broadcastToRoom(room, "battle_host_changed", {
    roomId: room.roomId,
    hostPlayerId: room.hostPlayerId,
    hostTeam: room.hostTeam,
  });
}

function buildRejoinPayload(room, member, autoDetected = false) {
  const prepElapsedMs = room.prepStartedAt
    ? Math.max(0, Date.now() - room.prepStartedAt)
    : 0;
  const prepRemainingSeconds =
    room.phase === "prep"
      ? Math.max(1, Math.ceil((PREP_TIMEOUT_MS - prepElapsedMs) / 1000))
      : 0;

  return {
    inBattle: true,
    autoDetected,
    roomId: room.roomId,
    matchId: room.matchId,
    phase: room.phase,
    playType: room.playType,
    teamMode: room.teamMode,
    mapId: room.mapId,
    customConfig: room.customConfig,
    yourTeam: member?.team ?? 1,
    hostPlayerId: room.hostPlayerId,
    hostTeam: room.hostTeam,
    prepRemainingSeconds,
    goSent: Boolean(room.goSent),
    serverGoTime: room.serverGoTime ?? room.startedAt ?? Date.now(),
    readyPlayerIds: Array.from(room.readyPlayerIds),
    players: room.players.map((m) => ({
      ...m.player,
      team: m.team,
      slotIndex: m.slotIndex,
      isHost: m.player.id === room.hostPlayerId,
      loadout: m.loadout,
      prepPreview:
        member && m.team === member.team ? (m.prepPreview ?? null) : null,
    })),
    lastStateSync: room.lastStateSync ?? null,
  };
}

function cleanupBattleRoom(room) {
  if (!room) return;
  if (room.loadTimer) clearTimeout(room.loadTimer);
  if (room.prepTimer) clearTimeout(room.prepTimer);
  if (room.finishTimer) clearTimeout(room.finishTimer);
  for (const timer of room.disconnectTimers.values()) {
    clearTimeout(timer);
  }
  room.disconnectTimers.clear();

  battleRooms.delete(room.roomId);
  for (const m of room.players) {
    if (playerRoomId.get(m.player.id) === room.roomId) {
      playerRoomId.delete(m.player.id);
    }
  }
}

function isRateLimited(room, playerId, action) {
  const now = Date.now();

  if (action === "team_ping" || action === "sticker") {
    const cooldownMs =
      action === "team_ping" ? TEAM_PING_COOLDOWN_MS : STICKER_COOLDOWN_MS;
    const key = `${playerId}:${action}`;
    const lastAt = room.actionRateMap.get(key) || 0;
    if (now - lastAt < cooldownMs) {
      return true;
    }
    room.actionRateMap.set(key, now);
    return false;
  }

  const isSync = action === "state_sync" || action === "base_hp_sync";
  const key = `${playerId}:${isSync ? "sync" : "play"}`;
  const maxPerSec = isSync
    ? MAX_STATE_SYNC_PER_SECOND
    : MAX_GAMEPLAY_ACTIONS_PER_SECOND;
  const bucket = room.actionRateMap.get(key) || {
    windowStart: now,
    count: 0,
  };

  if (now - bucket.windowStart >= 1000) {
    bucket.windowStart = now;
    bucket.count = 1;
    room.actionRateMap.set(key, bucket);
    return false;
  }

  bucket.count += 1;
  room.actionRateMap.set(key, bucket);
  return bucket.count > maxPerSec;
}

function emitBattleGo(room) {
  if (!room || room.goSent || room.settling) return;
  room.goSent = true;
  room.serverGoTime = Date.now();
  if (room.loadTimer) {
    clearTimeout(room.loadTimer);
    room.loadTimer = null;
  }
  broadcastToRoom(room, "battle_go", {
    roomId: room.roomId,
    serverGoTime: room.serverGoTime,
  });
}

async function startBattlePhase(roomId) {
  const room = battleRooms.get(roomId);
  if (!room || room.phase !== "prep") return;

  room.phase = "starting";
  if (room.prepTimer) {
    clearTimeout(room.prepTimer);
    room.prepTimer = null;
  }

  if (room.pendingLoadoutSaves && room.pendingLoadoutSaves.size > 0) {
    await Promise.allSettled(Array.from(room.pendingLoadoutSaves.values()));
    room.pendingLoadoutSaves.clear();
  }

  try {
    for (const m of room.players) {
      if (!m.loadout) {
        m.loadout = await matchRepo.savePvpLoadoutInTx({
          matchId: room.matchId,
          playerId: m.player.id,
          characterIds: [],
          itemIds: [],
          consumeItems: false,
        });
      }
    }
  } catch (err) {
    console.error("[BattleRoom] Auto-loadout error:", err);
  }

  if (!battleRooms.has(roomId) || room.settling) return;

  room.phase = "playing";
  room.startedAt = Date.now();

  const serializedPlayers = room.players.map((m) => ({
    ...m.player,
    team: m.team,
    slotIndex: m.slotIndex,
    isHost: m.player.id === room.hostPlayerId,
    loadout: m.loadout,
  }));

  for (const m of room.players) {
    if (room.forfeitedPlayerIds?.has(m.player.id)) continue;
    sendToPlayer(m.player.id, "battle_start", {
      roomId: room.roomId,
      matchId: room.matchId,
      playType: room.playType,
      teamMode: room.teamMode,
      mapId: room.mapId,
      customConfig: room.customConfig,
      yourTeam: m.team,
      hostPlayerId: room.hostPlayerId,
      hostTeam: room.hostTeam,
      serverStartTime: room.startedAt,
      players: serializedPlayers,
    });
  }

  room.loadTimer = setTimeout(() => {
    emitBattleGo(room);
  }, LOAD_TIMEOUT_MS);
}

async function settleBattleRoom(
  roomId,
  { winnerTeam = null, leaverPlayerIds = [], reason = "completed" },
) {
  const room = battleRooms.get(roomId);
  if (!room || room.settling) return;

  room.settling = true;
  room.phase = "ended";
  if (room.finishTimer) {
    clearTimeout(room.finishTimer);
    room.finishTimer = null;
  }

  const mergedLeavers = Array.from(
    new Set([...(room.leaverPlayerIds || []), ...(leaverPlayerIds || [])]),
  );

  // Ưu tiên bản tóm tắt chiến đấu từ Host (đồng nhất nhất), fallback sang báo cáo đầu tiên có dữ liệu
  let bestSummary = null;
  if (room.reportedSummaries && room.reportedSummaries.size > 0) {
    bestSummary =
      (room.hostPlayerId && room.reportedSummaries.get(room.hostPlayerId)) ||
      room.reportedSummaries.values().next().value ||
      null;
  }

  try {
    const settled = await matchRepo.settlePvpMatchInTx({
      matchId: room.matchId,
      winnerTeam,
      leaverPlayerIds: mergedLeavers,
      summary: bestSummary,
      computeOutcomeFn: computeMatchOutcome,
    });

    if (settled) {
      for (const m of room.players) {
        const myResult = settled.resultsByPlayerId[m.player.id] ?? null;
        if (myResult?.progression) {
          syncOnlinePlayerProfile(m.player.id, {
            level: myResult.progression.level,
            rankTier: myResult.progression.rankTier,
            rankPoints: myResult.progression.rankPoints,
          });
        }
        // Không gửi battle_ended muộn cho người đã rời trận 2v2 sớm (tránh đá văng trận mới của họ)
        if (room.forfeitedPlayerIds?.has(m.player.id)) continue;
        sendToPlayer(m.player.id, "battle_ended", {
          roomId: room.roomId,
          matchId: room.matchId,
          winnerTeam: settled.winnerTeam,
          reason,
          ...(myResult || {}),
        });
      }
    }
  } catch (err) {
    console.error("[BattleRoom] Settle match error:", err);
    broadcastToRoom(room, "battle_ended", {
      roomId: room.roomId,
      matchId: room.matchId,
      winnerTeam,
      reason: "error",
      message: "Trận đấu đã kết thúc (lỗi đồng bộ phần thưởng).",
    });
  } finally {
    cleanupBattleRoom(room);
  }
}

export async function createBattleRoom({
  playType,
  teamMode,
  mapId,
  customConfig = null,
  players,
}) {
  try {
    const match = await matchRepo.createPvpMatchInTx({
      playType,
      teamMode,
      mapId,
      customConfig,
      players,
    });

    const slottedPlayers = assignPlayerSlotIndices(players, match.team_mode);
    const initialHost =
      slottedPlayers.find((m) => m.team === 1) ?? slottedPlayers[0] ?? null;

    const room = {
      loadedPlayerIds: new Set(),
      goSent: false,
      serverGoTime: null,
      loadTimer: null,
      roomId: match.id,
      matchId: match.id,
      playType: match.play_type,
      teamMode: match.team_mode,
      mapId: match.map_id,
      customConfig,
      phase: "prep",
      prepStartedAt: Date.now(),
      settling: false,
      seq: 0,
      startedAt: null,
      hostPlayerId: initialHost?.player.id ?? null,
      hostTeam: initialHost?.team ?? 1,
      lastStateSync: null,
      players: slottedPlayers.map((m) => ({
        player: m.player,
        team: m.team,
        slotIndex: m.slotIndex,
        loadout: null,
        prepPreview: null,
      })),
      readyPlayerIds: new Set(),
      pendingLoadoutSaves: new Map(),
      forfeitedPlayerIds: new Set(),
      leaverPlayerIds: new Set(),
      finishReports: new Map(),
      disconnectTimers: new Map(),
      actionRateMap: new Map(),
      prepTimer: null,
      finishTimer: null,
    };

    battleRooms.set(room.roomId, room);
    for (const m of room.players) {
      playerRoomId.set(m.player.id, room.roomId);
    }

    room.prepTimer = setTimeout(() => {
      startBattlePhase(room.roomId);
    }, PREP_TIMEOUT_MS);

    const playerList = room.players.map((m) => ({
      ...m.player,
      team: m.team,
      slotIndex: m.slotIndex,
      isHost: m.player.id === room.hostPlayerId,
    }));

    for (const m of room.players) {
      sendToPlayer(m.player.id, "battle_created", {
        roomId: room.roomId,
        matchId: room.matchId,
        playType: room.playType,
        teamMode: room.teamMode,
        mapId: room.mapId,
        customConfig: room.customConfig,
        yourTeam: m.team,
        hostPlayerId: room.hostPlayerId,
        hostTeam: room.hostTeam,
        prepTimeoutSeconds: Math.round(PREP_TIMEOUT_MS / 1000),
        players: playerList,
      });
    }

    return room;
  } catch (err) {
    console.error("[BattleRoom] Create match failed:", err);
    for (const m of players) {
      sendToPlayer(m.player.id, "battle_error", {
        message: "Không thể khởi tạo phòng trận đấu, vui lòng thử lại!",
      });
    }
    return null;
  }
}

export function isPlayerInBattle(playerId) {
  return playerRoomId.has(playerId);
}

export function getActiveBattleRoomCount() {
  return battleRooms.size;
}

export function forceCloseBattleByMatchId(
  matchId,
  reason = "Trận đấu đã bị Ban Quản Trị ngắt.",
) {
  const cleanId = String(matchId ?? "").trim();
  if (!cleanId) {
    return { found: false, notifiedPlayers: 0 };
  }
  let targetRoom = null;
  for (const room of battleRooms.values()) {
    if (String(room.matchId) === cleanId) {
      targetRoom = room;
      break;
    }
  }
  if (!targetRoom) {
    return { found: false, notifiedPlayers: 0 };
  }
  targetRoom.settling = true;
  let notifiedPlayers = 0;
  for (const m of targetRoom.players) {
    const sent = sendToPlayer(m.player.id, "battle_ended", {
      roomId: targetRoom.roomId,
      matchId: targetRoom.matchId,
      result: "draw",
      reason,
      forcedByAdmin: true,
    });
    if (sent) notifiedPlayers += 1;
  }
  cleanupBattleRoom(targetRoom);
  return { found: true, roomId: targetRoom.roomId, notifiedPlayers };
}

export function getPlayerBattleTeamContext(playerId) {
  const roomId = playerRoomId.get(playerId);
  const room = roomId ? battleRooms.get(roomId) : null;
  if (!room || room.phase === "ended") return null;

  const me = room.players.find((m) => m.player.id === playerId);
  if (!me) return null;

  const teamKey = String(me.team);
  if (!room.teamConversationIds) room.teamConversationIds = {};

  return {
    scope: "battle_team",
    roomCode: room.roomId.slice(0, 6).toUpperCase(),
    teamMode: room.teamMode,
    mapId: room.mapId,
    matchId: room.matchId,
    team: me.team,
    teamConversationId: room.teamConversationIds[teamKey] ?? null,
    memberIds: room.players
      .filter((m) => m.team === me.team)
      .map((m) => m.player.id),
    setTeamConversationId(convId) {
      room.teamConversationIds[teamKey] = convId;
    },
  };
}

function resolveReportedWinnerTeam(payload, senderTeam) {
  if (payload.winnerTeam === 1 || payload.winnerTeam === 2) {
    return payload.winnerTeam;
  }
  if (payload.winnerTeam === null || payload.result === "draw") {
    return null;
  }
  if (payload.result === "win") return senderTeam;
  if (payload.result === "lose") return senderTeam === 1 ? 2 : 1;
  return undefined;
}

async function handleMessage(ws, type, payload) {
  const player = ws.player;
  if (!player) return false;

  const roomId = playerRoomId.get(player.id);
  const room = roomId ? battleRooms.get(roomId) : null;

  switch (type) {
    case "battle_prep_selection": {
      if (!room || room.phase !== "prep") return true;
      if (isRateLimited(room, player.id, "prep_preview")) return true;

      const member = room.players.find((m) => m.player.id === player.id);
      if (!member) return true;

      const charIds = Array.isArray(payload.characterIds)
        ? payload.characterIds
            .map((v) => Number(v))
            .filter((n) => Number.isInteger(n) && n >= 0 && n <= 20)
            .slice(0, 5)
        : [];
      const itemIds = Array.isArray(payload.itemIds)
        ? payload.itemIds
            .filter((s) => typeof s === "string" && s.trim().length > 0)
            .map((s) => s.trim())
            .slice(0, 4)
        : [];

      member.prepPreview = { characterIds: charIds, itemIds };

      for (const m of room.players) {
        if (m.team !== member.team || m.player.id === player.id) continue;
        if (room.forfeitedPlayerIds?.has(m.player.id)) continue;
        sendToPlayer(m.player.id, "battle_prep_selection", {
          roomId: room.roomId,
          playerId: player.id,
          characterIds: charIds,
          itemIds,
        });
      }
      return true;
    }

    case "battle_loadout_ready": {
      if (!room || room.phase !== "prep") {
        sendToSocket(ws, "error", {
          message: "Không có phòng chuẩn bị đội hình đang hoạt động!",
        });
        return true;
      }

      const member = room.players.find((m) => m.player.id === player.id);
      if (!member || room.readyPlayerIds.has(player.id)) return true;

      room.readyPlayerIds.add(player.id);
      const savePromise = matchRepo.savePvpLoadoutInTx({
        matchId: room.matchId,
        playerId: player.id,
        characterIds: payload.characterIds,
        itemIds: payload.itemIds,
        consumeItems: room.playType !== "Custom",
      });
      room.pendingLoadoutSaves?.set(player.id, savePromise);
      try {
        member.loadout = await savePromise;
        member.prepPreview = {
          characterIds: member.loadout.characterIds || [],
          itemIds: member.loadout.itemIds || [],
        };
      } catch (err) {
        room.readyPlayerIds.delete(player.id);
        sendToSocket(ws, "error", {
          message: err.message || "Không thể lưu đội hình ra trận!",
        });
        return true;
      } finally {
        if (room.pendingLoadoutSaves?.get(player.id) === savePromise) {
          room.pendingLoadoutSaves.delete(player.id);
        }
      }

      if (room.phase !== "prep") {
        return true;
      }

      for (const m of room.players) {
        if (room.forfeitedPlayerIds?.has(m.player.id)) continue;
        const sameTeam = m.team === member.team;
        sendToPlayer(m.player.id, "battle_loadout_progress", {
          roomId: room.roomId,
          playerId: player.id,
          readyCount: room.readyPlayerIds.size,
          totalCount: room.players.length,
          ...(sameTeam
            ? {
                characterIds: member.loadout.characterIds || [],
                itemIds: member.loadout.itemIds || [],
              }
            : {}),
        });
      }

      if (room.readyPlayerIds.size >= room.players.length) {
        await startBattlePhase(room.roomId);
      }
      return true;
    }

    case "battle_loaded": {
      if (!room || room.phase !== "playing" || room.settling) return true;
      room.loadedPlayerIds.add(player.id);
      const activeTotal = room.players.filter(
        (m) => !room.forfeitedPlayerIds?.has(m.player.id),
      ).length;
      broadcastToRoom(room, "battle_load_progress", {
        roomId: room.roomId,
        loadedCount: room.loadedPlayerIds.size,
        totalCount: Math.max(1, activeTotal),
      });
      if (room.goSent) {
        sendToSocket(ws, "battle_go", {
          roomId: room.roomId,
          serverGoTime: room.serverGoTime ?? Date.now(),
        });
      } else if (room.loadedPlayerIds.size >= Math.max(1, activeTotal)) {
        emitBattleGo(room);
      }
      return true;
    }

    case "battle_action": {
      if (!room || room.phase !== "playing") return true;
      if (room.forfeitedPlayerIds?.has(player.id)) return true;

      const action = typeof payload.action === "string" ? payload.action : "";
      if (!VALID_ACTIONS.has(action)) return true;

      if (isRateLimited(room, player.id, action)) return true;

      const member = room.players.find((m) => m.player.id === player.id);
      if (!member) return true;

      // Chỉ 1 Host duy nhất (room.hostPlayerId) được phép phát gói state_sync / base_hp_sync
      if (
        (action === "state_sync" || action === "base_hp_sync") &&
        player.id !== room.hostPlayerId
      ) {
        return true;
      }

      const actionData =
        payload.data && typeof payload.data === "object" ? payload.data : {};
      const nowMs = Date.now();

      if (action === "state_sync") {
        room.lastStateSync = {
          senderId: player.id,
          senderTeam: member.team,
          data: actionData,
          serverTime: nowMs,
        };
      }

      room.seq += 1;
      const actionPayload = {
        roomId: room.roomId,
        seq: room.seq,
        senderId: player.id,
        senderTeam: member.team,
        senderSlotIndex: member.slotIndex,
        action,
        data: actionData,
        serverTime: nowMs,
      };

      if (action === "team_ping") {
        for (const m of room.players) {
          if (m.team !== member.team || m.player.id === player.id) continue;
          if (room.forfeitedPlayerIds?.has(m.player.id)) continue;
          sendToPlayer(m.player.id, "battle_action", actionPayload);
        }
        return true;
      }

      broadcastToRoom(room, "battle_action", actionPayload, player.id);
      return true;
    }

    case "battle_finish_report": {
      if (!room || room.phase !== "playing" || room.settling) return true;
      if (room.forfeitedPlayerIds?.has(player.id)) return true;

      const member = room.players.find((m) => m.player.id === player.id);
      if (!member) return true;

      const reportedWinner = resolveReportedWinnerTeam(payload, member.team);
      if (reportedWinner === undefined) return true;

      room.finishReports.set(player.id, reportedWinner);
      if (payload.summary && typeof payload.summary === "object") {
        if (!room.reportedSummaries) room.reportedSummaries = new Map();
        room.reportedSummaries.set(player.id, payload.summary);
      }

      if (reportedWinner !== null && reportedWinner !== member.team) {
        // Chỉ kết thúc ngay khi báo thua nếu là 1v1, hoặc Host xác nhận, hoặc toàn bộ đồng đội hoạt động cùng báo thua
        const activeTeammates = room.players.filter(
          (m) => m.team === member.team && !room.forfeitedPlayerIds?.has(m.player.id),
        );
        const allTeammatesAdmitLoss = activeTeammates.every(
          (m) => room.finishReports.get(m.player.id) === reportedWinner,
        );
        if (
          room.teamMode === "1v1" ||
          player.id === room.hostPlayerId ||
          allTeammatesAdmitLoss
        ) {
          await settleBattleRoom(room.roomId, {
            winnerTeam: reportedWinner,
            reason: "completed",
          });
          return true;
        }
      }

      const hostReport = room.hostPlayerId
        ? room.finishReports.get(room.hostPlayerId)
        : undefined;
      const team1Reports = [];
      const team2Reports = [];
      for (const m of room.players) {
        if (!room.finishReports.has(m.player.id)) continue;
        const val = room.finishReports.get(m.player.id);
        if (m.team === 1) team1Reports.push(val);
        else team2Reports.push(val);
      }

      if (team1Reports.length > 0 && team2Reports.length > 0) {
        // Ưu tiên kết quả từ Host duy nhất để 2v2 / 1v1 luôn đồng nhất tuyệt đối
        const agreedWinner =
          hostReport !== undefined ? hostReport : team1Reports[0];
        await settleBattleRoom(room.roomId, {
          winnerTeam: agreedWinner,
          reason: agreedWinner === null ? "draw" : "completed",
        });
        return true;
      }

      // Chống tự báo thắng 1 phía: chỉ kích hoạt hẹn giờ chốt trận nếu người báo là Host
      // HOẶC Host hiện không còn hoạt động/đã offline.
      const hostIsActive =
        Boolean(room.hostPlayerId) &&
        isPlayerOnline(room.hostPlayerId) &&
        !room.forfeitedPlayerIds?.has(room.hostPlayerId);
      const canArmFinishTimer =
        player.id === room.hostPlayerId || !hostIsActive;

      if (canArmFinishTimer && !room.finishTimer) {
        const isHostAuth =
          player.id === room.hostPlayerId && Boolean(payload.authoritative);
        const waitMs = isHostAuth ? 1500 : FINISH_CONFIRM_MS;
        room.finishTimer = setTimeout(() => {
          room.finishTimer = null;
          if (!battleRooms.has(room.roomId) || room.settling) return;
          const liveHostReport = room.hostPlayerId
            ? room.finishReports.get(room.hostPlayerId)
            : undefined;
          const finalWinner =
            liveHostReport !== undefined ? liveHostReport : reportedWinner;
          settleBattleRoom(room.roomId, {
            winnerTeam: finalWinner,
            reason: finalWinner === null ? "draw" : "completed",
          });
        }, waitMs);
      }
      return true;
    }

    case "battle_forfeit": {
      if (!room || room.settling) return true;

      const member = room.players.find((m) => m.player.id === player.id);
      if (!member || room.forfeitedPlayerIds.has(player.id)) return true;

      room.forfeitedPlayerIds.add(player.id);
      room.leaverPlayerIds.add(player.id);
      if (room.playType === "Normal" || room.playType === "Ranked") {
        recordMatchLeavePenalty(player.id, Date.now());
      }
      if (room.disconnectTimers.has(player.id)) {
        clearTimeout(room.disconnectTimers.get(player.id));
        room.disconnectTimers.delete(player.id);
      }
      if (playerRoomId.get(player.id) === room.roomId) {
        playerRoomId.delete(player.id);
      }

      const remainingTeammates = room.players.filter(
        (m) =>
          m.team === member.team &&
          m.player.id !== player.id &&
          !room.forfeitedPlayerIds.has(m.player.id) &&
          isPlayerOnline(m.player.id),
      );

      if (remainingTeammates.length === 0) {
        const winnerTeam = member.team === 1 ? 2 : 1;
        await settleBattleRoom(room.roomId, {
          winnerTeam,
          reason: "forfeit",
        });
        return true;
      }

      // Trong 2v2: 1 người rời trận không làm đồng đội thua ngay — đồng đội tiếp tục chiến đấu
      sendToSocket(ws, "battle_ended", {
        roomId: room.roomId,
        matchId: room.matchId,
        playType: room.playType,
        team: member.team,
        winnerTeam: member.team === 1 ? 2 : 1,
        result: "left",
        reason: "forfeit_self",
        message: "Bạn đã rời trận đấu. Đồng đội của bạn vẫn đang tiếp tục chiến đấu!",
      });

      // Chuyển Host TRƯỚC khi phát battle_player_forfeited để Host mới tiếp quản slot ngay
      ensureActiveHost(room);
      broadcastToRoom(
        room,
        "battle_player_forfeited",
        {
          roomId: room.roomId,
          playerId: player.id,
          displayName: member.player.displayName,
          team: member.team,
          reason: "forfeit",
        },
        player.id,
      );
      return true;
    }

    case "battle_rejoin": {
      if (!room || room.settling || room.forfeitedPlayerIds?.has(player.id)) {
        sendToSocket(ws, "battle_rejoin_result", { inBattle: false });
        return true;
      }

      const pendingTimer = room.disconnectTimers.get(player.id);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        room.disconnectTimers.delete(player.id);
      }
      room.leaverPlayerIds?.delete(player.id);

      const member = room.players.find((m) => m.player.id === player.id);
      broadcastToRoom(
        room,
        "battle_player_reconnected",
        { roomId: room.roomId, playerId: player.id },
        player.id,
      );

      sendToSocket(
        ws,
        "battle_rejoin_result",
        buildRejoinPayload(room, member, false),
      );
      return true;
    }

    default:
      return false;
  }
}

function handleConnect(playerId, ws) {
  const roomId = playerRoomId.get(playerId);
  const room = roomId ? battleRooms.get(roomId) : null;
  if (!room || room.settling || room.forfeitedPlayerIds?.has(playerId)) return;

  const pendingTimer = room.disconnectTimers.get(playerId);
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    room.disconnectTimers.delete(playerId);
  }
  room.leaverPlayerIds?.delete(playerId);

  const member = room.players.find((m) => m.player.id === playerId);
  if (!member) return;

  broadcastToRoom(
    room,
    "battle_player_reconnected",
    { roomId: room.roomId, playerId },
    playerId,
  );

  sendToSocket(
    ws,
    "battle_rejoin_result",
    buildRejoinPayload(room, member, true),
  );
}

function handleDisconnect(playerId) {
  const roomId = playerRoomId.get(playerId);
  const room = roomId ? battleRooms.get(roomId) : null;
  if (!room || room.settling || room.forfeitedPlayerIds?.has(playerId)) return;

  broadcastToRoom(
    room,
    "battle_player_disconnected",
    {
      roomId: room.roomId,
      playerId,
      graceSeconds: Math.round(DISCONNECT_GRACE_MS / 1000),
    },
    playerId,
  );

  if (room.disconnectTimers.has(playerId)) {
    clearTimeout(room.disconnectTimers.get(playerId));
  }

  const timer = setTimeout(() => {
    room.disconnectTimers.delete(playerId);
    if (!battleRooms.has(room.roomId) || room.settling) return;
    if (isPlayerOnline(playerId)) return;

    const member = room.players.find((m) => m.player.id === playerId);
    if (!member) return;

    const teammates = room.players.filter((m) => m.team === member.team);
    const anyTeammateActive = teammates.some(
      (m) =>
        !room.forfeitedPlayerIds?.has(m.player.id) &&
        isPlayerOnline(m.player.id),
    );

    if (!anyTeammateActive) {
      const winnerTeam = member.team === 1 ? 2 : 1;
      const offlineIds = teammates
        .filter((m) => !isPlayerOnline(m.player.id))
        .map((m) => m.player.id);

      settleBattleRoom(room.roomId, {
        winnerTeam,
        leaverPlayerIds: offlineIds,
        reason: "disconnect",
      });
    } else {
      room.forfeitedPlayerIds.add(playerId);
      room.leaverPlayerIds.add(playerId);
      if (playerRoomId.get(playerId) === room.roomId) {
        playerRoomId.delete(playerId);
      }
      if (room.playType === "Normal" || room.playType === "Ranked") {
        recordMatchLeavePenalty(playerId, Date.now());
      }
      ensureActiveHost(room);
      broadcastToRoom(
        room,
        "battle_player_forfeited",
        {
          roomId: room.roomId,
          playerId,
          displayName: member.player.displayName,
          team: member.team,
          reason: "disconnect",
        },
        playerId,
      );
    }
  }, DISCONNECT_GRACE_MS);

  room.disconnectTimers.set(playerId, timer);
}

export function forceTerminateBattleRoom(
  matchId,
  reason = "Trận đấu đã bị Ban Quản Trị ngắt.",
) {
  const cleanId = String(matchId ?? "").trim();
  let room = battleRooms.get(cleanId);
  if (!room && cleanId) {
    for (const candidate of battleRooms.values()) {
      if (String(candidate.matchId) === cleanId || String(candidate.roomId) === cleanId) {
        room = candidate;
        break;
      }
    }
  }
  if (!room) {
    return { found: false, notifiedPlayers: 0 };
  }
  room.settling = true;
  room.phase = "ended";
  let notifiedPlayers = 0;
  for (const m of room.players) {
    const sent = sendToPlayer(m.player.id, "battle_ended", {
      roomId: room.roomId,
      matchId: room.matchId,
      winnerTeam: null,
      reason: "admin_terminated",
      message: reason,
    });
    sendToPlayer(m.player.id, "admin_notice", {
      title: "Trận đấu đã bị ngắt",
      body: reason,
      category: "admin_match_close",
      sentAt: new Date().toISOString(),
    });
    if (sent) notifiedPlayers += 1;
  }
  cleanupBattleRoom(room);
  return { found: true, notifiedPlayers };
}

export function initBattleRooms() {
  registerMessageHandler(handleMessage);
  registerConnectHandler(handleConnect);
  registerDisconnectHandler(handleDisconnect);
}
