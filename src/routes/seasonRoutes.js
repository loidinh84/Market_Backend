import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as seasonController from "../controllers/seasonController.js";

const router = Router();

router.use(requireAuth);
router.get("/leaderboard", seasonController.getLeaderboard);
router.post("/claim-reward", seasonController.claimReward);

export default router;
