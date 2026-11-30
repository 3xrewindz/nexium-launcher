import { Router } from "express";
import log from "../utils/log";
import crypto from "crypto";
import Accounts from "../models/Accounts";
import { getEnv } from "../utils";
import { v4 as uuid } from "uuid";
import verifyToken from "../middleware/verifyToken";
import Cache from "../middleware/Cache";
import { one } from "../db/pool";
import {
  availableServerCount,
  createTicket,
  getPlayerRegion,
  getSessionForAccount,
  markSessionConnected,
  normalizePlaylist,
  normalizeRegion,
  REGION_LABELS,
} from "../platform/matchmakingService";

function encryptAES256(input: string, key: string): string {
  const keyBytes: Buffer = Buffer.from(key, "utf8");
  const inputBytes: Buffer = Buffer.from(input, "utf8");

  const sha256 = crypto.createHash("sha256");
  const hashedKeyBytes = sha256.update(keyBytes).digest();

  const iv = crypto.randomBytes(16);
  const aes = crypto.createCipheriv("aes-256-cbc", hashedKeyBytes, iv);
  aes.setAutoPadding(true);

  const encryptedData = Buffer.concat([aes.update(inputBytes), aes.final()]);

  const combinedData = Buffer.concat([iv, encryptedData]);

  const encryptedBase64: string = combinedData.toString("base64");
  return encryptedBase64;
}

export function decryptAES256(encryptedBase64: string, key: string): string {
  const keyBytes: Buffer = Buffer.from(key, "utf8");
  const sha256 = crypto.createHash("sha256");
  const hashedKeyBytes = sha256.update(keyBytes).digest();

  const encryptedData: Buffer = Buffer.from(encryptedBase64, "base64");

  const iv = encryptedData.slice(0, 16);
  const encryptedText = encryptedData.slice(16);

  const aes = crypto.createDecipheriv("aes-256-cbc", hashedKeyBytes, iv);
  aes.setAutoPadding(true);

  let decryptedData = aes.update(encryptedText);
  decryptedData = Buffer.concat([decryptedData, aes.final()]);

  return decryptedData.toString("utf8");
}

function matchmakerServiceUrl(): string {
  const configured = String(process.env.PUBLIC_MATCHMAKER_URL || "").trim();
  if (configured) return configured;
  // A loopback URL is only valid for an explicitly local developer stack. A
  // production player must never receive a local address.
  if (String(process.env.OGFN_LOCAL_MODE || "").toLowerCase() === "true") {
    return `ws://127.0.0.1:${getEnv("MATCHMAKER_PORT")}`;
  }
  throw Object.assign(new Error("PUBLIC_MATCHMAKER_URL is not configured on this game service."), {
    status: 503,
    code: "matchmaker_not_configured",
  });
}

