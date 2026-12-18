import { Router } from "express";
import * as systemController from "../controllers/systemController.js";

const router = Router();

router.get("/online-stats", systemController.onlineStats);

router.get("/bootstrap", systemController.bootstrap);
router.post("/notifications/broadcast", systemController.broadcastNotification);
router.post("/notifications/player", systemController.notifyPlayer);
router.post("/matches/:matchId/force-close", systemController.forceCloseMatch);

export default router;
