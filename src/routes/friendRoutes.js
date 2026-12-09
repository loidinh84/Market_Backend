import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as friendController from "../controllers/friendController.js";

const router = Router();

router.use(requireAuth);
router.get("/search", friendController.search);
router.get("/", friendController.getOverview);
router.post("/request", friendController.sendRequest);
router.post("/:targetPlayerId/respond", friendController.respondRequest);
router.post("/:targetPlayerId/block", friendController.block);
router.delete("/:targetPlayerId", friendController.remove);

export default router;
