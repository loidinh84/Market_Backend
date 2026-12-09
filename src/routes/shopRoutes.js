import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as shopController from "../controllers/shopController.js";

const router = Router();

router.use(requireAuth);
router.post("/buy-character", shopController.buyCharacter);
router.post("/buy-skin", shopController.buySkin);
router.get("/transactions", shopController.getTransactions);
router.post("/buy-item", shopController.buyItem);

export default router;
