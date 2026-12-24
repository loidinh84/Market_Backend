import "dotenv/config";
import prisma from "./config/db.js";
import app from "./app.js";
import { initWebSocketServer } from "./realtime/wsServer.js";
import { initMatchmaking } from "./realtime/matchmakingManager.js";
import { initChatRealtime } from "./realtime/chatManager.js";
import {
  initBattleRooms,
  createBattleRoom,
  isPlayerInBattle,
} from "./realtime/battleRoomManager.js";
import { startMaintenanceJobs } from "./utils/maintenanceJobs.js";
import { ensureRequiredMaps } from "./utils/mapCatalog.js";
import { ensureRequiredStickers } from "./utils/stickerCatalog.js";

const requiredEnv = [
  "PORT",
  "DATABASE_URL",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
];
for (const key of requiredEnv) {
  if (!process.env[key]) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
}
const PORT = process.env.PORT;

process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception. Shutting down...", err);
  process.exit(1);
});

const server = app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});

const closeWsServer = initWebSocketServer(server);
initBattleRooms();
initMatchmaking({
  onMatchReady: createBattleRoom,
  isPlayerInBattle,
});
initChatRealtime();
const stopMaintenanceJobs = startMaintenanceJobs();
ensureRequiredMaps().catch((err) => {
  console.error("[startup] ensureRequiredMaps failed:", err);
});
ensureRequiredStickers().catch((err) => {
  console.error("[startup] ensureRequiredStickers failed:", err);
});

let isShuttingDown = false;
const SHUTDOWN_TIMEOUT_MS = 10 * 1000;

async function gracefulShutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`Received ${signal}. Closing server gracefully...`);
  const forceExitTimer = setTimeout(() => {
    console.error("Graceful shutdown timed out. Forcing exit...");
    process.exit(exitCode || 1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref?.();

  try {
    stopMaintenanceJobs();
  } catch (err) {
    console.error("Error stopping maintenance jobs:", err);
  }

  try {
    closeWsServer();
  } catch (err) {
    console.error("Error closing WebSocket server:", err);
  }

  const finishClose = async () => {
    try {
      await prisma.$disconnect();
      console.log("Database disconnected. Bye!");
    } catch (err) {
      console.error("Error disconnecting Prisma:", err);
    } finally {
      clearTimeout(forceExitTimer);
      process.exit(exitCode);
    }
  };

  server.close(() => {
    finishClose();
  });
  server.closeIdleConnections?.();
}

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error("Unhandled Rejection. Shutting down...", err);
  gracefulShutdown("unhandledRejection", 1);
});

process.on("SIGTERM", () => gracefulShutdown("SIGTERM", 0));
process.on("SIGINT", () => gracefulShutdown("SIGINT", 0));
