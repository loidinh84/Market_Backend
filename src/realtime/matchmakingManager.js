import crypto from "crypto";
import {
  sendToSocket,
  sendToPlayer,
  isPlayerOnline,
  registerConnectHandler,
  registerMessageHandler,
  registerDisconnectHandler,
} from "./wsServer.js";

const RANK_REQUIRED_LEVEL = 10;
const READY_CHECK_TIMEOUT_MS = 15 * 1000;
const CUSTOM_DISCONNECT_GRACE_MS = 15 * 1000;
const VALID_PLAY_TYPES = new Set(["Normal", "Ranked"]);
const VALID_TEAM_MODES = new Set(["1v1", "2v2"]);

const queues = new Map();
const playerQueueKey = new Map();
const pendingMatches = new Map();
const playerPendingId = new Map();
const customRooms = new Map();
const playerCustomCode = new Map();
const customDisconnectTimers = new Map();

let onMatchReadyCallback = null;
let isPlayerInBattleFn = () => false;

function requiredPlayersForMode(teamMode) {
  return teamMode === "2v2" ? 4 : 2;
}

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += chars[crypto.randomInt(0, chars.length)];
    }
    if (!customRooms.has(code)) return code;
  }
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function removeFromQueue(playerId) {
  const key = playerQueueKey.get(playerId);
  if (!key) return false;
  playerQueueKey.delete(playerId);

  const list = queues.get(key);
  if (list) {
    const idx = list.findIndex((entry) => entry.player.id === playerId);
    if (idx >= 0) list.splice(idx, 1);
    if (list.length === 0) queues.delete(key);
  }
  return true;
}

function formatCustomRoom(room) {
  return {
    roomCode: room.code,
    hostId: room.hostId,
    teamMode: room.teamMode,
    mapId: room.mapId,
    customConfig: room.customConfig,
    maxPlayers: requiredPlayersForMode(room.teamMode),
    members: room.members.map((m) => ({
      ...m.player,
      team: m.team,
      isHost: m.player.id === room.hostId,
    })),
  };
}

function broadcastCustomRoom(room, type = "custom_room_updated") {
  const snapshot = formatCustomRoom(room);
  for (const m of room.members) {
    sendToPlayer(m.player.id, type, snapshot);
  }
}

function clearCustomDisconnectTimer(playerId) {
  const timer = customDisconnectTimers.get(playerId);
  if (timer) {
    clearTimeout(timer);
    customDisconnectTimers.delete(playerId);
  }
}

function normalizeCustomConfig(raw) {
  if (!raw || typeof raw !== "object") return {};
  const spectatorRaw =
    raw.spectatorCount !== undefined ? raw.spectatorCount : raw.spectatorSeats;
  const isPrivateRaw =
    raw.isPrivate !== undefined ? raw.isPrivate : raw.privateRoom;
  const matchMinutes = Number.isFinite(Number(raw.matchMinutes))
    ? Math.max(0, Math.min(99, Math.trunc(Number(raw.matchMinutes))))
    : 5;
  const startingRedRadish = Number.isFinite(Number(raw.startingRedRadish))
    ? Number(raw.startingRedRadish) < 0
      ? -1
      : Math.min(999, Math.trunc(Number(raw.startingRedRadish)))
    : 0;
  const startingWhiteRadish = Number.isFinite(Number(raw.startingWhiteRadish))
    ? Number(raw.startingWhiteRadish) < 0
      ? -1
      : Math.min(999, Math.trunc(Number(raw.startingWhiteRadish)))
    : 0;
  const spectatorCount = Number.isFinite(Number(spectatorRaw))
    ? Math.max(0, Math.min(6, Math.trunc(Number(spectatorRaw))))
    : 2;

  return {
    spectatorCount,
    matchMinutes,
    startingRedRadish,
    startingWhiteRadish,
    allowConsumables:
      raw.allowConsumables === undefined ? true : Boolean(raw.allowConsumables),
    isPrivate: Boolean(isPrivateRaw),
  };
}

function leaveCustomRoom(playerId) {
  clearCustomDisconnectTimer(playerId);
  const code = playerCustomCode.get(playerId);
  if (!code) return false;
  playerCustomCode.delete(playerId);

  const room = customRooms.get(code);
  if (!room) return false;

  room.members = room.members.filter((m) => m.player.id !== playerId);
  if (room.members.length === 0) {
    customRooms.delete(code);
    return true;
  }

  if (room.hostId === playerId) {
    room.hostId = room.members[0].player.id;
  }
  broadcastCustomRoom(room);
  return true;
}

