import crypto from "crypto";
import prisma from "../config/db.js";
import {
  sendToSocket,
  sendToPlayer,
  isPlayerOnline,
  registerConnectHandler,
  registerMessageHandler,
  registerDisconnectHandler,
} from "./wsServer.js";
import { normalizeMapIdForTeamMode } from "../utils/mapCatalog.js";
import {
  RematchHistoryTracker,
  DodgePenaltyTracker,
  computeTicketMmr,
  findBestMatchInQueue,
} from "./matchmakingEngine.js";

const RANK_REQUIRED_LEVEL = 10;
const READY_CHECK_TIMEOUT_MS = 15 * 1000;
const CUSTOM_DISCONNECT_GRACE_MS = 15 * 1000;
const QUEUE_SWEEP_INTERVAL_MS = 2 * 1000;
const VALID_PLAY_TYPES = new Set(["Normal", "Ranked"]);
const VALID_ROOM_PLAY_TYPES = new Set(["Custom", "Normal", "Ranked"]);
const VALID_TEAM_MODES = new Set(["1v1", "2v2"]);

const queues = new Map(); // queueKey -> Ticket[]
const playerQueueKey = new Map(); // playerId -> queueKey
const playerTicketId = new Map(); // playerId -> ticketId
const pendingMatches = new Map(); // pendingId -> PendingMatch
const playerPendingId = new Map(); // playerId -> pendingId
const customRooms = new Map(); // roomCode -> Room
const playerCustomCode = new Map(); // playerId -> roomCode
const customDisconnectTimers = new Map(); // playerId -> Timeout

const rematchTracker = new RematchHistoryTracker();
const dodgeTracker = new DodgePenaltyTracker();
const customInviteCooldowns = new Map(); // `${senderId}:${targetId}` -> lastSentMs
const CUSTOM_INVITE_COOLDOWN_MS = 2500;

async function isBlockedBetween(playerA, playerB) {
  if (!playerA || !playerB || playerA === playerB) return false;
  const [low, high] = playerA < playerB ? [playerA, playerB] : [playerB, playerA];
  try {
    const row = await prisma.friendships.findUnique({
      where: {
        player_low_id_player_high_id: {
          player_low_id: low,
          player_high_id: high,
        },
      },
      select: { status: true },
    });
    return row?.status === "blocked";
  } catch {
    return false;
  }
}

async function getEffectivePenaltySeconds(playerId, nowMs = Date.now()) {
  const ramSec = dodgeTracker.getRemainingPenaltySeconds(playerId, nowMs);
  let dbSec = 0;
  try {
    const userRow = await prisma.users.findUnique({
      where: { id: playerId },
      select: { status: true, matchmaking_penalty_until: true },
    });
    if (userRow && userRow.status !== "active") {
      return {
        blocked: true,
        seconds: 0,
        reason: "Tài khoản của bạn hiện không ở trạng thái hoạt động!",
      };
    }
    if (userRow?.matchmaking_penalty_until) {
      const diffMs =
        new Date(userRow.matchmaking_penalty_until).getTime() - nowMs;
      if (diffMs > 0) dbSec = Math.ceil(diffMs / 1000);
    }
  } catch (err) {
    console.error("[Matchmaking] Failed to read DB penalty:", err);
  }
  return { blocked: false, seconds: Math.max(ramSec, dbSec), reason: null };
}

export function recordMatchLeavePenalty(playerId, nowMs = Date.now()) {
  if (!playerId) return null;
  return dodgeTracker.recordDodge(playerId, nowMs);
}

let onMatchReadyCallback = null;
let isPlayerInBattleFn = () => false;
let queueSweepTimer = null;

function requiredPlayersForMode(teamMode) {
  return teamMode === "2v2" ? 4 : 2;
}

function partyMaxPlayersForMode(teamMode) {
  return teamMode === "2v2" ? 2 : 1;
}

function isPartyRoom(room) {
  return Boolean(room && room.playType && room.playType !== "Custom");
}

