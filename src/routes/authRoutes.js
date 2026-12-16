import { Router } from "express";
import * as authController from "../controllers/authController.js";
import { requireAuth } from "../middlewares/authMiddleware.js";
import { authLimiter } from "../middlewares/rateLimitMiddleware.js";

const router = Router();

router.get("/me", requireAuth, authController.me);
router.post("/register", authLimiter, authController.register);
router.post("/login", authLimiter, authController.login);
router.post("/google", authLimiter, authController.loginWithGoogle);
router.post("/google/start", authLimiter, authController.startGoogleOAuth);
router.get("/google/callback", authController.googleOAuthCallback);
router.get("/google/poll", authController.pollGoogleOAuth);
router.post("/refresh", authController.refresh);
router.post("/logout", authController.logout);
router.delete("/account", requireAuth, authController.deleteAccount);

export default router;