function cancelPendingMatch(pendingId, reason, declinedById = null) {
  const pending = pendingMatches.get(pendingId);
  if (!pending) return;

  clearTimeout(pending.timer);
  pendingMatches.delete(pendingId);

  for (const member of pending.players) {
    playerPendingId.delete(member.player.id);
    sendToPlayer(member.player.id, "match_cancelled", {
      pendingId,
      reason,
      declinedByMe: member.player.id === declinedById,
    });
  }
}

function tryFormMatchFromQueue(queueKey) {
  const list = queues.get(queueKey);
  if (!list) return;

  const [playType, teamMode] = queueKey.split(":");
  const needed = requiredPlayersForMode(teamMode);

  while (list.length >= needed) {
    const picked = list.splice(0, needed);
    for (const entry of picked) {
      playerQueueKey.delete(entry.player.id);
    }

    const pendingId = crypto.randomUUID();
    const mapId = picked[0].mapId || "map_cho_dau_moi";
    const players = picked.map((entry, idx) => ({
      player: entry.player,
      team: idx % 2 === 0 ? 1 : 2,
    }));

    const pending = {
      id: pendingId,
      playType,
      teamMode,
      mapId,
      customConfig: null,
      players,
      acceptedIds: new Set(),
      timer: setTimeout(() => {
        cancelPendingMatch(
          pendingId,
          "Một người chơi không xác nhận kịp thời gian!",
        );
      }, READY_CHECK_TIMEOUT_MS),
    };

    pendingMatches.set(pendingId, pending);
    for (const m of players) {
      playerPendingId.set(m.player.id, pendingId);
      sendToPlayer(m.player.id, "match_found", {
        pendingId,
        playType,
        teamMode,
        mapId,
        yourTeam: m.team,
        timeoutSeconds: Math.round(READY_CHECK_TIMEOUT_MS / 1000),
        players: players.map((p) => ({
          ...p.player,
          team: p.team,
        })),
      });
    }
  }

  if (list.length === 0) queues.delete(queueKey);
}

async function finalizeMatchLaunch({
  playType,
  teamMode,
  mapId,
  customConfig = null,
  players,
}) {
  if (onMatchReadyCallback) {
    await onMatchReadyCallback({
      playType,
      teamMode,
      mapId,
      customConfig,
      players,
    });
    return;
  }

  for (const m of players) {
    sendToPlayer(m.player.id, "match_ready", {
      playType,
      teamMode,
      mapId,
      yourTeam: m.team,
      players: players.map((p) => ({ ...p.player, team: p.team })),
    });
  }
}

function isPlayerBusy(playerId) {
  return (
    playerQueueKey.has(playerId) ||
    playerPendingId.has(playerId) ||
    playerCustomCode.has(playerId) ||
    isPlayerInBattleFn(playerId)
  );
}