function maxRoomMembersFor(room) {
  if (isPartyRoom(room)) {
    return partyMaxPlayersForMode(room.teamMode);
  }
  return requiredPlayersForMode(room.teamMode);
}

function applyIncomingPlayerCosmetics(player, payload) {
  if (!player || !payload || typeof payload !== "object") return;
  if (
    Number.isInteger(payload.selectedCharacterId) &&
    payload.selectedCharacterId >= 0
  ) {
    player.selectedCharacterId = payload.selectedCharacterId;
  }
  if (
    Number.isInteger(payload.avatarFrameIndex) &&
    payload.avatarFrameIndex >= 0 &&
    payload.avatarFrameIndex <= 50
  ) {
    player.avatarFrameIndex = payload.avatarFrameIndex;
  }
  if (
    Number.isInteger(payload.avatarStyleIndex) &&
    payload.avatarStyleIndex >= 0
  ) {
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

function createMemberRecord(player, team, payload = {}, isHost = false) {
  return {
    player,
    team,
    isReady: isHost,
    selectedCharacterId: Number.isFinite(Number(payload.selectedCharacterId))
      ? Math.trunc(Number(payload.selectedCharacterId))
      : 0,
    avatarFrameIndex: Number.isFinite(Number(payload.avatarFrameIndex))
      ? Math.trunc(Number(payload.avatarFrameIndex))
      : (player?.avatarFrameIndex ?? 0),
    avatarStyleIndex: Number.isFinite(Number(payload.avatarStyleIndex))
      ? Math.trunc(Number(payload.avatarStyleIndex))
      : (player?.avatarStyleIndex ?? 0),
  };
}

function removeTicketFromQueue(queueKey, ticketId) {
  const list = queues.get(queueKey);
  if (!list) return null;
  const idx = list.findIndex((t) => t.ticketId === ticketId);
  if (idx < 0) return null;
  const [removed] = list.splice(idx, 1);
  if (list.length === 0) queues.delete(queueKey);
  for (const m of removed.members) {
    if (playerTicketId.get(m.player.id) === ticketId) {
      playerTicketId.delete(m.player.id);
    }
    if (playerQueueKey.get(m.player.id) === queueKey) {
      playerQueueKey.delete(m.player.id);
    }
  }
  return removed;
}

function removeFromQueue(playerId) {
  const key = playerQueueKey.get(playerId);
  if (!key) return false;
  const tid = playerTicketId.get(playerId);
  if (tid) {
    const removed = removeTicketFromQueue(key, tid);
    if (removed?.partyRoomCode) {
      const room = customRooms.get(removed.partyRoomCode);
      if (room) {
        room.isSearching = false;
        room.searchStartedAt = null;
        room.activeTicketId = null;
        broadcastCustomRoom(room);
      }
    }
    return Boolean(removed);
  }
  playerQueueKey.delete(playerId);
  return true;
}

function cancelRoomSearch(room, notifyCancelled = true) {
  if (!room || !room.isSearching) return false;
  const queueKey = `${room.playType}:${room.teamMode}`;
  if (room.activeTicketId) {
    removeTicketFromQueue(queueKey, room.activeTicketId);
  }
  for (const m of room.members) {
    if (playerQueueKey.get(m.player.id) === queueKey) {
      playerQueueKey.delete(m.player.id);
    }
    playerTicketId.delete(m.player.id);
  }
  room.isSearching = false;
  room.searchStartedAt = null;
  room.activeTicketId = null;
  broadcastCustomRoom(room);
  if (notifyCancelled) {
    for (const m of room.members) {
      sendToPlayer(m.player.id, "queue_cancelled", {});
    }
  }
  return true;
}

function formatCustomRoom(room) {
  const maxPlayers = maxRoomMembersFor(room);
  return {
    roomCode: room.code,
    hostId: room.hostId,
    playType: room.playType || "Custom",
    teamMode: room.teamMode,
    mapId: room.mapId,
    customConfig: room.customConfig,
    isSearching: Boolean(room.isSearching),
    searchStartedAt: room.searchStartedAt ?? null,
    maxPlayers,
    members: room.members.map((m) => ({
      ...m.player,
      selectedCharacterId: m.selectedCharacterId ?? m.player.selectedCharacterId ?? 0,
      avatarFrameIndex: m.avatarFrameIndex ?? m.player.avatarFrameIndex ?? 0,
      avatarStyleIndex: m.avatarStyleIndex ?? m.player.avatarStyleIndex ?? 0,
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

function enqueueTicket(ticket) {
  const queueKey = `${ticket.playType}:${ticket.teamMode}`;
  if (!queues.has(queueKey)) queues.set(queueKey, []);
  const list = queues.get(queueKey);
  if (ticket.priority) {
    list.unshift(ticket);
  } else {
    list.push(ticket);
  }
  for (const m of ticket.members) {
    playerQueueKey.set(m.player.id, queueKey);
    playerTicketId.set(m.player.id, ticket.ticketId);
  }
  return list.length;
}

export function notifyCustomRoomPlayerUpdated(playerId) {
  const code = playerCustomCode.get(playerId);
  if (!code) return false;
  const room = customRooms.get(code);
  if (!room) return false;
  const member = room.members.find((m) => m.player.id === playerId);
  if (member && member.player) {
    if (Number.isInteger(member.player.selectedCharacterId)) {
      member.selectedCharacterId = member.player.selectedCharacterId;
    }
    if (Number.isInteger(member.player.avatarFrameIndex)) {
      member.avatarFrameIndex = member.player.avatarFrameIndex;
    }
    if (Number.isInteger(member.player.avatarStyleIndex)) {
      member.avatarStyleIndex = member.player.avatarStyleIndex;
    }
  }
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
    cancelRoomSearch(room, true);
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

function handlePendingMatchCancelled(pending, reason, offenderIdsSet) {
  if (!pendingMatches.has(pending.id)) return;

  clearTimeout(pending.timer);
  pendingMatches.delete(pending.id);

  for (const member of pending.players) {
    playerPendingId.delete(member.player.id);
  }

  const penaltyByPlayer = new Map();
  for (const offenderId of offenderIdsSet) {
    const rec = dodgeTracker.recordDodge(offenderId, Date.now());
    penaltyByPlayer.set(offenderId, rec.penaltySeconds);
  }

  const queueKey = `${pending.playType}:${pending.teamMode}`;
  let requeuedAny = false;

  const tickets = Array.isArray(pending.sourceTickets) ? pending.sourceTickets : [];
  for (const ticket of tickets) {
    const hasOffender = ticket.members.some((m) => offenderIdsSet.has(m.player.id));
    const allOnline = ticket.members.every((m) => isPlayerOnline(m.player.id));
    const partyRoom = ticket.partyRoomCode ? customRooms.get(ticket.partyRoomCode) : null;

    const canRequeue = !hasOffender && allOnline && (!ticket.partyRoomCode || Boolean(partyRoom));
    if (canRequeue) {
      const nextTicket = {
        ...ticket,
        priority: true,
      };
      const queueSize = enqueueTicket(nextTicket);
      requeuedAny = true;

      if (partyRoom) {
        partyRoom.isSearching = true;
        partyRoom.activeTicketId = nextTicket.ticketId;
        if (!partyRoom.searchStartedAt) partyRoom.searchStartedAt = nextTicket.joinedAt;
        broadcastCustomRoom(partyRoom);
      }

      for (const m of nextTicket.members) {
        sendToPlayer(m.player.id, "match_cancelled", {
          pendingId: pending.id,
          reason: `${reason} Đã ưu tiên đưa bạn về đầu hàng đợi!`,
          declinedByMe: false,
          requeued: true,
          penaltySeconds: 0,
        });
        sendToPlayer(m.player.id, "queue_joined", {
          playType: nextTicket.playType,
          teamMode: nextTicket.teamMode,
          mapId: nextTicket.mapId,
          queueSize,
          requeued: true,
        });
      }
    } else {
      if (partyRoom) {
        partyRoom.isSearching = false;
        partyRoom.searchStartedAt = null;
        partyRoom.activeTicketId = null;
        broadcastCustomRoom(partyRoom);
      }

      for (const m of ticket.members) {
        const isOffender = offenderIdsSet.has(m.player.id);
        const penSec = penaltyByPlayer.get(m.player.id) ?? 0;
        const msg = isOffender && penSec > 0
          ? `${reason} Tạm khóa tìm trận ${penSec}s.`
          : reason;
        sendToPlayer(m.player.id, "match_cancelled", {
          pendingId: pending.id,
          reason: msg,
          declinedByMe: isOffender,
          requeued: false,
          penaltySeconds: isOffender ? penSec : 0,
        });
      }
    }
  }

  if (requeuedAny) {
    tryFormMatchFromQueue(queueKey);
  }
}

function tryFormMatchFromQueue(queueKey) {
  const list = queues.get(queueKey);
  if (!list || list.length === 0) return;

  const [playType, teamMode] = queueKey.split(":");
  const nowMs = Date.now();

  while (list.length >= 2) {
    const match = findBestMatchInQueue(list, {
      teamMode,
      playType,
      nowMs,
      recentOpponentsMap: rematchTracker,
    });
    if (!match) break;

    for (const ticket of match.pickedTickets) {
      removeTicketFromQueue(queueKey, ticket.ticketId);
      if (ticket.partyRoomCode) {
        const room = customRooms.get(ticket.partyRoomCode);
        if (room) {
          room.activeTicketId = null;
        }
      }
    }

    const pendingId = crypto.randomUUID();
    const mapId = normalizeMapIdForTeamMode(match.pickedTickets[0].mapId, teamMode);
    const players = [
      ...match.team1Members.map((m) => ({
        player: m.player,
        team: 1,
        selectedCharacterId: m.selectedCharacterId ?? m.player.selectedCharacterId ?? 0,
        avatarFrameIndex: m.avatarFrameIndex ?? m.player.avatarFrameIndex ?? 0,
        avatarStyleIndex: m.avatarStyleIndex ?? m.player.avatarStyleIndex ?? 0,
      })),
      ...match.team2Members.map((m) => ({
        player: m.player,
        team: 2,
        selectedCharacterId: m.selectedCharacterId ?? m.player.selectedCharacterId ?? 0,
        avatarFrameIndex: m.avatarFrameIndex ?? m.player.avatarFrameIndex ?? 0,
        avatarStyleIndex: m.avatarStyleIndex ?? m.player.avatarStyleIndex ?? 0,
      })),
    ];

    const pending = {
      id: pendingId,
      playType,
      teamMode,
      mapId,
      customConfig: null,
      composition: match.composition,
      mmrDiff: match.mmrDiff,
      sourceTickets: match.pickedTickets,
      players,
      acceptedIds: new Set(),
      timer: setTimeout(() => {
        const offenders = new Set(
          players
            .map((p) => p.player.id)
            .filter((id) => !pending.acceptedIds.has(id)),
        );
        handlePendingMatchCancelled(
          pending,
          "Một người chơi không xác nhận kịp thời gian!",
          offenders,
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
        composition: match.composition,
        timeoutSeconds: Math.round(READY_CHECK_TIMEOUT_MS / 1000),
        players: players.map((p) => ({
          ...p.player,
          selectedCharacterId: p.selectedCharacterId ?? 0,
          avatarFrameIndex: p.avatarFrameIndex ?? p.player.avatarFrameIndex ?? 0,
          avatarStyleIndex: p.avatarStyleIndex ?? p.player.avatarStyleIndex ?? 0,
          team: p.team,
        })),
      });
    }

    // Defensive check so loop terminates cleanly if no tickets were picked
    if (!match.pickedTickets || match.pickedTickets.length === 0) break;
  }

  if (list.length === 0) queues.delete(queueKey);
}

function sweepAllQueues() {
  for (const queueKey of [...queues.keys()]) {
    tryFormMatchFromQueue(queueKey);
  }
}

async function finalizeMatchLaunch({
  playType,
  teamMode,
  mapId,
  customConfig = null,
  players,
}) {
  const t1 = players.filter((p) => p.team === 1).map((p) => p.player.id);
  const t2 = players.filter((p) => p.team === 2).map((p) => p.player.id);
  rematchTracker.recordMatch(t1, t2, Date.now());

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
      const mapId = normalizeMapIdForTeamMode(payload.mapId, teamMode);

      if (playType === "Ranked" && player.level < RANK_REQUIRED_LEVEL) {
        sendToSocket(ws, "error", {
          message: "Chế độ Xếp hạng yêu cầu đạt cấp 10!",
        });
        return true;
      }

      const penalty = await getEffectivePenaltySeconds(player.id, Date.now());
      if (penalty.blocked) {
        sendToSocket(ws, "error", { message: penalty.reason });
        return true;
      }
      if (penalty.seconds > 0) {
        sendToSocket(ws, "error", {
          message: `Bạn đang bị tạm khóa tìm trận còn ${penalty.seconds} giây!`,
        });
        return true;
      }

      if (isPlayerBusy(player.id)) {
        sendToSocket(ws, "error", {
          message: "Bạn đang ở trong hàng đợi, phòng chờ hoặc trận đấu khác!",
        });
        return true;
      }

      const members = [createMemberRecord(player, 1, payload, true)];
      const ticket = {
        ticketId: crypto.randomUUID(),
        playType,
        teamMode,
        mapId,
        partyRoomCode: null,
        members,
        size: 1,
        mmr: computeTicketMmr(members, playType),
        joinedAt: Date.now(),
        priority: false,
      };
      const queueSize = enqueueTicket(ticket);

      sendToSocket(ws, "queue_joined", {
        playType,
        teamMode,
        mapId,
        queueSize,
        requeued: false,
      });

      tryFormMatchFromQueue(`${playType}:${teamMode}`);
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
        // Close any Party Rooms whose members just launched into battle
        for (const ticket of pending.sourceTickets || []) {
          if (!ticket.partyRoomCode) continue;
          const partyRoom = customRooms.get(ticket.partyRoomCode);
          if (!partyRoom) continue;
          customRooms.delete(ticket.partyRoomCode);
          for (const pm of partyRoom.members) {
            clearCustomDisconnectTimer(pm.player.id);
            playerCustomCode.delete(pm.player.id);
          }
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

      handlePendingMatchCancelled(
        pending,
        "Một người chơi đã từ chối trận đấu!",
        new Set([player.id]),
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

      if (playType === "Ranked" && player.level < RANK_REQUIRED_LEVEL) {
        sendToSocket(ws, "error", {
          message: "Chế độ Xếp hạng yêu cầu đạt cấp 10!",
        });
        return true;
      }

      const mapId = normalizeMapIdForTeamMode(payload.mapId, teamMode);
      const customConfig = playType === "Custom" ? normalizeCustomConfig(payload.customConfig) : {};

      const code = generateRoomCode();
      const room = {
        code,
        hostId: player.id,
        playType,
        teamMode,
        mapId,
        customConfig,
        invitedPlayerIds: new Set(),
        isSearching: false,
        searchStartedAt: null,
        activeTicketId: null,
        teamConversationId: null,
        members: [createMemberRecord(player, 1, payload, true)],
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
        sendToSocket(ws, "error", { message: "Tổ đội đang tìm trận, chưa thể tham gia!" });
        return true;
      }

      if (
        room.customConfig?.isPrivate &&
        room.hostId !== player.id &&
        !room.invitedPlayerIds?.has(player.id)
      ) {
        sendToSocket(ws, "error", {
          message: "Đây là phòng riêng tư — bạn cần được thành viên trong phòng mời!",
        });
        return true;
      }

      for (const m of room.members) {
        if (await isBlockedBetween(player.id, m.player.id)) {
          sendToSocket(ws, "error", {
            message: "Không thể tham gia phòng này do thiết lập chặn giữa hai tài khoản!",
          });
          return true;
        }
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
      if (!isPartyRoom(room)) {
        const team1Count = room.members.filter((m) => m.team === 1).length;
        const team2Count = room.members.filter((m) => m.team === 2).length;
        assignedTeam = team1Count <= team2Count ? 1 : 2;
      }

      room.members.push(createMemberRecord(player, assignedTeam, payload, false));
      playerCustomCode.set(player.id, code);
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_toggle_ready": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || room.isSearching) return true;
      if (room.hostId === player.id) return true;

      const member = room.members.find((m) => m.player.id === player.id);
      if (!member) return true;
      member.isReady = !member.isReady;
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_cancel_search": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || !room.isSearching) return true;
      cancelRoomSearch(room, true);
      return true;
    }

    case "custom_update_settings": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || isPartyRoom(room) || room.isSearching) {
        return true;
      }
      if (room.hostId !== player.id) {
        sendToSocket(ws, "error", {
          message: "Chỉ chủ phòng mới có quyền thay đổi cài đặt phòng!",
        });
        return true;
      }

      const nextTeamMode = VALID_TEAM_MODES.has(payload.teamMode)
        ? payload.teamMode
        : room.teamMode;
      const maxPlayers = requiredPlayersForMode(nextTeamMode);
      if (room.members.length > maxPlayers) {
        sendToSocket(ws, "error", {
          message: "Số người trong phòng vượt quá giới hạn của chế độ mới!",
        });
        return true;
      }

      if (nextTeamMode !== room.teamMode) {
        room.teamMode = nextTeamMode;
        const nextMaxPerTeam = maxPlayers / 2;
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

      room.mapId = normalizeMapIdForTeamMode(payload.mapId ?? room.mapId, nextTeamMode);
      if (payload.customConfig && typeof payload.customConfig === "object") {
        room.customConfig = normalizeCustomConfig(payload.customConfig);
      }

      broadcastCustomRoom(room);
      return true;
    }

    case "custom_sync_profile": {
      applyIncomingPlayerCosmetics(player, payload);
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room) return true;

      const member = room.members.find((m) => m.player.id === player.id);
      if (!member) return true;
      if (Number.isFinite(Number(payload.selectedCharacterId))) {
        member.selectedCharacterId = Math.trunc(Number(payload.selectedCharacterId));
      }
      if (Number.isFinite(Number(payload.avatarFrameIndex))) {
        member.avatarFrameIndex = Math.trunc(Number(payload.avatarFrameIndex));
      }
      if (Number.isFinite(Number(payload.avatarStyleIndex))) {
        member.avatarStyleIndex = Math.trunc(Number(payload.avatarStyleIndex));
      }
      broadcastCustomRoom(room);
      return true;
    }

    case "custom_switch_team": {
      const code = playerCustomCode.get(player.id);
      const room = code ? customRooms.get(code) : null;
      if (!room || isPartyRoom(room) || room.isSearching) return true;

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
          message: "Bạn chưa ở trong phòng chờ!",
        });
        return true;
      }

      if (room.isSearching) {
        sendToSocket(ws, "error", {
          message: "Đang tìm trận, không thể mời thêm lúc này!",
        });
        return true;
      }

      const targetPlayerId =
        typeof payload.targetPlayerId === "string"
          ? payload.targetPlayerId.trim()
          : "";
      if (!targetPlayerId || targetPlayerId === player.id || !isPlayerOnline(targetPlayerId)) {
        sendToSocket(ws, "error", {
          message: "Người chơi này hiện không trực tuyến!",
        });
        return true;
      }

      if (await isBlockedBetween(player.id, targetPlayerId)) {
        sendToSocket(ws, "error", {
          message: "Không thể gửi lời mời tới người chơi này!",
        });
        return true;
      }

      const cooldownKey = `${player.id}:${targetPlayerId}`;
      const nowInviteMs = Date.now();
      const prevInviteMs = customInviteCooldowns.get(cooldownKey) ?? 0;
      if (nowInviteMs - prevInviteMs < CUSTOM_INVITE_COOLDOWN_MS) {
        sendToSocket(ws, "error", {
          message: "Vui lòng chờ vài giây trước khi mời lại người chơi này!",
        });
        return true;
      }
      customInviteCooldowns.set(cooldownKey, nowInviteMs);
      if (room.invitedPlayerIds) {
        room.invitedPlayerIds.add(targetPlayerId);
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

      if (room.isSearching) {
        cancelRoomSearch(room, true);
      }

      clearCustomDisconnectTimer(targetPlayerId);
      playerCustomCode.delete(targetPlayerId);
      room.members = room.members.filter((m) => m.player.id !== targetPlayerId);

      sendToPlayer(targetPlayerId, "custom_kicked", {
        roomCode: room.code,
        reason: "Bạn đã bị chủ phòng mời ra khỏi phòng!",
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

      if (room.isSearching) return true;

      // Require all non-host members to be Ready
      for (const m of room.members) {
        if (m.player.id !== room.hostId && !m.isReady) {
          sendToSocket(ws, "error", {
            message: `${m.player.displayName || "Thành viên"} chưa bấm Sẵn sàng!`,
          });
          return true;
        }
      }

      // Party matchmaking mode (Normal / Ranked): Solo (1) OR Duo (2) enters shared queue!
      if (isPartyRoom(room)) {
        const nowMs = Date.now();
        for (const m of room.members) {
          if (room.playType === "Ranked" && m.player.level < RANK_REQUIRED_LEVEL) {
            sendToSocket(ws, "error", {
              message: `${m.player.displayName || "Thành viên"} chưa đủ cấp ${RANK_REQUIRED_LEVEL} để Xếp hạng!`,
            });
            return true;
          }
          const pen = await getEffectivePenaltySeconds(m.player.id, nowMs);
          if (pen.blocked) {
            sendToSocket(ws, "error", { message: pen.reason });
            return true;
          }
          if (pen.seconds > 0) {
            const who = m.player.id === player.id ? "Bạn" : (m.player.displayName || "Thành viên");
            sendToSocket(ws, "error", {
              message: `${who} đang bị tạm khóa tìm trận còn ${pen.seconds} giây!`,
            });
            return true;
          }
        }

        const ticketMembers = room.members.map((m) => ({
          player: m.player,
          selectedCharacterId: m.selectedCharacterId ?? m.player.selectedCharacterId ?? 0,
          avatarFrameIndex: m.avatarFrameIndex ?? m.player.avatarFrameIndex ?? 0,
          avatarStyleIndex: m.avatarStyleIndex ?? m.player.avatarStyleIndex ?? 0,
        }));
        const ticket = {
          ticketId: crypto.randomUUID(),
          playType: room.playType,
          teamMode: room.teamMode,
          mapId: room.mapId,
          partyRoomCode: room.code,
          members: ticketMembers,
          size: ticketMembers.length,
          mmr: computeTicketMmr(ticketMembers, room.playType),
          joinedAt: nowMs,
          priority: false,
        };

        room.isSearching = true;
        room.searchStartedAt = nowMs;
        room.activeTicketId = ticket.ticketId;

        const queueSize = enqueueTicket(ticket);
        broadcastCustomRoom(room);
        for (const m of room.members) {
          sendToPlayer(m.player.id, "queue_joined", {
            playType: room.playType,
            teamMode: room.teamMode,
            mapId: room.mapId,
            queueSize,
            requeued: false,
          });
        }
        tryFormMatchFromQueue(`${room.playType}:${room.teamMode}`);
        return true;
      }

      // Custom room: direct launch once both teams have >= 1 player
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
    const pending = pendingMatches.get(pendingId);
    if (pending) {
      handlePendingMatchCancelled(
        pending,
        "Một người chơi vừa mất kết nối!",
        new Set([playerId]),
      );
    }
  }

  const code = playerCustomCode.get(playerId);
  if (code && customRooms.has(code)) {
    const room = customRooms.get(code);
    if (room?.isSearching) {
      cancelRoomSearch(room, true);
    }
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

  if (!queueSweepTimer) {
    queueSweepTimer = setInterval(sweepAllQueues, QUEUE_SWEEP_INTERVAL_MS);
    queueSweepTimer.unref?.();
  }
}
