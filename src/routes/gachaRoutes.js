import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as gachaController from "../controllers/gachaController.js";

const router = Router();

router.use(requireAuth);
router.get("/status", gachaController.getStatus);
router.post("/buy-tickets", gachaController.buyTickets);
router.post("/pull", gachaController.pull);
router.post("/claim-milestone", gachaController.claimMilestone);
router.get("/history", gachaController.getHistory);

export default router;
