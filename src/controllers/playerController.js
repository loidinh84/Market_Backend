import { z } from "zod";
import * as playerService from "../services/playerService.js";
import * as pushNotificationService from "../services/pushNotificationService.js";

const renameSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, "Tên hiển thị quá ngắn!")
    .max(24, "Tên hiển thị quá dài!"),
});

const updateAvatarSchema = z
  .object({
    avatarStyleIndex: z
      .number()
      .int()
      .min(0, "Ảnh đại diện không hợp lệ!")
      .max(50, "Ảnh đại diện không hợp lệ!")
      .optional(),
    avatarFrameIndex: z
      .number()
      .int()
      .min(0, "Khung đại diện không hợp lệ!")
      .max(50, "Khung đại diện không hợp lệ!")
      .optional(),
  })
  .refine(
    (val) =>
      val.avatarStyleIndex !== undefined ||
      val.avatarFrameIndex !== undefined,
    { message: "Vui lòng chọn ảnh hoặc khung đại diện!" },
  );

const giftcodeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, "Vui lòng nhập mã quà tặng!")
    .max(32, "Mã quà tặng không hợp lệ!"),
});

const selectCharacterSchema = z.object({
  characterId: z.number().int().min(0),
});

const matchPreferencesSchema = z.object({
  playType: z.enum(["Normal", "Ranked", "Bot", "Custom"]),
  teamMode: z.enum(["1v1", "2v2"]),
  mapId: z.string().min(1),
  botDifficulty: z.enum(["Easy", "Medium", "Hard"]).default("Easy"),
  customConfig: z.record(z.string(), z.unknown()).default({}),
});

const equipSkinSchema = z.object({
  skinId: z.string().trim().min(1, "Vui lòng chọn trang phục!"),
});

const privacySettingsSchema = z.object({
  publicProfile: z.boolean().optional(),
  showMatchHistory: z.boolean().optional(),
  showRankStats: z.boolean().optional(),
  showCharacters: z.boolean().optional(),
  allowFriendRequests: z.boolean().optional(),
});

const registerDeviceTokenSchema = z.object({
  token: z
    .string()
    .trim()
    .min(20, "Device token không hợp lệ!")
    .max(512, "Device token quá dài!"),
  platform: z.enum(["android", "ios"]).default("android"),
  pushEnabled: z.boolean().optional().default(true),
});

const unregisterDeviceTokenSchema = z.object({
  token: z
    .string()
    .trim()
    .min(20, "Device token không hợp lệ!")
    .max(512, "Device token quá dài!"),
});

const notificationSettingsSchema = z.object({
  pushEnabled: z.boolean(),
  token: z.string().trim().min(20).max(512).optional(),
  platform: z.enum(["android", "ios"]).optional().default("android"),
});

export async function getProfile(req, res) {
  const data = await playerService.getProfile(req.user.id);

  res.status(200).json({ success: true, data });
}

export async function rename(req, res) {
  const { displayName } = renameSchema.parse(req.body);

  const data = await playerService.renamePlayer(req.user.id, displayName);

  res.status(200).json({ success: true, data });
}

export async function updateAvatar(req, res) {
  const { avatarStyleIndex, avatarFrameIndex } = updateAvatarSchema.parse(
    req.body,
  );

  const data = await playerService.updateAvatar(
    req.user.id,
    avatarStyleIndex,
    avatarFrameIndex,
  );

  res.status(200).json({ success: true, data });
}

export async function redeemGiftcode(req, res) {
  const { code } = giftcodeSchema.parse(req.body);

  const data = await playerService.redeemGiftcode(req.user.id, code);

  res.status(200).json({ success: true, message: data.message, data });
}

export async function selectCharacter(req, res) {
  const { characterId } = selectCharacterSchema.parse(req.body);

  const data = await playerService.selectCharacter(req.user.id, characterId);
  res.status(200).json({ success: true, data });
}

export async function updateMatchPreferences(req, res) {
  const body = matchPreferencesSchema.parse(req.body);
  const data = await playerService.updateMatchPreferences(req.user.id, body);

  res.status(200).json({ success: true, data });
}

export async function equipSkin(req, res) {
  const { skinId } = equipSkinSchema.parse(req.body);

  const data = await playerService.equipSkin(req.user.id, skinId);

  res.status(200).json({ success: true, data });
}

export async function setInitialName(req, res) {
  const { displayName } = renameSchema.parse(req.body);

  const data = await playerService.setInitialName(req.user.id, displayName);

  res.status(200).json({ success: true, data });
}

export async function claimDailyLogin(req, res) {
  const data = await playerService.claimDailyLogin(req.user.id);

  res.status(200).json({ success: true, data });
}

export async function updatePrivacySettings(req, res) {
  const body = privacySettingsSchema.parse(req.body ?? {});
  const data = await playerService.updatePrivacySettings(req.user.id, body);

  res.status(200).json({ success: true, data });
}

export const updatePrivacy = updatePrivacySettings;

export async function getPublicProfile(req, res) {
  const targetId = String(req.params.targetId ?? req.params.targetIdOrCode ?? "").trim();
  const data = await playerService.getPublicProfile(req.user.id, targetId);

  res.status(200).json({ success: true, data });
}

export async function registerDeviceToken(req, res) {
  const body = registerDeviceTokenSchema.parse(req.body);
  const data = await pushNotificationService.registerDeviceToken({
    playerId: req.user.id,
    token: body.token,
    platform: body.platform,
    pushEnabled: body.pushEnabled,
  });

  res.status(200).json({ success: true, data });
}

export async function unregisterDeviceToken(req, res) {
  const rawToken =
    typeof req.body?.token === "string"
      ? req.body.token
      : typeof req.query?.token === "string"
        ? req.query.token
        : "";
  const { token } = unregisterDeviceTokenSchema.parse({ token: rawToken });
  const data = await pushNotificationService.unregisterDeviceToken({
    playerId: req.user.id,
    token,
  });

  res.status(200).json({ success: true, data });
}

export async function updateNotificationSettings(req, res) {
  const body = notificationSettingsSchema.parse(req.body);
  const data = await pushNotificationService.updateNotificationSettings({
    playerId: req.user.id,
    pushEnabled: body.pushEnabled,
    token: body.token ?? null,
    platform: body.platform,
  });

  res.status(200).json({ success: true, data });
}
