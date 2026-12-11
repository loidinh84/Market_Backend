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

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error("Unhandled Rejection. Shutting down...", err);
  server.close(() => {
    process.exit(1);
  });
});

async function gracefulShutdown(signal) {
  console.log(`Received ${signal}. Closing server gracefully...`);
  closeWsServer();
  server.close(async () => {
    await prisma.$disconnect();
    console.log("Database disconnected. Bye!");
    process.exit(0);
  });
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
