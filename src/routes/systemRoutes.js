import { Router } from "express";
import * as systemController from "../controllers/systemController.js";

const router = Router();

router.get("/bootstrap", systemController.bootstrap);
router.get("/online-stats", systemController.onlineStats);
router.post("/notifications/broadcast", systemController.broadcastNotification);
router.post("/notifications/player", systemController.notifyPlayer);
router.post("/matches/:matchId/force-close", systemController.forceCloseMatch);
router.post("/admin/kick-player", systemController.kickPlayer);

export default router;
