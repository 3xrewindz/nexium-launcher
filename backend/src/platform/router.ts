import { Router } from "express";
import authRoutes from "./routes/auth";
import publicRoutes from "./routes/public";
import arenaRoutes from "./routes/arena";
import socialRoutes from "./routes/social";
import launcherRoutes from "./routes/launcher";
import matchmakingRoutes from "./routes/matchmaking";
import adminRoutes from "./routes/admin";
import rewardRoutes from "./routes/rewards";

/**
 * OGFN platform API. Mounted at /api/v1, separate from the Fortnite game
 * protocol routes (which stay at /account, /fortnite, /party, ...).
 */
export default function platformRouter(): Router {
  const router = Router();

  router.get("/health", async (_req, res) => {
    const { databaseHealth } = await import("../db/pool");
    const health = await databaseHealth();
    res.status(health.ok ? 200 : 503).json({
      ok: health.ok,
      database: health,
      service: "ogfn-backend",
      // Lets the desktop launcher confirm the listener on its port is the
      // backend it started (and not an unrelated process).
      instanceId: process.env.OGFN_INSTANCE_ID || null,
      local: process.env.OGFN_LOCAL_MODE === "true",
      version: process.env.APP_VERSION || "1.0.0",
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  router.use("/auth", authRoutes());
  router.use("/", publicRoutes());
  router.use("/arena", arenaRoutes());
  router.use("/", rewardRoutes());
  router.use("/", socialRoutes());
  router.use("/launcher", launcherRoutes());
  router.use("/", matchmakingRoutes());
  router.use("/admin", adminRoutes());

  router.use((_req, res) => {
    res.status(404).json({ error: "API route not found" });
  });

  return router;
}