async function handleMessage(ws, type, payload) {
  const player = ws.player;
  if (!player) return false;

  switch (type) {
    case "queue_join": {
      const playType = VALID_PLAY_TYPES.has(payload.playType)
        ? payload.playType
        : "Normal";
      const teamMode = VALID_TEAM_MODES.has(payload.teamMode)
        ? payload.teamMode
        : "1v1";
      const mapId =
        typeof payload.mapId === "string" && payload.mapId.trim()
          ? payload.mapId.trim()
          : "map_cho_dau_moi";

      if (playType === "Ranked" && player.level < RANK_REQUIRED_LEVEL) {
        sendToSocket(ws, "error", {
          message: "Chế độ Xếp hạng yêu cầu đạt cấp 10!",
        });
        return true;
      }

      if (isPlayerBusy(player.id)) {
        sendToSocket(ws, "error", {
          message: "Bạn đang ở trong hàng đợi, phòng chờ hoặc trận đấu khác!",
        });
        return true;
      }

      const queueKey = `${playType}:${teamMode}`;
      if (!queues.has(queueKey)) queues.set(queueKey, []);
      queues.get(queueKey).push({
        player,
        mapId,
        joinedAt: Date.now(),
      });
      playerQueueKey.set(player.id, queueKey);

      sendToSocket(ws, "queue_joined", {
        playType,
        teamMode,
        mapId,
        queueSize: queues.get(queueKey).length,
      });

      tryFormMatchFromQueue(queueKey);
      return true;
    }

    case "queue_cancel": {
      removeFromQueue(player.id);
      sendToSocket(ws, "queue_cancelled", {});
      return true;
    }

    case "match_accept": {
      const pendingId = payload.pendingId || playerPendingId.get(player.id);
      const pending = pendingId ? pendingMatches.get(pendingId) : null;
      if (!pending) {
        sendToSocket(ws, "error", { message: "Trận chờ không còn tồn tại!" });
        return true;
      }

      const isMember = pending.players.some((m) => m.player.id === player.id);
      if (!isMember) {
        sendToSocket(ws, "error", {
          message: "Bạn không thuộc trận chờ này!",
        });
        return true;
      }

      pending.acceptedIds.add(player.id);
      for (const m of pending.players) {
        sendToPlayer(m.player.id, "match_accept_progress", {
          pendingId: pending.id,
          acceptedCount: pending.acceptedIds.size,
          totalCount: pending.players.length,
        });
      }

      if (pending.acceptedIds.size >= pending.players.length) {
        clearTimeout(pending.timer);
        pendingMatches.delete(pending.id);
        for (const m of pending.players) {
          playerPendingId.delete(m.player.id);
        }
        await finalizeMatchLaunch({
          playType: pending.playType,
          teamMode: pending.teamMode,
          mapId: pending.mapId,
          customConfig: pending.customConfig,
          players: pending.players,
        });
      }
      return true;
    }

    case "match_decline": {
      const pendingId = payload.pendingId || playerPendingId.get(player.id);
      const pending = pendingId ? pendingMatches.get(pendingId) : null;
      if (!pending) return true;

      const isMember = pending.players.some((m) => m.player.id === player.id);
      if (!isMember) {
        sendToSocket(ws, "error", {
          message: "Bạn không thuộc trận chờ này!",
        });
        return true;
      }

      cancelPendingMatch(
        pending.id,
        "Một người chơi đã từ chối trận đấu!",
        player.id,
      );
      return true;
    }

    case "custom_create": {
      if (isPlayerBusy(player.id)) {
        sendToSocket(ws, "error", {
          message: "Hãy rời hàng đợi hoặc phòng hiện tại trước khi tạo phòng!",
        });
        return true;
      }

      const teamMode = VALID_TEAM_MODES.has(payload.teamMode)
        ? payload.teamMode
        : "1v1";
      const mapId =
        typeof payload.mapId === "string" && payload.mapId.trim()
          ? payload.mapId.trim()
          : "map_cho_dau_moi";
      const customConfig = normalizeCustomConfig(payload.customConfig);

      const code = generateRoomCode();
      const room = {
        code,
        hostId: player.id,
        teamMode,
        mapId,
        customConfig,
        teamConversationId: null,
        members: [{ player, team: 1 }],
      };

      customRooms.set(code, room);
      playerCustomCode.set(player.id, code);
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_join": {
      if (isPlayerBusy(player.id)) {
        sendToSocket(ws, "error", {
          message: "Bạn đang ở trong phòng hoặc hàng đợi khác!",
        });
        return true;
      }

      const code =
        typeof payload.roomCode === "string"
          ? payload.roomCode.trim().toUpperCase()
          : "";
      const room = customRooms.get(code);
      if (!room) {
        sendToSocket(ws, "error", { message: "Không tìm thấy mã phòng này!" });
        return true;
      }

      const maxPlayers = requiredPlayersForMode(room.teamMode);
      if (room.members.length >= maxPlayers) {
        sendToSocket(ws, "error", { message: "Phòng đã đủ người!" });
        return true;
      }

      const team1Count = room.members.filter((m) => m.team === 1).length;
      const team2Count = room.members.filter((m) => m.team === 2).length;
      const assignedTeam = team1Count <= team2Count ? 1 : 2;

      room.members.push({ player, team: assignedTeam });
      playerCustomCode.set(player.id, code);
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_switch_team": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room) return true;

      const member = room.members.find((m) => m.player.id === player.id);
      if (!member) return true;

      const targetTeam = member.team === 1 ? 2 : 1;
      const maxPerTeam = requiredPlayersForMode(room.teamMode) / 2;
      const targetCount = room.members.filter(
        (m) => m.team === targetTeam,
      ).length;

      if (targetCount >= maxPerTeam) {
        sendToSocket(ws, "error", { message: "Đội bên kia đã đầy!" });
        return true;
      }

      member.team = targetTeam;
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_invite": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room) {
        sendToSocket(ws, "error", {
          message: "Bạn chưa ở trong phòng Custom!",
        });
        return true;
      }

      const targetPlayerId =
        typeof payload.targetPlayerId === "string"
          ? payload.targetPlayerId.trim()
          : "";
      if (!targetPlayerId || !isPlayerOnline(targetPlayerId)) {
        sendToSocket(ws, "error", {
          message: "Người chơi này hiện không trực tuyến!",
        });
        return true;
      }

      sendToPlayer(targetPlayerId, "custom_invite_received", {
        roomCode: room.code,
        hostName: player.displayName,
        hostCode: player.playerCode,
        teamMode: room.teamMode,
        mapId: room.mapId,
      });
      sendToSocket(ws, "custom_invite_sent", { targetPlayerId });
      return true;
    }

    case "custom_leave": {
      leaveCustomRoom(player.id);
      sendToSocket(ws, "custom_left", {});
      return true;
    }

    case "custom_kick": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room) return true;

      if (room.hostId !== player.id) {
        sendToSocket(ws, "error", {
          message: "Chỉ chủ phòng mới có quyền mời người chơi ra khỏi phòng!",
        });
        return true;
      }

      const targetPlayerId =
        typeof payload.targetPlayerId === "string"
          ? payload.targetPlayerId.trim()
          : "";
      if (!targetPlayerId || targetPlayerId === player.id) {
        return true;
      }

      const targetMember = room.members.find(
        (m) => m.player.id === targetPlayerId,
      );
      if (!targetMember) {
        sendToSocket(ws, "error", {
          message: "Người chơi không còn trong phòng!",
        });
        return true;
      }

      clearCustomDisconnectTimer(targetPlayerId);
      playerCustomCode.delete(targetPlayerId);
      room.members = room.members.filter((m) => m.player.id !== targetPlayerId);

      sendToPlayer(targetPlayerId, "custom_kicked", {
        roomCode: room.code,
        reason: "Bạn đã bị chủ phòng mời ra khỏi phòng Custom!",
      });
      sendToPlayer(targetPlayerId, "custom_left", {});
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_start": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room) return true;

      if (room.hostId !== player.id) {
        sendToSocket(ws, "error", {
          message: "Chỉ chủ phòng mới có quyền bắt đầu trận!",
        });
        return true;
      }

      const hasTeam1 = room.members.some((m) => m.team === 1);
      const hasTeam2 = room.members.some((m) => m.team === 2);
      if (!hasTeam1 || !hasTeam2) {
        sendToSocket(ws, "error", {
          message: "Cần ít nhất 1 người ở mỗi đội để bắt đầu trận!",
        });
        return true;
      }

      customRooms.delete(code);
      for (const m of room.members) {
        clearCustomDisconnectTimer(m.player.id);
        playerCustomCode.delete(m.player.id);
      }

      await finalizeMatchLaunch({
        playType: "Custom",
        teamMode: room.teamMode,
        mapId: room.mapId,
        customConfig: room.customConfig,
        players: room.members,
      });
      return true;
    }

    default:
      return false;
  }
}

