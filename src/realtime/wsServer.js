import { WebSocketServer, WebSocket } from "ws";
import prisma from "../config/db.js";
import { verifyAccessToken } from "../utils/token.js";
import { getPlayerAvatarFrameIndex } from "../repositories/playerRepository.js";

const onlinePlayers = new Map();
const messageHandlers = [];
const connectHandlers = [];
const disconnectHandlers = [];

const HEARTBEAT_INTERVAL_MS = 30 * 1000;

export function sendToSocket(ws, type, payload = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(
    JSON.stringify({
      type,
      payload,
      ts: Date.now(),
    }),
  );
  return true;
}

export function sendToPlayer(playerId, type, payload = {}) {
  const ws = onlinePlayers.get(playerId);
  return sendToSocket(ws, type, payload);
}

export function broadcastToAll(
  type,
  payload = {},
  { excludePlayerId = null, excludePlayerIds = null } = {},
) {
  let sentCount = 0;
  for (const [playerId, ws] of onlinePlayers.entries()) {
    if (excludePlayerId && playerId === excludePlayerId) continue;
    if (excludePlayerIds && excludePlayerIds.has(playerId)) continue;
    if (sendToSocket(ws, type, payload)) sentCount += 1;
  }
  return sentCount;
}

export function isPlayerOnline(playerId) {
  const ws = onlinePlayers.get(playerId);
  return Boolean(ws && ws.readyState === WebSocket.OPEN);
}

export function getOnlineCount() {
  return onlinePlayers.size;
}

export function getPlayerSocket(playerId) {
  return onlinePlayers.get(playerId) ?? null;
}

export function kickPlayerSocket(
  playerId,
  reason = "Phiên đăng nhập đã bị đóng!",
  code = 4003,
) {
  const ws = onlinePlayers.get(playerId);
  if (!ws) return false;

  onlinePlayers.delete(playerId);
  sendToSocket(ws, "kicked", { reason });
  try {
    ws.close(code, reason.slice(0, 120));
  } catch {}

  for (const handler of disconnectHandlers) {
    try {
      handler(playerId, ws);
    } catch (err) {
      console.error("[WS] Lỗi disconnect handler khi kick:", err);
    }
  }
  return true;
}

export function syncOnlinePlayerProfile(playerId, patch = {}) {
  const ws = onlinePlayers.get(playerId);
  if (!ws || !ws.player || !patch || typeof patch !== "object") return false;

  const allowedKeys = [
    "displayName",
    "avatarStyleIndex",
    "avatarFrameIndex",
    "selectedCharacterId",
    "level",
    "rankTier",
    "rankPoints",
  ];
  for (const key of allowedKeys) {
    if (patch[key] !== undefined) {
      ws.player[key] = patch[key];
    }
  }
  return true;
}

export function registerMessageHandler(handler) {
  messageHandlers.push(handler);
}

export function registerConnectHandler(handler) {
  connectHandlers.push(handler);
}

export function registerDisconnectHandler(handler) {
  disconnectHandlers.push(handler);
}

async function processSocketMessage(ws, rawData) {
  ws.isAlive = true;

  let msg;
  try {
    msg = JSON.parse(rawData.toString("utf-8"));
  } catch {
    sendToSocket(ws, "error", { message: "Dữ liệu kết nối không hợp lệ!" });
    return;
  }

  if (!msg || typeof msg.type !== "string") {
    sendToSocket(ws, "error", { message: "Yêu cầu kết nối chưa hợp lệ!" });
    return;
  }

  if (msg.type === "ping") {
    sendToSocket(ws, "pong", { serverTime: Date.now() });
    return;
  }

  const payload =
    msg.payload && typeof msg.payload === "object" ? msg.payload : {};

  for (const handler of messageHandlers) {
    try {
      const handled = await handler(ws, msg.type, payload);
      if (handled) return;
    } catch (err) {
      console.error(`[WS] Lỗi xử lý sự kiện '${msg.type}':`, err);
      sendToSocket(ws, "error", {
        message: err.message || "Lỗi xử lý máy chủ!",
      });
      return;
    }
  }

  sendToSocket(ws, "error", {
    message: `Sự kiện '${msg.type}' không được hỗ trợ!`,
  });
}

