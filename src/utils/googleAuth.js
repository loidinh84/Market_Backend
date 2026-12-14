import crypto from "crypto";
import jwt from "jsonwebtoken";
import { AppError } from "./appError.js";

const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_ISSUERS = new Set([
  "https://accounts.google.com",
  "accounts.google.com",
]);

const OAUTH_SESSION_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_SESSIONS = 500;

let jwksCache = {
  keysByKid: new Map(),
  expiresAt: 0,
};

const pendingByPollToken = new Map();
const pollTokenByState = new Map();

export function getAllowedGoogleClientIds() {
  const candidates = [
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_WEB_CLIENT_ID,
    process.env.GOOGLE_ANDROID_CLIENT_ID,
    ...(process.env.GOOGLE_CLIENT_IDS
      ? process.env.GOOGLE_CLIENT_IDS.split(",")
      : []),
  ];

  const unique = new Set();
  for (const raw of candidates) {
    const cleaned = typeof raw === "string" ? raw.trim() : "";
    if (cleaned) unique.add(cleaned);
  }
  return Array.from(unique);
}

export function isGoogleIdTokenAuthEnabled() {
  return getAllowedGoogleClientIds().length > 0;
}

export function isGoogleBrowserOAuthEnabled() {
  const clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
  const clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
  return Boolean(clientId && clientSecret);
}

function parseCacheControlMaxAge(headerValue) {
  if (!headerValue) return 3600;
  const match = /max-age=(\d+)/i.exec(headerValue);
  if (!match) return 3600;
  const seconds = Number.parseInt(match[1], 10);
  return Number.isFinite(seconds) && seconds > 60 ? seconds : 3600;
}

async function fetchGoogleJwks(forceRefresh = false) {
  const now = Date.now();
  if (
    !forceRefresh &&
    jwksCache.keysByKid.size > 0 &&
    now < jwksCache.expiresAt
  ) {
    return jwksCache.keysByKid;
  }

  const res = await fetch(GOOGLE_JWKS_URL, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new AppError("Không thể tải khóa xác thực từ Google!", 503);
  }

  const body = await res.json();
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  const nextMap = new Map();
  for (const jwk of keys) {
    if (!jwk?.kid) continue;
    try {
      const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
      nextMap.set(jwk.kid, publicKey);
    } catch {
      // Bỏ qua khóa không tương thích
    }
  }

  if (nextMap.size === 0) {
    throw new AppError("Khóa xác thực Google không hợp lệ!", 503);
  }

  const maxAgeSec = parseCacheControlMaxAge(res.headers.get("cache-control"));
  jwksCache = {
    keysByKid: nextMap,
    expiresAt: now + maxAgeSec * 1000,
  };
  return nextMap;
}

export async function verifyGoogleIdToken(idToken) {
  const allowedAudiences = getAllowedGoogleClientIds();
  if (allowedAudiences.length === 0) {
    throw new AppError(
      "Đăng nhập Google chưa được kích hoạt trên máy chủ!",
      503,
    );
  }

  if (typeof idToken !== "string" || idToken.trim().length < 20) {
    throw new AppError("Mã xác thực Google không hợp lệ!", 400);
  }

  const decoded = jwt.decode(idToken.trim(), { complete: true });
  const header = decoded?.header;
  if (!header || header.alg !== "RS256" || !header.kid) {
    throw new AppError("Mã xác thực Google không đúng định dạng!", 401);
  }

  let keysByKid = await fetchGoogleJwks(false);
  let publicKey = keysByKid.get(header.kid);
  if (!publicKey) {
    keysByKid = await fetchGoogleJwks(true);
    publicKey = keysByKid.get(header.kid);
  }
  if (!publicKey) {
    throw new AppError("Không tìm thấy khóa xác thực phù hợp từ Google!", 401);
  }

  let payload;
  try {
    payload = jwt.verify(idToken.trim(), publicKey, {
      algorithms: ["RS256"],
      audience: allowedAudiences,
    });
  } catch {
    throw new AppError(
      "Phiên xác thực Google đã hết hạn hoặc không hợp lệ!",
      401,
    );
  }

  if (!payload || typeof payload !== "object") {
    throw new AppError("Không đọc được thông tin tài khoản Google!", 401);
  }

  if (!GOOGLE_ISSUERS.has(payload.iss)) {
    throw new AppError("Nguồn xác thực Google không hợp lệ!", 401);
  }

  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!sub) {
    throw new AppError("Tài khoản Google thiếu mã định danh!", 401);
  }

  if (payload.email && payload.email_verified === false) {
    throw new AppError("Email Google này chưa được xác minh!", 403);
  }

  return {
    sub,
    email:
      typeof payload.email === "string"
        ? payload.email.trim().toLowerCase()
        : null,
    name: typeof payload.name === "string" ? payload.name.trim() : null,
    picture:
      typeof payload.picture === "string" ? payload.picture.trim() : null,
  };
}

