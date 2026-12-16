import { Router } from "express";
import { requireAuth } from "../middlewares/authMiddleware.js";
import { chatSendLimiter } from "../middlewares/rateLimitMiddleware.js";
import * as chatController from "../controllers/chatController.js";

const router = Router();

router.use(requireAuth);

router.get("/world/messages", chatController.getWorldMessages);
router.post(
  "/world/messages",
  chatSendLimiter,
  chatController.sendWorldMessage,
);
router.get("/team/messages", chatController.getTeamMessages);
router.post("/team/messages", chatSendLimiter, chatController.sendTeamMessage);

router.get("/conversations", chatController.listConversations);
router.post("/direct/:friendPlayerId", chatController.openDirectConversation);
router.post(
  "/direct/:friendPlayerId/messages",
  chatSendLimiter,
  chatController.sendDirectMessage,
);
router.get(
  "/conversations/:conversationId/messages",
  chatController.getMessages,
);
router.post(
  "/conversations/:conversationId/messages",
  chatSendLimiter,
  chatController.sendConversationMessage,
);
router.post("/conversations/:conversationId/read", chatController.markRead);
router.patch(
  "/conversations/:conversationId/preferences",
  chatController.updatePreferences,
);
router.post("/report", chatSendLimiter, chatController.reportAbuse);

export default router;
