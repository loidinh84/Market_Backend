import crypto from "node:crypto";
import * as deviceTokenRepo from "../repositories/deviceTokenRepository.js";
import { isPlayerOnline } from "../realtime/wsServer.js";

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FRIEND_PUSH_COOLDOWN_MS = 30 * 60 * 1000; // Tối đa 1 thông báo kết bạn mỗi 30 phút / người nhận
const DEFAULT_BROADCAST_TOPIC = "all_players";

export const NOTIFICATION_CHANNELS = Object.freeze({
  DAILY_REWARDS: "daily_rewards",
  MARKET_SOCIAL: "market_social",
  EVENTS_SYSTEM: "events_system",
});

let cachedCredentials = undefined;
let warnedMissingCredentials = false;
let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(String(input), "utf-8");
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function parseServiceAccountFromEnv() {
  if (cachedCredentials !== undefined) return cachedCredentials;

  let parsed = null;
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  const rawBase64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64?.trim();

  if (rawJson) {
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      console.error(
        "[FCM] FIREBASE_SERVICE_ACCOUNT_JSON không phải JSON hợp lệ:",
        err.message,
      );
    }
  } else if (rawBase64) {
    try {
      const decoded = Buffer.from(rawBase64, "base64").toString("utf-8");
      parsed = JSON.parse(decoded);
    } catch (err) {
      console.error(
        "[FCM] FIREBASE_SERVICE_ACCOUNT_BASE64 không giải mã được:",
        err.message,
      );
    }
  } else if (
    process.env.FIREBASE_PROJECT_ID &&
    process.env.FIREBASE_CLIENT_EMAIL &&
    process.env.FIREBASE_PRIVATE_KEY
  ) {
    parsed = {
      project_id: process.env.FIREBASE_PROJECT_ID.trim(),
      client_email: process.env.FIREBASE_CLIENT_EMAIL.trim(),
      private_key: process.env.FIREBASE_PRIVATE_KEY,
    };
  }

  if (
    parsed &&
    typeof parsed.project_id === "string" &&
    typeof parsed.client_email === "string" &&
    typeof parsed.private_key === "string"
  ) {
    cachedCredentials = {
      projectId: parsed.project_id.trim(),
      clientEmail: parsed.client_email.trim(),
      privateKey: parsed.private_key.replace(/\\n/g, "\n"),
    };
    return cachedCredentials;
  }

  cachedCredentials = null;
  return null;
}

export function isFcmConfigured() {
  return Boolean(parseServiceAccountFromEnv());
}

async function getGoogleAccessToken(creds) {
  const now = Date.now();
  if (cachedAccessToken && now < cachedAccessTokenExpiresAt - 60_000) {
    return cachedAccessToken;
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: FCM_SCOPE,
      aud: OAUTH_TOKEN_URL,
      iat,
      exp,
    }),
  );

  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(creds.privateKey));
  const assertion = `${signingInput}.${signature}`;

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });

  const response = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(
      `OAuth2 token request failed (${response.status}): ${errText.slice(0, 240)}`,
    );
  }

  const json = await response.json();
  if (!json.access_token) {
    throw new Error("OAuth2 response missing access_token");
  }

  cachedAccessToken = json.access_token;
  cachedAccessTokenExpiresAt = now + (Number(json.expires_in) || 3600) * 1000;
  return cachedAccessToken;
}

function stringifyDataMap(data = {}) {
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    out[String(k)] = typeof v === "string" ? v : String(v);
  }
  return out;
}

function extractFcmErrorCode(errJson) {
  const details = errJson?.error?.details;
  if (Array.isArray(details)) {
    for (const d of details) {
      if (d?.errorCode) return String(d.errorCode);
    }
  }
  return errJson?.error?.status ? String(errJson.error.status) : null;
}

