import { WebSocketServer as Server } from "ws";
import express from "express";
import { getEnv } from "../utils";
import log from "../utils/log";
import chalk from "chalk";
import HandleConnection from "./helpers/HandleConnection";
import { Saves } from "./types/Saves";
import { Globals } from "./types/XmppTypes";
import { v4 as uuid } from "uuid";
import xmlbuilder from "xmlbuilder";
import { DateTime } from "luxon";
import HandleClose from "./helpers/HandleClose";

const app = express();

chalk.level = 3;

const wss = new Server({
  server: app.listen(
    Number(process.env.XMPP_PORT || 5433),
    process.env.XMPP_HOST || "0.0.0.0"
  ),
});

// init
(global as any).Clients = [];
(global as any).accountId = "";
(global as any).jid = "";
(global as any).MUCs = {};

wss.on("listening", () => {
  log.custom(`XMPP listening on port ${process.env.XMPP_PORT || 5433}`, "XMPP");
});

wss.on("error", (error: Error) => {
  log.error(`XMPP server error: ${error.message}`, "XMPP");
});

wss.on("connection", async (socket, request: express.Request) => {
  HandleConnection.handleConnection(socket, Globals.UUID, request);

  socket.on("close", () => {
    HandleClose.handleClose(socket);
  });
});

app.use("/clients", async (req, res) => {
  if (!res.locals.hasWebSocket) {
    res.send({
      connectedClients: (global as any).Clients.length,
      clients: (global as any).Clients.map(
        (client: { displayName: string }) => client.displayName
      ),
    });
  } else {
    res.status(400).json({ error: "BadRequest" });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: "Route not Found." });
});
