import { z } from "zod";
import * as authService from "../services/authenService.js";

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

const deleteAccountSchema = z.object({
  password: z
    .string()
    .min(1, "Vui lòng nhập mật khẩu để xác nhận xóa tài khoản!"),
});

export async function deleteAccount(req, res) {
  const { password } = deleteAccountSchema.parse(req.body);
  const data = await authService.deleteAccount({
    userId: req.user.id,
    password,
  });
  res.status(200).json({
    success: true,
    message: "Tài khoản và dữ liệu cá nhân đã được xóa!",
    data,
  });
}
