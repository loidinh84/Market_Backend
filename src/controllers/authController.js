import { z } from "zod";
import * as authService from "../services/authenService.js";
import {
  completeGoogleOAuthSession,
  consumeGoogleOAuthState,
  createGoogleOAuthSession,
  exchangeGoogleAuthCode,
  failGoogleOAuthSession,
  pollGoogleOAuthSession,
} from "../utils/googleAuth.js";

const registerSchema = z.object({
  username: z.string().trim().min(3, "Tài khoản tối thiểu 3 ký tự!").max(32),
  password: z.string().min(4, "Hãy đặt mật khẩu nhiều hơn 4 ký tự!").max(64),
  displayName: z.string().trim().min(2).max(24).optional(),
});

const loginSchema = z.object({
  username: z.string().trim().min(1, "Vui lòng nhập tài khoản!"),
  password: z.string().min(1, "Vui lòng nhập mật khẩu!"),
});

const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, "Chưa đủ điều kiện!"),
});

export async function register(req, res) {
  const body = registerSchema.parse(req.body);
  const deviceInfo = req.headers["user-agent"] || null;

  const data = await authService.register({ ...body, deviceInfo });
  res.status(201).json({
    success: true,
    data,
  });
}

export async function login(req, res) {
  const body = loginSchema.parse(req.body);
  const deviceInfo = req.headers["user-agent"] || null;

  const data = await authService.login({ ...body, deviceInfo });
  res.status(200).json({ success: true, data });
}

export async function me(req, res) {
  const data = await authService.getMe(req.user.id);

  res.status(200).json({
    success: true,
    data,
  });
}

export async function refresh(req, res) {
  const { refreshToken } = refreshTokenSchema.parse(req.body);

  const deviceInfo = req.headers["user-agent"] || null;

  const data = await authService.refresh({ refreshToken, deviceInfo });
  res.status(200).json({
    success: true,
    data,
  });
}

export async function logout(req, res) {
  const { refreshToken } = refreshTokenSchema.parse(req.body);

  await authService.logout(refreshToken);

  res.status(200).json({ success: true, message: "Đăng xuất thành công!" });
}

const googleIdTokenSchema = z.object({
  idToken: z.string().trim().min(20, "Mã xác thực Google không hợp lệ!"),
});

function resolveGoogleRedirectUri(req) {
  const configured = (process.env.GOOGLE_REDIRECT_URI || "").trim();
  if (configured) return configured;
  const host = req.get("host");
  return `${req.protocol}://${host}/api/auth/google/callback`;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderGoogleCallbackPage({ ok, title, detail }) {
  const accent = ok ? "#16794f" : "#c0392b";
  const badge = ok ? "Thành công" : "Không thành công";
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — Clash Of Turf</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #f6f4ef; color: #241c14; margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; box-sizing: border-box; }
    .card { max-width: 480px; width: 100%; background: #fff; border: 1px solid #e4dccb; border-radius: 18px; padding: 28px; text-align: center; box-shadow: 0 8px 28px rgba(0,0,0,0.08); }
    .badge { display: inline-block; padding: 6px 14px; border-radius: 999px; background: ${accent}; color: #fff; font-weight: 700; font-size: 0.9rem; margin-bottom: 14px; }
    h1 { margin: 0 0 12px; font-size: 1.45rem; color: #1d1711; }
    p { margin: 0; color: #54493e; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${badge}</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(detail)}</p>
  </div>
</body>
</html>`;
}

export async function loginWithGoogle(req, res) {
  const { idToken } = googleIdTokenSchema.parse(req.body);
  const deviceInfo = req.headers["user-agent"] || null;

  const data = await authService.loginWithGoogleIdToken({
    idToken,
    deviceInfo,
  });
  res.status(200).json({ success: true, data });
}

export async function startGoogleOAuth(req, res) {
  const redirectUri = resolveGoogleRedirectUri(req);
  const deviceInfo = req.headers["user-agent"] || null;
  const session = createGoogleOAuthSession({ redirectUri, deviceInfo });

  res.status(200).json({
    success: true,
    data: session,
  });
}

export async function googleOAuthCallback(req, res) {
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const oauthError = typeof req.query.error === "string" ? req.query.error : "";

  const session = consumeGoogleOAuthState(state);
  if (!session) {
    res.status(400).type("html").send(
      renderGoogleCallbackPage({
        ok: false,
        title: "Phiên đăng nhập đã hết hạn",
        detail: "Vui lòng quay lại ứng dụng Clash Of Turf và bấm Đăng nhập bằng Google lần nữa.",
      }),
    );
    return;
  }

  if (oauthError || !code) {
    failGoogleOAuthSession(
      session.pollToken,
      oauthError === "access_denied"
        ? "Bạn đã hủy đăng nhập Google."
        : "Không nhận được mã xác thực từ Google!",
    );
    res.status(200).type("html").send(
      renderGoogleCallbackPage({
        ok: false,
        title: "Đã hủy đăng nhập Google",
        detail: "Bạn có thể đóng tab này và quay lại ứng dụng Clash Of Turf.",
      }),
    );
    return;
  }

  try {
    const claims = await exchangeGoogleAuthCode({
      code,
      redirectUri: session.redirectUri,
    });
    const authData = await authService.loginWithGoogleClaims({
      ...claims,
      deviceInfo: session.deviceInfo,
    });
    completeGoogleOAuthSession(session.pollToken, authData);

    res.status(200).type("html").send(
      renderGoogleCallbackPage({
        ok: true,
        title: "Đăng nhập Google thành công!",
        detail: "Bạn có thể đóng trang này và quay lại ứng dụng Clash Of Turf để bắt đầu chơi ngay.",
      }),
    );
  } catch (err) {
    const msg = err?.message || "Đăng nhập Google thất bại, vui lòng thử lại!";
    failGoogleOAuthSession(session.pollToken, msg);
    res.status(200).type("html").send(
      renderGoogleCallbackPage({
        ok: false,
        title: "Đăng nhập Google không thành công",
        detail: msg,
      }),
    );
  }
}

export async function pollGoogleOAuth(req, res) {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const result = pollGoogleOAuthSession(token);
  res.status(200).json({
    success: true,
    data: result,
  });
}

const deleteAccountSchema = z.object({
  password: z.string().max(128).optional(),
  confirmText: z.string().trim().max(32).optional(),
});

export async function deleteAccount(req, res) {
  const { password, confirmText } = deleteAccountSchema.parse(req.body ?? {});
  const data = await authService.deleteAccount({
    userId: req.user.id,
    password,
    confirmText,
  });
  res.status(200).json({
    success: true,
    message: "Tài khoản và dữ liệu cá nhân đã được xóa!",
    data,
  });
}
