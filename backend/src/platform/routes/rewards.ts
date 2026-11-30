import crypto from "node:crypto";
import { Router } from "express";
import { one } from "../../db/pool";
import {
  battlePassState,
  claimBattlePassReward,
  processMatchRewards,
  rewardProfile,
} from "../rewardService";
import { rateLimit, requireAuth } from "../security";
import { asString, intParam, optionalString, route, ValidationError } from "../validate";

function serviceKeyMatches(header: unknown): boolean {
  const expected = process.env.GAME_SERVER_API_KEY;
  if (!expected || !header || typeof header !== "string") return false;
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(header, "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export default function rewardRoutes(): Router {
  const router = Router();

  router.get(
    "/rewards/me",
    requireAuth,
    route(async (req, res) => {
      const profile = await rewardProfile(req.auth!.id, req.auth!.accountId);
      res.setHeader("Cache-Control", "private, no-store");
      res.json(profile);
    }, "reward-me")
  );

  /**
   * Canonical trusted match-result endpoint. Only the game service holding
   * GAME_SERVER_API_KEY may call it. The matchKey is the idempotency key: a
   * retry returns the existing reward and never pays a second time.
   */
  router.post(
    "/rewards/matches",
    rateLimit({ windowMs: 60 * 1000, max: 300 }),
    route(async (req, res) => {
      if (!process.env.GAME_SERVER_API_KEY) {
        res.status(503).json({ error: "Reward processing is not configured on this server." });
        return;
      }
      if (!serviceKeyMatches(req.headers["x-ogfn-service-key"])) {
        res.status(401).json({ error: "A valid game-service key is required for match rewards." });
        return;
      }

      const accountId = asString(req.body.accountId, "accountId", 64);
      const matchKey =
        optionalString(req.body.matchKey, "matchKey", 128) ||
        optionalString(req.body.clientMatchId, "clientMatchId", 128);
      if (!matchKey || matchKey.length < 8) {
        throw new ValidationError("matchKey must identify the match and be at least 8 characters");
      }
      const placement = intParam(req.body.placement, "placement", 1, 100);
      const eliminations = intParam(req.body.eliminations, "eliminations", 0, 99);
      const playlist = optionalString(req.body.playlist, "playlist", 64) || "playlist_defaultsolo";

      const user = await one<{ id: string }>(
        `SELECT id FROM users WHERE account_id = $1 AND deleted_at IS NULL`,
        [accountId]
      );
      if (!user) {
        res.status(404).json({ error: "Account not found" });
        return;
      }

      const result = await processMatchRewards({
        userId: user.id,
        matchKey,
        playlist,
        placement,
        eliminations,
        metadata: {
          reportedBy: "service",
          userAgent: req.headers["user-agent"] ?? null,
          sourceIp: req.ip ?? null,
        },
      });

      res.status(result.duplicate ? 200 : 201).json(result);
    }, "reward-match")
  );

  router.get(
    "/battlepass",
    requireAuth,
    route(async (req, res) => {
      const state = await battlePassState(req.auth!.id, req.auth!.accountId);
      res.setHeader("Cache-Control", "private, no-store");
      res.json(state);
    }, "battlepass")
  );

  router.post(
    "/battlepass/claim",
    rateLimit({ windowMs: 60 * 1000, max: 60 }),
    requireAuth,
    route(async (req, res) => {
      const rewardId = asString(req.body.rewardId, "rewardId", 256);
      const result = await claimBattlePassReward(req.auth!.id, req.auth!.accountId, rewardId);
      res.status(result.duplicate ? 200 : 201).json(result);
    }, "battlepass-claim")
  );

  return router;
}
