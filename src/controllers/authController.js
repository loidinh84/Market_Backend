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