export async function exchangeGoogleAuthCode({ code, redirectUri }) {
  if (!isGoogleBrowserOAuthEnabled()) {
    throw new AppError(
      "Đăng nhập Google chưa được kích hoạt trên máy chủ!",
      503,
    );
  }

  const params = new URLSearchParams({
    code,
    client_id: process.env.GOOGLE_CLIENT_ID.trim(),
    client_secret: process.env.GOOGLE_CLIENT_SECRET.trim(),
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id_token) {
    throw new AppError(
      "Không thể hoàn tất xác thực với Google, vui lòng thử lại!",
      401,
    );
  }

  return verifyGoogleIdToken(data.id_token);
}

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [pollToken, sess] of pendingByPollToken.entries()) {
    if (sess.expiresAt <= now) {
      pendingByPollToken.delete(pollToken);
      if (sess.state) pollTokenByState.delete(sess.state);
    }
  }
}

export function createGoogleOAuthSession({ redirectUri, deviceInfo = null }) {
  if (!isGoogleBrowserOAuthEnabled()) {
    throw new AppError(
      "Đăng nhập Google chưa được kích hoạt trên máy chủ!",
      503,
    );
  }

  pruneExpiredSessions();
  if (pendingByPollToken.size >= MAX_PENDING_SESSIONS) {
    const oldestKey = pendingByPollToken.keys().next().value;
    if (oldestKey) {
      const oldSess = pendingByPollToken.get(oldestKey);
      pendingByPollToken.delete(oldestKey);
      if (oldSess?.state) pollTokenByState.delete(oldSess.state);
    }
  }

  const state = crypto.randomBytes(24).toString("base64url");
  const pollToken = crypto.randomBytes(24).toString("base64url");
  const expiresAt = Date.now() + OAUTH_SESSION_TTL_MS;

  pendingByPollToken.set(pollToken, {
    pollToken,
    state,
    redirectUri,
    deviceInfo,
    status: "pending",
    data: null,
    errorMessage: null,
    expiresAt,
  });
  pollTokenByState.set(state, pollToken);

  const authParams = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID.trim(),
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });

  return {
    authUrl: `${GOOGLE_AUTH_URL}?${authParams.toString()}`,
    pollToken,
    expiresInSeconds: Math.round(OAUTH_SESSION_TTL_MS / 1000),
  };
}

export function consumeGoogleOAuthState(state) {
  pruneExpiredSessions();
  if (typeof state !== "string" || !state) return null;
  const pollToken = pollTokenByState.get(state);
  if (!pollToken) return null;
  pollTokenByState.delete(state);

  const session = pendingByPollToken.get(pollToken);
  if (!session || session.expiresAt <= Date.now()) {
    pendingByPollToken.delete(pollToken);
    return null;
  }
  return session;
}

export function completeGoogleOAuthSession(pollToken, authData) {
  const session = pendingByPollToken.get(pollToken);
  if (!session) return;
  session.status = "completed";
  session.data = authData;
  session.expiresAt = Date.now() + 2 * 60 * 1000;
}

export function failGoogleOAuthSession(pollToken, message) {
  const session = pendingByPollToken.get(pollToken);
  if (!session) return;
  session.status = "error";
  session.errorMessage = message || "Đăng nhập Google thất bại!";
  session.expiresAt = Date.now() + 2 * 60 * 1000;
}

export function pollGoogleOAuthSession(pollToken) {
  pruneExpiredSessions();
  if (typeof pollToken !== "string" || !pollToken) {
    return { status: "expired" };
  }

  const session = pendingByPollToken.get(pollToken);
  if (!session || session.expiresAt <= Date.now()) {
    pendingByPollToken.delete(pollToken);
    return { status: "expired" };
  }

  if (session.status === "pending") {
    return { status: "pending" };
  }

  // Đọc 1 lần duy nhất rồi xóa ngay để tránh lộ token
  pendingByPollToken.delete(pollToken);
  if (session.state) pollTokenByState.delete(session.state);

  if (session.status === "completed") {
    return { status: "completed", data: session.data };
  }

  return {
    status: "error",
    message: session.errorMessage || "Đăng nhập Google thất bại!",
  };
}
