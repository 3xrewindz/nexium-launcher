import { WebSocketServer as Server } from "ws";
import express from "express";
import log from "../../utils/log";
import chalk from "chalk";
import { getEnv } from "../../utils";
import HandleConnection from "./helpers/HandleConnection";
import http from "http";
import { allocateMatches, cleanupMatchmaking } from "../../platform/matchmakingService";

const app = express();
chalk.level = 3;

const wss = new Server({
  server: app.listen(
    Number(process.env.MATCHMAKER_PORT || 5135),
    process.env.MATCHMAKER_HOST || "0.0.0.0"
  ),
});

// init
(global as any).MMClients = [];
(global as any).MMUser = [];

wss.on("listening", () => {
  log.custom(
    `Matchmaker listening on port ${process.env.MATCHMAKER_PORT || 5135}`,
    "Matchmaker"
  );
});

wss.on("error", (error: Error) => {
  log.error(`Matchmaker server error: ${error.message}`, "Matchmaker");
});

wss.on("connection", async (socket, request: express.Request) => {
  await HandleConnection.handleConnection(socket, request, request.headers);
});

// The allocator is deliberately outside the WebSocket handler: a player who
// has queued must be matched even if their socket is temporarily busy. The
// database transaction in allocateMatches makes overlapping ticks safe.
const allocationTimer = setInterval(() => {
  void allocateMatches().catch((error) =>
    log.error(`Allocation tick failed: ${error.message}`, "Matchmaker")
  );
}, 1000);
allocationTimer.unref?.();

const cleanupTimer = setInterval(() => {
  void cleanupMatchmaking().catch((error) =>
    log.error(`Cleanup tick failed: ${error.message}`, "Matchmaker")
  );
}, 30_000);
cleanupTimer.unref?.();

app.use("/clients", async (req, res) => {
  if (!res.locals.hasWebSocket) {
    res.send({
      connectedClients: (global as any).MMClients.length,
      clients: (global as any).MMUser.map(
        (client: { accountId: string }) => client.accountId
      ),
    });
  } else {
    res.status(400).json({ error: "BadRequest" });
  }
});
