import { AppError } from "../utils/appError.js";
import { verifyAccessToken } from "../utils/token.js";

export function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new AppError("Vui lòng đăng nhập lại!", 401);
  }

  const token = authHeader.slice(7).trim();

  if (!token) {
    throw new AppError("Vui lòng đăng nhập lại!", 401);
  }

  try {
    const payload = verifyAccessToken(token);
    req.user = {
      id: payload.sub,
      username: payload.username,
    };

    next();
  } catch (err) {
    throw new AppError("Phiên đăng nhập không hợp lệ hoặc đã hết hạn!", 401);
  }
}