export default function initRoute(router: Router): void {
  router.get(
    "/fortnite/api/game/v2/matchmakingservice/ticket/player/:accountId",
    Cache,
    verifyToken,
    async (req, res) => {
      try {
        const { accountId } = req.params;
        const bucketId = req.query.bucketId as string;

        const account = await Accounts.findOne({ accountId }).cacheQuery();
        const accessToken = req.headers.authorization
          ?.split("bearer ")[1]
          ?.replace("eg1~", "");

        if (!account) {
          return res.status(404).json({ error: "Account not found." });
        }

        if (account.banned) {
          return res.status(403).json({ error: "This account is banned from matchmaking." });
        }

        if (!bucketId || !accountId) {
          return res.status(400).json({ error: "A playlist bucket is required." });
        }

        const bucketIds = bucketId.split(":");
        if (bucketIds.length < 4) {
          return res.status(400).json({ error: "The playlist bucket is malformed." });
        }

        const currentBucketId = bucketIds[0];
        const playlist = normalizePlaylist(bucketIds[3]);
        let region = normalizeRegion(bucketIds[2]);
        const user = await one<{ id: string }>(`SELECT id FROM users WHERE account_id = $1`, [
          accountId,
        ]);

        // The launcher's region selection is the source of truth. The game
        // client's own region string is only a fallback for older launchers.
        if (user) {
          const preferred = await getPlayerRegion(user.id);
          if (preferred) region = preferred;
        }

        if (!region) {
          return res.status(400).json({
            error: "Select a supported region: NA East, NA West, NA Central or EU.",
            code: "unsupported_region",
          });
        }

        const available = await availableServerCount(region, playlist, currentBucketId);
        if (available === 0) {
          return res.status(503).json({
            error: `${REGION_LABELS[region]} has no reachable game server for this playlist right now.`,
            code: "no_game_servers",
            region,
            playlist,
          });
        }

        if (!user) {
          return res.status(403).json({ error: "This game account has no platform account." });
        }

        const ticket = await createTicket({
          userId: user.id,
          accountId,
          buildId: currentBucketId,
          playlist,
          region,
          partySize: 1,
        });

        // Keep these cookies for the legacy server/session lookup path. The
        // new central matchmaker does not trust them over the signed payload.
        res.cookie("currentBuildUniqueId", currentBucketId);
        res.cookie("playlist", playlist);
        res.cookie("region", region);
        res.cookie("ticketId", ticket.ticket_id);

        return res.status(200).json({
          serviceUrl: matchmakerServiceUrl(),
          ticketType: "mms-player",
          payload: JSON.stringify({
            playerId: accountId,
            partyPlayerIds: [accountId],
            bucketId: `${bucketIds.join(":")}:PC:public:1`,
            attributes: {
              "player.userAgent": req.headers["user-agent"],
              "player.preferredSubregion": req.query["player.subregions"]?.toString().split(",")[0],
              "player.option.spectator": "false",
              "player.inputTypes": "",
              "player.revision": "1",
              "player.teamFormat": "fun",
            },
            expireAt: new Date(Date.now() + 32 * 60 * 60 * 1000).toISOString(),
            nonce: uuid(),
          }),
          signature: encryptAES256(
            JSON.stringify({
              ticketId: ticket.ticket_id,
              accountId,
              buildId: currentBucketId,
              playlist,
              region,
              customKey: (req.query["player.option.customKey"] as string) || "NONE",
              accessToken,
              timestamp: new Date().toISOString(),
            }),
            getEnv("CLIENT_SECRET")
          ),
        });
      } catch (error) {
        const err: Error & { status?: number; code?: string } = error as any;
        log.error(`An error occurred: ${err.message}`, "Matchmaking");
        return res.status(err.status || 500).json({
          error: err.message || "Internal Server Error",
          ...(err.code ? { code: err.code } : {}),
        });
      }
    }
  );

  router.post("/fortnite/api/matchmaking/session/:sessionId/join", async (req, res) => {
    try {
      const accountId = (res.locals as any)?.decodedToken?.sub;
      if (accountId) await markSessionConnected(String(req.params.sessionId), accountId);
      res.status(204).send();
    } catch {
      res.status(204).send();
    }
  });

  router.post("/fortnite/api/matchmaking/session/matchMakingRequest", (_req, res) => {
    res.status(200).json([]);
  });

  router.get(
    "/fortnite/api/game/v2/matchmaking/account/:accountId/session/:sessionId",
    verifyToken,
    (req, res) => {
      const { accountId, sessionId } = req.params;
      res.status(200).json({ accountId, sessionId, key: "none" });
    }
  );

  router.get("/fortnite/api/matchmaking/session/findPlayer/:wildcard", (_req, res) => {
    res.status(200).send();
  });

  router.get(
    "/fortnite/api/matchmaking/session/:sessionId",
    verifyToken,
    async (req, res) => {
      const sessionId = String(req.params.sessionId);
      try {
        const accountId = (res.locals as any)?.decodedToken?.sub as string | undefined;
        if (!accountId) {
          return res.status(401).json({ error: "Authentication required." });
        }

        const assignment = await getSessionForAccount(sessionId, accountId);
        if (!assignment) {
          return res.status(404).json({
            error: "That match session is not assigned to this account.",
            code: "session_not_assigned",
          });
        }

        await markSessionConnected(sessionId, accountId);
        const server = assignment.server;
        return res.status(200).json({
          id: sessionId,
          ownerId: uuid().replace(/-/gi, "").toUpperCase(),
          ownerName: server.name,
          serverName: server.name,
          serverAddress: server.address,
          serverPort: server.port,
          maxPublicPlayers: server.capacity,
          openPublicPlayers: Math.max(0, server.capacity - server.players),
          maxPrivatePlayers: 0,
          openPrivatePlayers: 0,
          attributes: {
            REGION_s: assignment.region,
            GAMEMODE_s: "FORTATHENA",
            ALLOWBROADCASTING_b: true,
            SUBREGION_s: assignment.region,
            DCID_s: server.server_key,
            tenant_s: "Fortnite",
            MATCHMAKINGPOOL_s: "Any",
            STORMSHIELDDEFENSETYPE_i: 0,
            HOTFIXVERSION_i: 0,
            PLAYLISTNAME_s: assignment.playlist,
            SESSIONKEY_s: uuid().replace(/-/gi, "").toUpperCase(),
            TENANT_s: "Fortnite",
            BEACONPORT_i: 15009,
          },
          publicPlayers: [],
          privatePlayers: [],
          totalPlayers: server.players,
          allowJoinInProgress: false,
          shouldAdvertise: false,
          isDedicated: true,
          usesStats: false,
          allowInvites: false,
          usesPresence: false,
          allowJoinViaPresence: true,
          allowJoinViaPresenceFriendsOnly: false,
          buildUniqueId: req.cookies["currentBuildUniqueId"] || "",
          lastUpdated: new Date().toISOString(),
          started: false,
        });
      } catch (error) {
        const err = error as Error;
        log.error(`An error occurred reading match session: ${err.message}`, "Matchmaking");
        return res.status(500).json({ error: "Internal Server Error" });
      }
    }
  );
}
