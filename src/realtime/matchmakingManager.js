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
const VALID_ROOM_PLAY_TYPES = new Set(["Custom", "Normal", "Ranked"]);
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

function maxRoomMembersFor(room) {
  if (room.playType && room.playType !== "Custom") {
    return room.teamMode === "2v2" ? 2 : 1;
  }
  return requiredPlayersForMode(room.teamMode);
}

function applyIncomingPlayerCosmetics(player, payload) {
  if (!player || !payload || typeof payload !== "object") return;
  if (Number.isInteger(payload.selectedCharacterId) && payload.selectedCharacterId >= 0) {
    player.selectedCharacterId = payload.selectedCharacterId;
  }
  if (Number.isInteger(payload.avatarFrameIndex) && payload.avatarFrameIndex >= 0 && payload.avatarFrameIndex <= 15) {
    player.avatarFrameIndex = payload.avatarFrameIndex;
  }
  if (Number.isInteger(payload.avatarStyleIndex) && payload.avatarStyleIndex >= 0) {
    player.avatarStyleIndex = payload.avatarStyleIndex;
  }
}

function generateRoomCode() {
  for (let attempt = 0; attempt < 30; attempt++) {
    const code = String(crypto.randomInt(100000, 1000000));
    if (!customRooms.has(code)) return code;
  }
  return String(Date.now()).slice(-6);
}

function removeFromQueue(playerId) {
  const key = playerQueueKey.get(playerId);
  if (!key) return false;
  playerQueueKey.delete(playerId);

  const list = queues.get(key);
  if (list) {
    const idx = list.findIndex((entry) =>
      Array.isArray(entry.players)
        ? entry.players.some((p) => p.id === playerId)
        : entry.player?.id === playerId,
    );
    if (idx >= 0) {
      const removed = list.splice(idx, 1)[0];
      if (Array.isArray(removed.players)) {
        for (const p of removed.players) {
          playerQueueKey.delete(p.id);
        }
      }
      if (removed.partyCode && customRooms.has(removed.partyCode)) {
        const room = customRooms.get(removed.partyCode);
        if (room.isSearching) {
          room.isSearching = false;
          broadcastCustomRoom(room);
        }
      }
    }
    if (list.length === 0) queues.delete(key);
  }
  return true;
}

