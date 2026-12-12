import * as matchRepo from "../repositories/matchRepository.js";
import { computeMatchOutcome } from "../services/matchService.js";
import {
  sendToSocket,
  sendToPlayer,
  isPlayerOnline,
  registerMessageHandler,
  registerDisconnectHandler,
} from "./wsServer.js";

const PREP_TIMEOUT_MS = 35 * 1000;
const LOAD_TIMEOUT_MS = 12 * 1000;
const DISCONNECT_GRACE_MS = 15 * 1000;
const FINISH_CONFIRM_MS = 1500;
const MAX_GAMEPLAY_ACTIONS_PER_SECOND = 25;
const MAX_STATE_SYNC_PER_SECOND = 12;

const VALID_ACTIONS = new Set([
  "spawn_unit",
  "upgrade_stat",
  "use_item",
  "defense_branch",
  "defense_burst",
  "quick_repair",
  "mid_flag",
  "base_hp_sync",
  "state_sync",
]);

const battleRooms = new Map();
const playerRoomId = new Map();

function broadcastToRoom(room, type, payload, excludePlayerId = null) {
  for (const m of room.players) {
    if (excludePlayerId && m.player.id === excludePlayerId) continue;
    sendToPlayer(m.player.id, type, payload);
  }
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
  const isSync = action === "state_sync" || action === "base_hp_sync";
  const key = `${playerId}:${isSync ? "sync" : "play"}`;
  const maxPerSec = isSync
    ? MAX_STATE_SYNC_PER_SECOND
    : MAX_GAMEPLAY_ACTIONS_PER_SECOND;

  const now = Date.now();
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
  if (room.loadTimer) {
    clearTimeout(room.loadTimer);
    room.loadTimer = null;
  }
  broadcastToRoom(room, "battle_go", {
    roomId: room.roomId,
    serverGoTime: Date.now(),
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
    loadout: m.loadout,
  }));

  for (const m of room.players) {
    sendToPlayer(m.player.id, "battle_start", {
      roomId: room.roomId,
      matchId: room.matchId,
      playType: room.playType,
      teamMode: room.teamMode,
      mapId: room.mapId,
      customConfig: room.customConfig,
      yourTeam: m.team,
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

  try {
    const settled = await matchRepo.settlePvpMatchInTx({
      matchId: room.matchId,
      winnerTeam,
      leaverPlayerIds,
      computeOutcomeFn: computeMatchOutcome,
    });

    if (settled) {
      for (const m of room.players) {
        const myResult = settled.resultsByPlayerId[m.player.id] ?? null;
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

    const room = {
      loadedPlayerIds: new Set(),
      goSent: false,
      loadTimer: null,
      roomId: match.id,
      matchId: match.id,
      playType: match.play_type,
      teamMode: match.team_mode,
      mapId: match.map_id,
      customConfig,
      phase: "prep",
      settling: false,
      seq: 0,
      startedAt: null,
      players: players.map((m) => ({
        player: m.player,
        team: m.team,
        loadout: null,
      })),
      readyPlayerIds: new Set(),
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
      try {
        member.loadout = await matchRepo.savePvpLoadoutInTx({
          matchId: room.matchId,
          playerId: player.id,
          characterIds: payload.characterIds,
          itemIds: payload.itemIds,
          consumeItems: room.playType !== "Custom",
        });
      } catch (err) {
        room.readyPlayerIds.delete(player.id);
        sendToSocket(ws, "error", {
          message: err.message || "Không thể lưu đội hình ra trận!",
        });
        return true;
      }

      broadcastToRoom(room, "battle_loadout_progress", {
        roomId: room.roomId,
        playerId: player.id,
        readyCount: room.readyPlayerIds.size,
        totalCount: room.players.length,
      });

      if (room.readyPlayerIds.size >= room.players.length) {
        await startBattlePhase(room.roomId);
      }
      return true;
    }

    case "battle_loaded": {
      if (!room || room.phase !== "playing" || room.settling) return true;
      room.loadedPlayerIds.add(player.id);
      broadcastToRoom(room, "battle_load_progress", {
        roomId: room.roomId,
        loadedCount: room.loadedPlayerIds.size,
        totalCount: room.players.length,
      });
      if (room.loadedPlayerIds.size >= room.players.length) {
        emitBattleGo(room);
      }
      return true;
    }

    case "battle_action": {
      if (!room || room.phase !== "playing") return true;

      const action = typeof payload.action === "string" ? payload.action : "";
      if (!VALID_ACTIONS.has(action)) return true;

      if (isRateLimited(room, player.id, action)) return true;

      const member = room.players.find((m) => m.player.id === player.id);
      if (!member) return true;

      // Chỉ Đội 1 (Host) được phép phát gói đồng bộ chuẩn state_sync / base_hp_sync
      if (
        (action === "state_sync" || action === "base_hp_sync") &&
        member.team !== 1
      ) {
        return true;
      }

      room.seq += 1;
      broadcastToRoom(
        room,
        "battle_action",
        {
          roomId: room.roomId,
          seq: room.seq,
          senderId: player.id,
          senderTeam: member.team,
          action,
          data:
            payload.data && typeof payload.data === "object"
              ? payload.data
              : {},
          serverTime: Date.now(),
        },
        player.id,
      );
      return true;
    }

    case "battle_finish_report": {
      if (!room || room.phase !== "playing" || room.settling) return true;

      const member = room.players.find((m) => m.player.id === player.id);
      if (!member) return true;

      const reportedWinner = resolveReportedWinnerTeam(payload, member.team);
      if (reportedWinner === undefined) return true;

      room.finishReports.set(player.id, reportedWinner);

      if (reportedWinner !== null && reportedWinner !== member.team) {
        await settleBattleRoom(room.roomId, {
          winnerTeam: reportedWinner,
          reason: "completed",
        });
        return true;
      }

      const team1Reports = [];
      const team2Reports = [];
      for (const m of room.players) {
        if (!room.finishReports.has(m.player.id)) continue;
        const val = room.finishReports.get(m.player.id);
        if (m.team === 1) team1Reports.push(val);
        else team2Reports.push(val);
      }

      if (team1Reports.length > 0 && team2Reports.length > 0) {
        // Nếu 2 đội đồng thuận -> chốt ngay; nếu lệch nhau do độ trễ mạng -> lấy kết quả chuẩn của Đội 1 (Host), KHÔNG biến thành hòa khiến cả 2 cùng thua
        const agreedWinner =
          team1Reports[0] === team2Reports[0]
            ? team1Reports[0]
            : team1Reports[0];
        await settleBattleRoom(room.roomId, {
          winnerTeam: agreedWinner,
          reason: agreedWinner === null ? "draw" : "completed",
        });
        return true;
      }

      // Nếu Đội 1 (Host) gửi kết quả có tính quyết định (đã sập nhà chợ), ưu tiên chốt sớm sau 1.2s nếu Đội 2 chưa kịp phản hồi
      if (!room.finishTimer) {
        const waitMs =
          member.team === 1 && payload.authoritative ? 1200 : FINISH_CONFIRM_MS;
        room.finishTimer = setTimeout(() => {
          const finalWinner =
            team1Reports.length > 0 ? team1Reports[0] : reportedWinner;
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
      if (!member) return true;

      const winnerTeam = member.team === 1 ? 2 : 1;
      await settleBattleRoom(room.roomId, {
        winnerTeam,
        leaverPlayerIds: [player.id],
        reason: "forfeit",
      });
      return true;
    }

    case "battle_rejoin": {
      if (!room) {
        sendToSocket(ws, "battle_rejoin_result", { inBattle: false });
        return true;
      }

      const pendingTimer = room.disconnectTimers.get(player.id);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        room.disconnectTimers.delete(player.id);
      }

      const member = room.players.find((m) => m.player.id === player.id);
      broadcastToRoom(
        room,
        "battle_player_reconnected",
        { roomId: room.roomId, playerId: player.id },
        player.id,
      );

      sendToSocket(ws, "battle_rejoin_result", {
        inBattle: true,
        roomId: room.roomId,
        matchId: room.matchId,
        phase: room.phase,
        playType: room.playType,
        teamMode: room.teamMode,
        mapId: room.mapId,
        yourTeam: member?.team ?? 1,
        players: room.players.map((m) => ({
          ...m.player,
          team: m.team,
          loadout: m.loadout,
        })),
      });
      return true;
    }

    default:
      return false;
  }
}

function handleDisconnect(playerId) {
  const roomId = playerRoomId.get(playerId);
  const room = roomId ? battleRooms.get(roomId) : null;
  if (!room || room.settling) return;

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
    const anyTeammateOnline = teammates.some((m) =>
      isPlayerOnline(m.player.id),
    );

    if (!anyTeammateOnline) {
      const winnerTeam = member.team === 1 ? 2 : 1;
      const offlineIds = teammates
        .filter((m) => !isPlayerOnline(m.player.id))
        .map((m) => m.player.id);

      settleBattleRoom(room.roomId, {
        winnerTeam,
        leaverPlayerIds: offlineIds,
        reason: "disconnect",
      });
    }
  }, DISCONNECT_GRACE_MS);

  room.disconnectTimers.set(playerId, timer);
}

export function initBattleRooms() {
  registerMessageHandler(handleMessage);
  registerDisconnectHandler(handleDisconnect);
}
