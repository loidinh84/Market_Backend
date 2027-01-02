import prisma from "../config/db.js";
import { AppError } from "../utils/appError.js";
import { verifyAccessToken } from "../utils/token.js";

const USER_STATUS_CACHE_TTL_MS = 10 * 1000;
const userStatusCache = new Map();

export function invalidateUserStatusCache(userId) {
  if (userId) userStatusCache.delete(userId);
}

async function assertUserAccountActive(userId) {
  const now = Date.now();
  const cached = userStatusCache.get(userId);
  let status = cached && cached.expiresAt > now ? cached.status : null;

  if (!status) {
    const row = await prisma.users.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    if (!row) {
      throw new AppError("Tài khoản không tồn tại hoặc đã bị xóa!", 401);
    }
    status = row.status;
    userStatusCache.set(userId, {
      status,
      expiresAt: now + USER_STATUS_CACHE_TTL_MS,
    });
  }

  if (status !== "active") {
    throw new AppError(
      status === "banned"
        ? "Tài khoản của bạn đã bị khóa bởi Ban Quản Trị!"
        : "Tài khoản hiện không ở trạng thái hoạt động!",
      403,
    );
  }
}

export async function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return next(new AppError("Vui lòng đăng nhập lại!", 401));
  }

  const token = authHeader.slice(7).trim();

  if (!token) {
    return next(new AppError("Vui lòng đăng nhập lại!", 401));
  }

  try {
    const payload = verifyAccessToken(token);
    await assertUserAccountActive(payload.sub);
    req.user = {
      id: payload.sub,
      username: payload.username,
    };

    next();
  } catch (err) {
    if (err instanceof AppError) {
      return next(err);
    }
    return next(
      new AppError("Phiên đăng nhập không hợp lệ hoặc đã hết hạn!", 401),
    );
  }
}
