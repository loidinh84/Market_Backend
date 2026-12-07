import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as characterController from "../controllers/characterController.js";

const router = Router();

router.use(requireAuth);
router.post("/:characterId/upgrade", characterController.upgradeStats);

export default router;