async function sendFcmMessage(messagePayload) {
  const creds = parseServiceAccountFromEnv();
  if (!creds) {
    if (!warnedMissingCredentials) {
      warnedMissingCredentials = true;
      console.info(
        "[FCM] Chưa cấu hình biến môi trường Firebase (FIREBASE_SERVICE_ACCOUNT_JSON). Bỏ qua gửi push cho tới khi cấu hình.",
      );
    }
    return { ok: false, skipped: true, reason: "fcm_not_configured" };
  }

  const accessToken = await getGoogleAccessToken(creds);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(creds.projectId)}/messages:send`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify({ message: messagePayload }),
  });

  if (response.ok) {
    const json = await response.json().catch(() => ({}));
    return { ok: true, messageName: json.name ?? null };
  }

  const errJson = await response.json().catch(() => null);
  const errorCode = extractFcmErrorCode(errJson);
  const errMsg =
    errJson?.error?.message || `FCM HTTP ${response.status}`;

  return {
    ok: false,
    status: response.status,
    errorCode,
    message: errMsg,
  };
}

function buildAndroidMessage({
  target,
  title,
  body,
  channelId,
  data = {},
  collapseKey = null,
}) {
  const safeData = stringifyDataMap({
    ...data,
    channelId,
    title,
    body,
  });

  const android = {
    priority: "HIGH",
    notification: {
      channel_id: channelId,
      sound: "default",
      default_sound: true,
      click_action: "OPEN_GAME",
    },
  };
  if (collapseKey) {
    android.collapse_key = collapseKey;
  }

  return {
    ...target,
    notification: {
      title,
      body,
    },
    android,
    data: safeData,
  };
}

async function sendToPlayerDevices({
  playerId,
  title,
  body,
  channelId,
  data = {},
  collapseKey = null,
  tokensOverride = null,
}) {
  const rows =
    tokensOverride ?? (await deviceTokenRepo.findEnabledTokensForPlayer(playerId));
  if (!rows || rows.length === 0) {
    return { sent: 0, skipped: true, reason: "no_enabled_tokens" };
  }

  const invalidTokens = [];
  let sent = 0;

  for (const row of rows) {
    const msg = buildAndroidMessage({
      target: { token: row.token },
      title,
      body,
      channelId,
      data,
      collapseKey,
    });

    try {
      const res = await sendFcmMessage(msg);
      if (res.ok) {
        sent += 1;
      } else if (res.skipped) {
        return { sent: 0, skipped: true, reason: res.reason };
      } else if (
        res.errorCode === "UNREGISTERED" ||
        res.errorCode === "INVALID_ARGUMENT" ||
        res.status === 404
      ) {
        invalidTokens.push(row.token);
      } else {
        console.warn(
          `[FCM] Gửi thất bại tới player ${playerId} (${res.errorCode || res.status}): ${res.message}`,
        );
      }
    } catch (err) {
      console.warn(`[FCM] Lỗi mạng khi gửi push tới player ${playerId}:`, err.message);
    }
  }

  if (invalidTokens.length > 0) {
    await deviceTokenRepo.deleteTokensByValue(invalidTokens).catch(() => {});
  }

  return { sent, cleanedUp: invalidTokens.length };
}

export async function registerDeviceToken({
  playerId,
  token,
  platform = "android",
  pushEnabled = true,
}) {
  const row = await deviceTokenRepo.upsertDeviceToken({
    playerId,
    token,
    platform,
    pushEnabled,
  });

  return {
    registered: true,
    platform: row.platform,
    pushEnabled: row.push_enabled,
    fcmConfigured: isFcmConfigured(),
  };
}

export async function unregisterDeviceToken({ playerId, token }) {
  const deleted = await deviceTokenRepo.deleteDeviceToken({ playerId, token });
  return {
    removed: deleted.count > 0,
    count: deleted.count,
  };
}

export async function updateNotificationSettings({
  playerId,
  pushEnabled,
  token = null,
  platform = "android",
}) {
  if (token) {
    await deviceTokenRepo.upsertDeviceToken({
      playerId,
      token,
      platform,
      pushEnabled,
    });
  }

  const updated = await deviceTokenRepo.updatePlayerPushPreference({
    playerId,
    pushEnabled,
  });

  return {
    pushEnabled,
    updatedDevices: updated.count,
  };
}

function formatNumberVi(n) {
  return Number(n || 0).toLocaleString("en-US");
}

async function formatEarnedAssetSummary(earnedAsset) {
  if (!earnedAsset) return "phần thưởng giao dịch";
  const amount = Number(earnedAsset.amount || 0);
  if (earnedAsset.type === "Gold") {
    return `${formatNumberVi(amount)} Vàng Chợ`;
  }
  if (earnedAsset.type === "Rau") {
    return `${formatNumberVi(amount)} Rau Sạch`;
  }
  if (earnedAsset.type === "Item" && earnedAsset.itemId) {
    const item = await deviceTokenRepo
      .findItemNameById(earnedAsset.itemId)
      .catch(() => null);
    const label = item?.name || "vật phẩm";
    return `${formatNumberVi(amount)}x ${label}`;
  }
  return "phần thưởng giao dịch";
}

/**
 * Nhóm 2A — Sạp Chợ phiên đã bán được hàng (chỉ đẩy khi người bán đang offline).
 */
export async function notifyMarketListingSold({
  sellerPlayerId,
  buyerName = "Tiểu thương",
  earnedAsset = null,
  listingId = "",
}) {
  if (!sellerPlayerId) return { skipped: true, reason: "missing_seller" };
  if (isPlayerOnline(sellerPlayerId)) {
    return { skipped: true, reason: "player_online" };
  }

  const summary = await formatEarnedAssetSummary(earnedAsset);
  return sendToPlayerDevices({
    playerId: sellerPlayerId,
    title: "Sạp Chợ phiên đắt hàng!",
    body: `${buyerName} vừa giao dịch thành công — bạn nhận được ${summary}. Vào nhận ngay!`,
    channelId: NOTIFICATION_CHANNELS.MARKET_SOCIAL,
    collapseKey: "market_sold",
    data: {
      type: "market_sold",
      listingId: String(listingId || ""),
      route: "shop_market",
    },
  });
}

/**
 * Nhóm 2B — Lời mời kết bạn mới (chỉ đẩy khi người nhận offline + chống spam 30 phút/lần).
 */
export async function notifyFriendRequestReceived({
  recipientPlayerId,
  senderName = "Tiểu thương",
  senderPlayerId = "",
}) {
  if (!recipientPlayerId) return { skipped: true, reason: "missing_recipient" };
  if (isPlayerOnline(recipientPlayerId)) {
    return { skipped: true, reason: "player_online" };
  }

  const tokens =
    await deviceTokenRepo.findEnabledTokensForPlayer(recipientPlayerId);
  if (!tokens || tokens.length === 0) {
    return { skipped: true, reason: "no_enabled_tokens" };
  }

  const nowMs = Date.now();
  const isThrottled = tokens.some(
    (t) =>
      t.last_friend_push_at &&
      nowMs - new Date(t.last_friend_push_at).getTime() < FRIEND_PUSH_COOLDOWN_MS,
  );
  if (isThrottled) {
    return { skipped: true, reason: "friend_push_throttled" };
  }

  const result = await sendToPlayerDevices({
    playerId: recipientPlayerId,
    title: "Lời mời kết bạn mới",
    body: `${senderName} muốn kết bạn với bạn trong Clash Of Turf!`,
    channelId: NOTIFICATION_CHANNELS.MARKET_SOCIAL,
    collapseKey: "friend_request",
    tokensOverride: tokens,
    data: {
      type: "friend_request",
      fromPlayerId: String(senderPlayerId || ""),
      route: "friends",
    },
  });

  if (result.sent > 0) {
    await deviceTokenRepo
      .touchFriendPushTimestamp(recipientPlayerId, new Date(nowMs))
      .catch(() => {});
  }

  return result;
}

/**
 * Nhóm 3 — Thông báo Sự kiện mới / Giftcode mới / Bảo trì toàn server (FCM Topic all_players).
 */
export async function broadcastToAllPlayers({
  title,
  body,
  category = "event",
  topic = DEFAULT_BROADCAST_TOPIC,
  data = {},
}) {
  const safeTopic =
    typeof topic === "string" && /^[a-zA-Z0-9-_.~%]+$/.test(topic.trim())
      ? topic.trim()
      : DEFAULT_BROADCAST_TOPIC;

  const msg = buildAndroidMessage({
    target: { topic: safeTopic },
    title,
    body,
    channelId: NOTIFICATION_CHANNELS.EVENTS_SYSTEM,
    collapseKey: `broadcast_${category}`,
    data: {
      ...data,
      type: "system_broadcast",
      category,
      route: category === "giftcode" || category === "event" ? "events" : "lobby",
    },
  });

  const res = await sendFcmMessage(msg);
  return {
    ...res,
    topic: safeTopic,
    channelId: NOTIFICATION_CHANNELS.EVENTS_SYSTEM,
  };
}

/**
 * Thông báo trực tiếp từ Ban Quản Trị (cộng/trừ tiền, vật phẩm, cảnh báo) tới 1 người chơi cụ thể.
 */
export async function notifyPlayerDirect({
  playerId,
  title,
  body,
  category = "admin_notice",
  data = {},
  skipIfOnline = false,
}) {
  if (skipIfOnline && isPlayerOnline(playerId)) {
    return { sent: 0, skipped: true, reason: "player_online" };
  }

  return sendToPlayerDevices({
    playerId,
    title,
    body,
    channelId: NOTIFICATION_CHANNELS.EVENTS_SYSTEM,
    collapseKey: `admin_${category}`,
    data: {
      ...data,
      type: "admin_notice",
      category,
      route: "lobby",
    },
  });
}
