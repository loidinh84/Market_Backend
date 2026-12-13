import crypto from "crypto";
import bcrypt from "bcryptjs";
import { AppError } from "../utils/appError.js";
import {
  signAccessToken,
  signRefreshToken,
  hashToken,
} from "../utils/token.js";
import * as authRepo from "../repositories/authRepository.js";
import { verifyRefreshToken } from "../utils/token.js";
import { validateDisplayName } from "../utils/chatModeration.js";
import { kickPlayerSocket } from "../realtime/wsServer.js";

const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function formatPlayer(player) {
  if (!player) return null;
  return {
    id: player.id,
    playerCode: player.player_code,
    displayName: player.display_name,
    avatarStyleIndex: player.avatar_style_index,
    level: player.level,
    exp: player.exp,
    coins: Number(player.coins),
    rau: Number(player.rau),
    gachaTickets: player.gacha_tickets,
    rankTier: player.rank_tier,
    rankPoints: player.rank_points,
    highestRankTier: player.highest_rank_tier,
    totalMatches: player.total_matches,
    totalWins: player.total_wins,
    selectedCharacterId: player.selected_character_id,
    equippedSkinId: player.equipped_skin_id,
  };
}

async function generateUniquePlayerCode() {
  for (let i = 0; i < 10; i++) {
    const code = crypto.randomInt(100000, 1000000).toString();
    const exists = await authRepo.isPlayerCodeTaken(code);

    if (!exists) return code;
  }

  throw new AppError("Cannot generate player code, try again!", 500);
}

async function issueTokens(user, deviceInfo) {
  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user);

  await authRepo.saveRefreshToken({
    userId: user.id,
    tokenHash: hashToken(refreshToken),
    deviceInfo,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  });
  return { accessToken, refreshToken };
}

export async function register({
  username,
  password,
  displayName,
  deviceInfo,
}) {
  const existing = await authRepo.findUserByUsername(username);
  if (existing) {
    throw new AppError("Tên tài khoản đã tồn tại!", 409);
  }

  const rawDisplayName = (displayName || username).slice(0, 24);
  const nameCheck = await validateDisplayName(rawDisplayName);
  if (!nameCheck.ok) {
    throw new AppError(nameCheck.warningMessage, 400);
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const playerCode = await generateUniquePlayerCode();
  const finalDisplayName = nameCheck.cleaned;

  const { user, player } = await authRepo.createUserWithStarterData({
    username,
    passwordHash,
    displayName: finalDisplayName,
    playerCode,
  });

  const tokens = await issueTokens(user, deviceInfo);

  return {
    ...tokens,
    user: { id: user.id, username: user.username },
    player: formatPlayer(player),
  };
}

export async function login({ username, password, deviceInfo }) {
  const user = await authRepo.findUserByUsername(username);
  if (!user || !user.password_hash) {
    throw new AppError("Sai tài khoản hoặc mật khẩu!", 401);
  }

  const isValid = await bcrypt.compare(password, user.password_hash);
  if (!isValid) {
    throw new AppError("Sai tài khoản hoặc mật khẩu!", 401);
  }

  if (user.status !== "active") {
    throw new AppError("Tài khoản đã bị khóa!", 403);
  }

  await authRepo.updateLastLogin(user.id);
  const tokens = await issueTokens(user, deviceInfo);

  return {
    ...tokens,
    user: { id: user.id, username: user.username },
    player: formatPlayer(user.players),
  };
}

export async function getMe(userId) {
  const user = await authRepo.findUserById(userId);

  if (!user) {
    throw new AppError("Không tìm thấy tài khoản!", 404);
  }

  if (user.status !== "active") {
    throw new AppError("Tài khoản đã bị khóa!", 403);
  }

  return {
    user: {
      id: user.id,
      username: user.username,
      status: user.status,
      matchmakingPenaltyUntil: user.matchmaking_penalty_until,
    },
    player: formatPlayer(user.players),
  };
}

export async function refresh({ refreshToken, deviceInfo }) {
  try {
    verifyRefreshToken(refreshToken);
  } catch (err) {
    throw new AppError("Phiên đăng nhập không hợp lệ hoặc hết hạn!", 401);
  }

  const tokenHash = hashToken(refreshToken);
  const stored = await authRepo.findRefreshTokenByHash(tokenHash);

  if (!stored || stored.revoked_at || stored.expires_at < new Date()) {
    throw new AppError(
      "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại",
      401,
    );
  }

  const user = stored.users;
  if (!user || user.status !== "active") {
    throw new AppError("Tài khoản không hợp lệ hoặc bị khóa!", 403);
  }

  const newAccessToken = signAccessToken(user);
  const newRefreshToken = signRefreshToken(user);

  const rotated = await authRepo.rotateRefreshToken({
    oldTokenId: stored.id,
    userId: user.id,
    newTokenHash: hashToken(newRefreshToken),
    deviceInfo,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
  });

  if (!rotated) {
    throw new AppError(
      "Phiên đăng nhập đang diễn ra trên máy khác, vui lòng đăng nhập lại!",
      401,
    );
  }

  return {
    accessToken: newAccessToken,
    refreshToken: newRefreshToken,
    user: { id: user.id, username: user.username },
    player: formatPlayer(user.players),
  };
}

export async function logout(refreshToken) {
  const tokenHash = hashToken(refreshToken);
  await authRepo.revokeRefreshTokenHash(tokenHash);
}

export async function deleteAccount({ userId, password }) {
  const user = await authRepo.findUserById(userId);
  if (!user || user.status !== "active") {
    throw new AppError("Tài khoản không tồn tại hoặc đã bị xóa!", 404);
  }

  if (!user.password_hash) {
    throw new AppError("Không thể xác thực mật khẩu tài khoản này!", 400);
  }

  const isValid = await bcrypt.compare(password, user.password_hash);
  if (!isValid) {
    throw new AppError("Mật khẩu xác nhận không chính xác!", 401);
  }

  await authRepo.anonymizeAndDeleteAccountInTx(userId);
  kickPlayerSocket(userId, "Tài khoản của bạn đã bị xóa!", 4003);
  return { deleted: true };
}

export async function deleteAccountByCredentials({ username, password }) {
  const cleanUsername = typeof username === "string" ? username.trim() : "";
  if (!cleanUsername || typeof password !== "string" || !password) {
    throw new AppError("Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu!", 400);
  }

  const user = await authRepo.findUserByUsername(cleanUsername);
  if (!user || user.status !== "active" || !user.password_hash) {
    throw new AppError("Sai tên đăng nhập hoặc tài khoản đã bị xóa!", 401);
  }

  const isValid = await bcrypt.compare(password, user.password_hash);
  if (!isValid) {
    throw new AppError("Mật khẩu xác nhận không chính xác!", 401);
  }

  await authRepo.anonymizeAndDeleteAccountInTx(user.id);
  kickPlayerSocket(user.id, "Tài khoản của bạn đã bị xóa!", 4003);
  return { deleted: true };
}