function handleConnect(playerId, ws) {
  clearCustomDisconnectTimer(playerId);
  const code = playerCustomCode.get(playerId);
  const room = code ? customRooms.get(code) : null;
  if (!room) return;

  const member = room.members.find((m) => m.player.id === playerId);
  if (member && ws?.player) {
    member.player = ws.player;
  }
  sendToPlayer(playerId, "custom_room_updated", formatCustomRoom(room));
}

function handleDisconnect(playerId) {
  removeFromQueue(playerId);

  const pendingId = playerPendingId.get(playerId);
  if (pendingId) {
    cancelPendingMatch(pendingId, "Một người chơi vừa mất kết nối!", playerId);
  }

  const code = playerCustomCode.get(playerId);
  if (code && customRooms.has(code)) {
    clearCustomDisconnectTimer(playerId);
    const timer = setTimeout(() => {
      customDisconnectTimers.delete(playerId);
      if (!isPlayerOnline(playerId)) {
        leaveCustomRoom(playerId);
      }
    }, CUSTOM_DISCONNECT_GRACE_MS);
    customDisconnectTimers.set(playerId, timer);
  }
}

export function getPlayerCustomRoomContext(playerId) {
  const code = playerCustomCode.get(playerId);
  const room = code ? customRooms.get(code) : null;
  if (!room) return null;

  return {
    scope: "custom_room",
    roomCode: room.code,
    teamMode: room.teamMode,
    mapId: room.mapId,
    matchId: null,
    team: room.members.find((m) => m.player.id === playerId)?.team ?? 1,
    teamConversationId: room.teamConversationId ?? null,
    memberIds: room.members.map((m) => m.player.id),
    setTeamConversationId(convId) {
      room.teamConversationId = convId;
    },
  };
}

export function initMatchmaking({
  onMatchReady = null,
  isPlayerInBattle = () => false,
} = {}) {
  onMatchReadyCallback = onMatchReady;
  isPlayerInBattleFn = isPlayerInBattle;
  registerConnectHandler(handleConnect);
  registerMessageHandler(handleMessage);
  registerDisconnectHandler(handleDisconnect);
}
