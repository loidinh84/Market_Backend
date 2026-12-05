import express from "express";
import cors from "cors";
import helmet from "helmet";
import prisma from "./config/db.js";
import errorHandler from "./middlewares/errorHandler.js";
import authRoutes from "./routes/authRoutes.js";
import systemRoutes from "./routes/systemRoutes.js";
import playerRoutes from "./routes/playerRoutes.js";
import ShopRoutes from "./routes/shopRoutes.js";

const app = express();

app.use(cors());
app.use(express.json());
app.use(helmet());

app.use("/api/auth", authRoutes);
app.use("/api/system", systemRoutes);
app.use("/api/player", playerRoutes);
app.use("/api/shop", ShopRoutes);

app.get("/api/health", async (req, res) => {
  try {
    const result = await prisma.$queryRaw`SELECT NOW() AS db_time`;
    res.status(200).json({
      success: true,
      message: "Clash Of Turf API is running",
      dbTime: result[0].db_time,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: "Health check error",
    });
  }
});

app.use(errorHandler);
export default app;
