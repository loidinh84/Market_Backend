import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as playerController from "../controllers/playerController.js";

const router = Router();

router.use(requireAuth);
router.get("/profile", playerController.getProfile);
router.patch("/privacy", playerController.updatePrivacySettings);
router.get("/:targetId/public-profile", playerController.getPublicProfile);
router.patch("/name", playerController.rename);
router.post("/initial-name", playerController.setInitialName);
router.post("/daily-login/claim", playerController.claimDailyLogin);
router.patch("/avatar", playerController.updateAvatar);
router.patch("/selected-character", playerController.selectCharacter);
router.put("/match-preferences", playerController.updateMatchPreferences);
router.patch("/equipped-skin", playerController.equipSkin);
router.post("/giftcode", playerController.redeemGiftcode);
router.post("/device-token", playerController.registerDeviceToken);
router.delete("/device-token", playerController.unregisterDeviceToken);
router.patch("/notification-settings", playerController.updateNotificationSettings);

export default router;