function formatCustomRoom(room) {
  return {
    roomCode: room.code,
    hostId: room.hostId,
    playType: room.playType || "Custom",
    teamMode: room.teamMode,
    mapId: room.mapId,
    customConfig: room.customConfig,
    isSearching: Boolean(room.isSearching),
    maxPlayers: maxRoomMembersFor(room),
    members: room.members.map((m) => ({
      ...m.player,
      team: m.team,
      isHost: m.player.id === room.hostId,
      isReady: m.player.id === room.hostId ? true : Boolean(m.isReady),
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

export function notifyCustomRoomPlayerUpdated(playerId) {
  const code = playerCustomCode.get(playerId);
  if (!code) return false;
  const room = customRooms.get(code);
  if (!room) return false;
  broadcastCustomRoom(room);
  return true;
}

function leaveCustomRoom(playerId) {
  clearCustomDisconnectTimer(playerId);
  const code = playerCustomCode.get(playerId);
  if (!code) return false;
  playerCustomCode.delete(playerId);

  const room = customRooms.get(code);
  if (!room) return false;

  if (room.isSearching) {
    for (const m of room.members) {
      removeFromQueue(m.player.id);
    }
    room.isSearching = false;
  }

  room.members = room.members.filter((m) => m.player.id !== playerId);
  if (room.members.length === 0) {
    customRooms.delete(code);
    return true;
  }

  if (room.hostId === playerId) {
    room.hostId = room.members[0].player.id;
    room.members[0].isReady = true;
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

function tryPickTeamEntries(list, targetSize, usedIndices) {
  const chosen = [];
  let sum = 0;
  for (let i = 0; i < list.length; i++) {
    if (usedIndices.has(i)) continue;
    const size = Array.isArray(list[i].players) ? list[i].players.length : 1;
    if (sum + size <= targetSize) {
      chosen.push(i);
      sum += size;
      if (sum === targetSize) return chosen;
    }
  }
  return null;
}

function tryFormMatchFromQueue(queueKey) {
  const list = queues.get(queueKey);
  if (!list) return;

  const [playType, teamMode] = queueKey.split(":");
  const perTeam = requiredPlayersForMode(teamMode) / 2;

  while (true) {
    const used = new Set();
    const team1Indices = tryPickTeamEntries(list, perTeam, used);
    if (!team1Indices) break;
    for (const idx of team1Indices) used.add(idx);

    const team2Indices = tryPickTeamEntries(list, perTeam, used);
    if (!team2Indices) break;
    for (const idx of team2Indices) used.add(idx);

    const team1Entries = team1Indices.map((idx) => list[idx]);
    const team2Entries = team2Indices.map((idx) => list[idx]);

    // Remove matched entries from queue in descending index order
    const allSortedDesc = [...used].sort((a, b) => b - a);
    for (const idx of allSortedDesc) {
      list.splice(idx, 1);
    }

    const players = [];
    const matchedPartyCodes = new Set();
    let mapId = "map_cho_dau_moi";

    const unpackEntries = (entries, teamNum) => {
      for (const entry of entries) {
        if (entry.mapId && mapId === "map_cho_dau_moi") {
          mapId = entry.mapId;
        }
        if (entry.partyCode) matchedPartyCodes.add(entry.partyCode);
        const members = Array.isArray(entry.players)
          ? entry.players
          : [entry.player];
        for (const p of members) {
          playerQueueKey.delete(p.id);
          players.push({ player: p, team: teamNum });
        }
      }
    };

    unpackEntries(team1Entries, 1);
    unpackEntries(team2Entries, 2);

    // Giải phóng phòng tổ đội khi đã ghép được trận để mở MatchFoundOverlay
    for (const pCode of matchedPartyCodes) {
      const partyRoom = customRooms.get(pCode);
      if (partyRoom) {
        partyRoom.isSearching = false;
        customRooms.delete(pCode);
        for (const m of partyRoom.members) {
          clearCustomDisconnectTimer(m.player.id);
          playerCustomCode.delete(m.player.id);
        }
      }
    }

    const pendingId = crypto.randomUUID();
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

      applyIncomingPlayerCosmetics(player, payload);

      const playType = VALID_ROOM_PLAY_TYPES.has(payload.playType)
        ? payload.playType
        : "Custom";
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

      const customConfig = normalizeCustomConfig(payload.customConfig);

      const code = generateRoomCode();
      const room = {
        code,
        hostId: player.id,
        playType,
        teamMode,
        mapId,
        customConfig,
        isSearching: false,
        teamConversationId: null,
        members: [{ player, team: 1, isReady: true }],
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

      applyIncomingPlayerCosmetics(player, payload);

      const code =
        typeof payload.roomCode === "string"
          ? payload.roomCode.trim().toUpperCase()
          : "";
      const room = customRooms.get(code);
      if (!room) {
        sendToSocket(ws, "error", { message: "Không tìm thấy mã phòng này!" });
        return true;
      }

      if (room.isSearching) {
        sendToSocket(ws, "error", { message: "Tổ đội này đang tìm trận!" });
        return true;
      }

      if (room.playType === "Ranked" && player.level < RANK_REQUIRED_LEVEL) {
        sendToSocket(ws, "error", {
          message: "Phòng Xếp hạng yêu cầu đạt cấp 10!",
        });
        return true;
      }

      const maxPlayers = maxRoomMembersFor(room);
      if (room.members.length >= maxPlayers) {
        sendToSocket(ws, "error", { message: "Phòng đã đủ người!" });
        return true;
      }

      let assignedTeam = 1;
      if (room.playType === "Custom") {
        const team1Count = room.members.filter((m) => m.team === 1).length;
        const team2Count = room.members.filter((m) => m.team === 2).length;
        assignedTeam = team1Count <= team2Count ? 1 : 2;
      }

      room.members.push({ player, team: assignedTeam, isReady: false });
      playerCustomCode.set(player.id, code);
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_switch_team": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || room.playType !== "Custom") return true;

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

    case "custom_toggle_ready": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || room.isSearching) return true;

      const member = room.members.find((m) => m.player.id === player.id);
      if (!member || member.player.id === room.hostId) return true;

      member.isReady = !member.isReady;
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_sync_profile": {
      applyIncomingPlayerCosmetics(player, payload);
      notifyCustomRoomPlayerUpdated(player.id);
      return true;
    }

    case "custom_update_settings": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || room.playType !== "Custom") return true;

      if (room.hostId !== player.id) {
        sendToSocket(ws, "error", {
          message: "Chỉ chủ phòng mới có quyền thay đổi cài đặt phòng!",
        });
        return true;
      }

      const nextTeamMode = VALID_TEAM_MODES.has(payload.teamMode)
        ? payload.teamMode
        : room.teamMode;
      const nextMaxPerTeam = requiredPlayersForMode(nextTeamMode) / 2;
      if (room.members.length > nextMaxPerTeam * 2) {
        sendToSocket(ws, "error", {
          message: "Số người hiện tại vượt quá giới hạn của chế độ này!",
        });
        return true;
      }

      if (nextTeamMode !== room.teamMode) {
        room.teamMode = nextTeamMode;
        // Cân bằng lại 2 đội nếu thu gọn 2v2 -> 1v1
        let t1 = 0;
        let t2 = 0;
        for (const m of room.members) {
          if (m.team === 1 && t1 < nextMaxPerTeam) {
            t1++;
          } else if (m.team === 2 && t2 < nextMaxPerTeam) {
            t2++;
          } else if (t1 < nextMaxPerTeam) {
            m.team = 1;
            t1++;
          } else {
            m.team = 2;
            t2++;
          }
        }
      }

      if (typeof payload.mapId === "string" && payload.mapId.trim()) {
        room.mapId = payload.mapId.trim();
      }
      if (payload.customConfig && typeof payload.customConfig === "object") {
        room.customConfig = normalizeCustomConfig(payload.customConfig);
      }

      broadcastCustomRoom(room);
      return true;
    }

    case "custom_invite": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room) {
        sendToSocket(ws, "error", {
          message: "Bạn chưa ở trong phòng!",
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
        playType: room.playType || "Custom",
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
          message: "Chỉ chủ phòng mới có quyền bắt đầu!",
        });
        return true;
      }

      const unreadyMember = room.members.find(
        (m) => m.player.id !== room.hostId && !m.isReady,
      );
      if (unreadyMember) {
        sendToSocket(ws, "error", {
          message: `${unreadyMember.player.displayName} chưa bấm Sẵn sàng!`,
        });
        return true;
      }

      // Phòng Tổ đội (Đấu Thường / Xếp Hạng): đưa cả tổ đội vào hàng đợi ghép trận
      if (room.playType && room.playType !== "Custom") {
        if (room.isSearching) return true;
        const queueKey = `${room.playType}:${room.teamMode}`;
        if (!queues.has(queueKey)) queues.set(queueKey, []);
        queues.get(queueKey).push({
          players: room.members.map((m) => m.player),
          mapId: room.mapId,
          partyCode: room.code,
          joinedAt: Date.now(),
        });
        for (const m of room.members) {
          playerQueueKey.set(m.player.id, queueKey);
        }
        room.isSearching = true;
        broadcastCustomRoom(room);
        tryFormMatchFromQueue(queueKey);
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

    case "custom_cancel_search": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || !room.isSearching) return true;

      for (const m of room.members) {
        removeFromQueue(m.player.id);
      }
      room.isSearching = false;
      broadcastCustomRoom(room);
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
