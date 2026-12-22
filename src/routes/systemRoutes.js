import crypto from "node:crypto";
import { Router } from "express";
import * as systemController from "../controllers/systemController.js";

const router = Router();

function requireAdminApiKey(req, res, next) {
  const expected = String(process.env.ADMIN_API_KEY || "").trim();
  if (!expected) {
    return res.status(503).json({
      success: false,
      message: "ADMIN_API_KEY chưa được cấu hình trên Market-backend!",
    });
  }
  const provided = String(req.headers["x-admin-api-key"] || "").trim();
  const bufA = Buffer.from(provided, "utf-8");
  const bufB = Buffer.from(expected, "utf-8");
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return res.status(401).json({
      success: false,
      message: "ADMIN_API_KEY không hợp lệ!",
    });
  }
  return next();
}

router.get("/bootstrap", systemController.bootstrap);
router.get("/online-stats", requireAdminApiKey, systemController.onlineStats);
router.post(
  "/notifications/player",
  requireAdminApiKey,
  systemController.notifyPlayer,
);
router.post(
  "/notifications/broadcast",
  requireAdminApiKey,
  systemController.broadcastNotification,
);
router.post(
  "/matches/:matchId/force-close",
  requireAdminApiKey,
  systemController.forceCloseMatch,
);

export default router;
