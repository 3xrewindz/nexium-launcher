import "./platform/env";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import winston from "winston";
import fs from "node:fs";
import path from "node:path";
import { getEnv } from "./utils";
import Route from "./handlers/Route";
import Database from "./handlers/Database";
import log, { getMethodColor, getStatusCodeColor } from "./utils/log";
import Schedule from "./utils/storefront/ScheduleStorefront";
import platformRouter from "./platform/router";
import { assertSecrets, config, corsOrigins, logDirectory } from "./platform/config";
import { ensureBootstrapAdmin } from "./platform/accountService";
import { closePool } from "./db/pool";

const logsDirectory = logDirectory();
fs.mkdirSync(logsDirectory, { recursive: true });

const logger = winston.createLogger({
  level: "info",
  format: winston.format.json(),
  transports: [new winston.transports.File({ filename: path.join(logsDirectory, "ogfn-backend.log") })],
});

const app = express();
const missingUrls: Set<string> = new Set<string>();

/** Keep access tokens and exchange codes out of request logs. */
function redactUrl(value: string): string {
  return value
    .replace(/(eg1~)[^/?#&]+/g, "$1<redacted>")
    .replace(/(access_token|refresh_token|exchange_code)=([^&]+)/gi, "$1=<redacted>");
}

async function main(): Promise<void> {
  assertSecrets();

  app.set("trust proxy", config.trustProxy ? 1 : false);
  app.disable("x-powered-by");

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: false,
    })
  );

  const allowedOrigins = corsOrigins();
  app.use(
    cors({
      origin(origin, callback) {
        // Same-origin requests and desktop clients send no Origin header.
        if (!origin) return callback(null, true);
        if (allowedOrigins.length === 0) return callback(null, true);
        if (allowedOrigins.includes(origin.replace(/\/+$/, ""))) return callback(null, true);
        return callback(new Error(`Origin ${origin} is not allowed`));
      },
      credentials: true,
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-OGFN-Client", "X-OGFN-Device", "X-OGFN-Service-Key"],
      maxAge: 600,
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: "4mb" }));
  app.use(express.urlencoded({ extended: false, limit: "1mb" }));

  if (String(process.env.ENABLE_LOGS || "false") === "true") {
    app.use((req, res, next) => {
      const started = process.hrtime();
      res.on("finish", () => {
        const elapsed = process.hrtime(started);
        const ms = (elapsed[0] * 1e9 + elapsed[1]) / 1e6;
        const url = redactUrl(req.originalUrl);
        logger.info({ method: req.method, url, status: res.statusCode, ms });
        log.info(
          `(${getMethodColor(req.method)(req.method)}) (${getStatusCodeColor(
            res.statusCode
          )(String(res.statusCode))}) (${ms.toFixed(1)}ms) ${url}`,
          "Server"
        );
      });
      next();
    });
  }

  app.get("/healthz", (_req, res) => {
    res.json({ ok: true, service: "ogfn-backend", uptime: Math.floor(process.uptime()) });
  });

  // Fortnite game protocol routes (OAuth, MCP, parties, matchmaking, ...).
  // They must be registered before the platform router, whose /api/v1
  // catch-all would otherwise shadow game endpoints such as user/setting.
  await Route.initializeRoutes(app);

  app.use("/api/v1", platformRouter());

  await Database.connect();
  await ensureBootstrapAdmin();

  app.use((req, res) => {
    const fullUrl = req.originalUrl.split("?")[0];
    res.setHeader("Content-Type", "application/json");

    if (!missingUrls.has(fullUrl)) {
      logger.info(`MISSING URL ${fullUrl}`);
      if (missingUrls.size < 5000) missingUrls.add(fullUrl);
    }

    res.status(404).json({
      status: 404,
      errorCode: "errors.com.ogfn.backend.route.not_found",
      errorMessage: "Sorry, the resource you were trying to find could not be found.",
      numericErrorCode: 1004,
      originatingService: "any",
      intent: "prod",
    });
  });

  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.error(error?.stack || String(error));
    if (res.headersSent) return;
    res.status(500).json({ error: "Internal server error" });
  });

  if (config.xmppEnabled) {
    await import("./xmpp/xmpp");
    await import("./xmpp/matchmaker/matchmaker");
  }

  const server = app.listen(config.port, config.host, () => {
          log.log(`Nexium backend listening on http://${config.host}:${config.port}`, "Server", "blueBright");
    log.log(`Public origin: ${process.env.PUBLIC_BASE_URL || "(not configured)"}`, "Server", "blueBright");
  });

  server.on("error", (error) => {
    log.error(`HTTP server error: ${error.message}`, "Server");
  });

  if (process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_BOT_TOKEN !== "BOT_TOKEN_HERE") {
    import("./bot/bot").catch((error) => {
      log.error(`Discord bot failed to start: ${error.message}`, "Bot");
    });
  }

  Schedule().catch((error) => log.error(`Storefront scheduler: ${error.message}`, "Schedule"));

  const shutdown = async (signal: string) => {
    log.log(`${signal} received, shutting down`, "Server", "yellow");
    server.close();
    await closePool().catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

process.on("unhandledRejection", (reason) => {
  log.error(`Unhandled rejection: ${reason}`, "Server");
});

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(`Error initializing Nexium backend: ${(error as Error).message}`);
  process.exit(1);
});
