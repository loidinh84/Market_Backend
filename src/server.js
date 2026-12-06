import "dotenv/config";
import app from "./app.js";

const requiredEnv = [
  "PORT",
  "DATABASE_URL",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "TOPUP_WEBHOOK_SECRET"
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

process.on("unhandledRejection", (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  console.error("Unhandled Rejection. Shutting down...", err);
  server.close(() => {
    process.exit(1);
  });
});
