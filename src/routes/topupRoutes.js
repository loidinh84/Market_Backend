import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as topupController from "../controllers/topupController.js";

const router = Router();

router.get("/packs", topupController.getPacks);
router.post("/orders", requireAuth, topupController.createOrder);
router.post("/webhook", topupController.webhook);

export default router;
