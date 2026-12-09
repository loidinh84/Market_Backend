import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as inventoryController from "../controllers/inventoryController.js";

const router = Router();

router.use(requireAuth);
router.post("/open-gift", inventoryController.openGift);

export default router;
