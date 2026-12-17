import { Router } from "express";
import * as systemController from "../controllers/systemController.js";

const router = Router();

router.get("/bootstrap", systemController.bootstrap);
router.post("/notifications/broadcast", systemController.broadcastNotification);

export default router;
