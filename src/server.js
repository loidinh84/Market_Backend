import "dotenv/config";
import app from "./app.js";

const PORT = process.env.PORT;
if (!PORT) {
  throw new Error("Missing required environment variable: PORT");
}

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
