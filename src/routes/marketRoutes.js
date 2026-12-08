import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import * as marketController from "../controllers/marketController.js";

const router = Router();

router.use(requireAuth);
router.get("/listings", marketController.getListings);
router.post("/listings", marketController.createListing);
router.delete("/listings/:listingId", marketController.cancelListing);
router.post("/listings/:listingId/buy", marketController.buyListing);

export default router;
