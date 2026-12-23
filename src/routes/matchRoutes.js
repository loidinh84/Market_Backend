import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as matchController from "../controllers/matchController.js";

const router = Router();

router.use(requireAuth);
router.post("/start", matchController.startMatch);
router.post("/:matchId/finish", matchController.finishMatch);
router.post("/:matchId/like", matchController.likeMatchPlayer);
router.post("/:matchId/report", matchController.reportMatchPlayer);
router.get("/history", matchController.getHistory);

export default router;
