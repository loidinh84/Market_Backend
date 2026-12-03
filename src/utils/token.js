import crypto from "crypto";
import jwt from "jsonwebtoken";

export function signAccessToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username,
    },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: "15m" },
  );
}

export function signRefreshToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      jti: crypto.randomUUID(),
    },
    process.env.JWT_REFRESH_SECRET,
    {
      expiresIn: "30d",
    },
  );
}

export function verifyAccessToken(token) {
  return jwt.verify(token, process.env.JWT_ACCESS_SECRET);
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, process.env.JWT_REFRESH_SECRET);
}

export function hashToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}
