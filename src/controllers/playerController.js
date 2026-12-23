import { z } from "zod";
import * as playerService from "../services/playerService.js";

const renameSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, "Tên hiển thị quá ngắn!")
    .max(24, "Tên hiển thị quá dài!"),
});

const updateAvatarSchema = z.object({
  avatarStyleIndex: z
    .number()
    .int()
    .min(0, "Ảnh đại diện không hợp lệ!")
    .max(50, "Ảnh đại diện không hợp lệ!"),
  avatarFrameIndex: z
    .number()
    .int()
    .min(0, "Khung đại diện không hợp lệ!")
    .max(50, "Khung đại diện không hợp lệ!")
    .optional(),
});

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
  publicProfile: z.boolean().default(true),
  showMatchHistory: z.boolean().default(true),
  showRankStats: z.boolean().default(true),
  showCharacters: z.boolean().default(true),
  allowFriendRequests: z.boolean().default(true),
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

export async function updatePrivacy(req, res) {
  const body = privacySettingsSchema.parse(req.body ?? {});
  const data = await playerService.updatePrivacySettings(req.user.id, body);

  res.status(200).json({ success: true, data });
}

export async function getPublicProfile(req, res) {
  const targetIdOrCode = String(req.params.targetIdOrCode ?? "").trim();
  const data = await playerService.getPublicProfile(req.user.id, targetIdOrCode);

  res.status(200).json({ success: true, data });
}
