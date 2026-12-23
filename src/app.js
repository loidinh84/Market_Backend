import express from "express";
import cors from "cors";
import helmet from "helmet";
import prisma from "./config/db.js";
import { apiLimiter } from "./middlewares/rateLimitMiddleware.js";
import { gzipCompression } from "./middlewares/compressionMiddleware.js";
import errorHandler from "./middlewares/errorHandler.js";
import authRoutes from "./routes/authRoutes.js";
import systemRoutes from "./routes/systemRoutes.js";
import playerRoutes from "./routes/playerRoutes.js";
import shopRoutes from "./routes/shopRoutes.js";
import characterRoutes from "./routes/characterRoutes.js";
import gachaRoutes from "./routes/gachaRoutes.js";
import inventoryRoutes from "./routes/inventoryRoutes.js";
import marketRoutes from "./routes/marketRoutes.js";
import seasonRoutes from "./routes/seasonRoutes.js";
import matchRoutes from "./routes/matchRoutes.js";
import friendRoutes from "./routes/friendRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import legalRoutes from "./routes/legalRoutes.js";

const app = express();

app.set("trust proxy", 1);
app.use(cors());
app.use(helmet());
app.use(gzipCompression);
app.use(express.json({ limit: "100kb" }));

// Health check đặt trước rate-limiter để Render probe không bao giờ bị chặn 429
app.get("/api/health", async (req, res) => {
  try {
    const result = await prisma.$queryRaw`SELECT NOW() AS db_time`;
    res.status(200).json({
      success: true,
      message: "Clash Of Turf API is running",
      dbTime: result[0].db_time,
    });
  } catch (err) {
    res.status(503).json({
      success: false,
      message: "Dịch vụ tạm thời gián đoạn",
    });
  }
});

app.use("/api/", apiLimiter);
app.use("/api/auth", authRoutes);
app.use("/api/system", systemRoutes);
app.use("/api/player", playerRoutes);
app.use("/api/shop", shopRoutes);
app.use("/api/characters", characterRoutes);
app.use("/api/gacha", gachaRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/market", marketRoutes);
app.use("/api/seasons", seasonRoutes);
app.use("/api/matches", matchRoutes);
app.use("/api/friends", friendRoutes);
app.use("/api/chat", chatRoutes);
app.use("/", legalRoutes);

app.use("/api", (req, res) => {
  res.status(404).json({
    success: false,
    message: "Tính năng này hiện chưa khả dụng!",
  });
});

app.use(errorHandler);
export default app;