function extractTokenFromRequest(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }

  try {
    const url = new URL(req.url, "http://localhost");
    const token = url.searchParams.get("token");
    return token ? token.trim() : null;
  } catch {
    return null;
  }
}

export function initWebSocketServer(httpServer) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    maxPayload: 32 * 1024,
  });

  wss.on("connection", async (ws, req) => {
    // Tắt Nagle algorithm để gói tin PvP / Chat nhỏ được đẩy đi tức thì, giảm 40-200ms độ trễ
    try {
      req.socket?.setNoDelay?.(true);
    } catch {}

    
    let closedEarly = false;
    let isReady = false;
    let registeredUserId = null;
    const earlyMessages = [];

    ws.isAlive = true;

    ws.on("pong", () => {
      ws.isAlive = true;
    });

    ws.on("message", async (rawData) => {
      ws.isAlive = true;
      if (!isReady) {
        if (earlyMessages.length < 16) {
          earlyMessages.push(rawData);
        }
        return;
      }
      await processSocketMessage(ws, rawData);
    });

    ws.on("close", () => {
      closedEarly = true;
      if (registeredUserId && onlinePlayers.get(registeredUserId) === ws) {
        onlinePlayers.delete(registeredUserId);
        console.log(
          `[WS] Disconnected: ${ws.player?.displayName ?? registeredUserId} | Online: ${onlinePlayers.size}`,
        );
        for (const handler of disconnectHandlers) {
          try {
            handler(registeredUserId, ws);
          } catch (err) {
            console.error("[WS] Lỗi disconnect handler:", err);
          }
        }
      }
    });

    const token = extractTokenFromRequest(req);
    if (!token) {
      ws.close(4001, "Vui lòng đăng nhập lại để tiếp tục!");
      return;
    }

    let userId;
    try {
      const payload = verifyAccessToken(token);
      userId = payload.sub;
    } catch {
      ws.close(4001, "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại!");
      return;
    }

    let user;
    try {
      user = await prisma.users.findUnique({
        where: { id: userId },
        include: { players: true },
      });
    } catch (err) {
      console.error("[WS] Lỗi đọc user khi kết nối:", err);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, "Lỗi máy chủ!");
      }
      return;
    }

    if (closedEarly || ws.readyState !== WebSocket.OPEN) {
      return;
    }

    if (!user || user.status !== "active" || !user.players) {
      ws.close(4003, "Tài khoản không hợp lệ hoặc đã bị khóa!");
      return;
    }

    const prevSocket = onlinePlayers.get(user.id);
    if (prevSocket && prevSocket !== ws) {
      sendToSocket(prevSocket, "kicked", {
        reason: "Tài khoản của bạn đang đăng nhập ở một nơi khác!",
      });
      prevSocket.close(4002, "Replaced by newer connection");
    }

    let avatarFrameIndex = 0;
    try {
      avatarFrameIndex = await getPlayerAvatarFrameIndex(user.players.id);
    } catch {}

    registeredUserId = user.id;
    ws.player = {
      id: user.players.id,
      playerCode: user.players.player_code,
      displayName: user.players.display_name,
      avatarStyleIndex: user.players.avatar_style_index,
      avatarFrameIndex,
      selectedCharacterId: user.players.selected_character_id ?? 0,
      level: user.players.level,
      rankTier: user.players.rank_tier,
      rankPoints: user.players.rank_points,
    };

    onlinePlayers.set(user.id, ws);
    isReady = true;
    console.log(
      `[WS] Connected: ${ws.player.displayName} (${ws.player.playerCode}) | Online: ${onlinePlayers.size}`,
    );

    sendToSocket(ws, "connected", {
      player: ws.player,
      onlineCount: onlinePlayers.size,
    });

    for (const handler of connectHandlers) {
      try {
        handler(ws.player.id, ws);
      } catch (err) {
        console.error("[WS] Lỗi connect handler:", err);
      }
    }

    
    for (const rawData of earlyMessages) {
      if (closedEarly || ws.readyState !== WebSocket.OPEN) break;
      await processSocketMessage(ws, rawData);
    }
    earlyMessages.length = 0;
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on("close", () => {
    clearInterval(heartbeat);
  });

  return function closeWsServer() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) {
      ws.close(1001, "Server shutting down");
    }
    wss.close();
  };
}
