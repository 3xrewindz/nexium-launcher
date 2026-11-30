import { Router } from "express";
import crypto from "node:crypto";
import { one, query, withTransaction } from "../../db/pool";
import { requireAuth } from "../security";
import { asString, handleError, optionalString, route } from "../validate";

async function addGameFriend(accountId: string, friendAccountId: string): Promise<void> {
  const entry = JSON.stringify([{ accountId: friendAccountId, createdAt: new Date().toISOString() }]);
  await query(
    `UPDATE game_documents
        SET data = jsonb_set(data, '{friends,accepted}',
              COALESCE(data #> '{friends,accepted}', '[]'::jsonb) || $2::jsonb, true),
            updated_at = now()
      WHERE collection = 'Friends' AND id = $1`,
    [accountId, entry]
  );
}

async function removeGameFriend(accountId: string, friendAccountId: string): Promise<void> {
  const doc = await one<{ data: any }>(
    `SELECT data FROM game_documents WHERE collection = 'Friends' AND id = $1`,
    [accountId]
  );
  if (!doc) return;
  const friends = doc.data?.friends ?? {};
  friends.accepted = (friends.accepted ?? []).filter(
    (entry: any) => entry.accountId !== friendAccountId
  );
  await query(
    `UPDATE game_documents SET data = jsonb_set(data, '{friends}', $2::jsonb, true), updated_at = now()
      WHERE collection = 'Friends' AND id = $1`,
    [accountId, JSON.stringify(friends)]
  );
}

function partyCode(): string {
  return crypto.randomBytes(4).toString("hex").slice(0, 7).toUpperCase();
}

export default function socialRoutes(): Router {
  const router = Router();

  router.get(
    "/friends",
    requireAuth,
    route(async (req, res) => {
      const rows = await query(
        `SELECT f.status, f.created_at, f.requester_id,
                CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END AS other_id,
                u.username, u.display_name, u.avatar_url, u.country
           FROM friendships f
           JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
          WHERE f.requester_id = $1 OR f.addressee_id = $1
          ORDER BY f.created_at DESC`,
        [req.auth!.id]
      );

      const map = (row: any) => ({
        id: row.other_id,
        username: row.username,
        displayName: row.display_name || row.username,
        avatarUrl: row.avatar_url,
        country: row.country,
        since: row.created_at,
        direction: row.requester_id === req.auth!.id ? "outgoing" : "incoming",
      });

      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        accepted: rows.rows.filter((row: any) => row.status === "accepted").map(map),
        incoming: rows.rows.filter((row: any) => row.status === "pending" && row.requester_id !== req.auth!.id).map(map),
        outgoing: rows.rows.filter((row: any) => row.status === "pending" && row.requester_id === req.auth!.id).map(map),
        blocked: rows.rows.filter((row: any) => row.status === "blocked").map(map),
      });
    }, "friends")
  );

  router.post(
    "/friends/request",
    requireAuth,
    route(async (req, res) => {
      const username = asString(req.body.username, "username", 16);
      const target = await one<{ id: string; account_id: string; username: string; banned: boolean }>(
        `SELECT id, account_id, username, banned FROM users WHERE lower(username) = lower($1)`,
        [username]
      );

      if (!target || target.banned) {
        res.status(404).json({ error: "Player not found" });
        return;
      }
      if (target.id === req.auth!.id) {
        res.status(400).json({ error: "You cannot add yourself" });
        return;
      }

      const existing = await one<{ status: string }>(
        `SELECT status FROM friendships
          WHERE least(requester_id, addressee_id) = least($1::uuid, $2::uuid)
            AND greatest(requester_id, addressee_id) = greatest($1::uuid, $2::uuid)`,
        [req.auth!.id, target.id]
      );
      if (existing) {
        res.status(409).json({ error: `A friend record already exists (${existing.status})` });
        return;
      }

      await query(`INSERT INTO friendships (requester_id, addressee_id) VALUES ($1,$2)`, [
        req.auth!.id,
        target.id,
      ]);
      res.status(201).json({ ok: true, message: `Friend request sent to ${target.username}` });
    }, "friend-request")
  );

  router.post(
    "/friends/:id/accept",
    requireAuth,
    route(async (req, res) => {
      const friendship = await one<{ id: string; requester_id: string; addressee_id: string; status: string }>(
        `SELECT * FROM friendships WHERE addressee_id = $1
           AND (requester_id = $2 OR id::text = $2) AND status = 'pending'`,
        [req.auth!.id, req.params.id]
      );
      if (!friendship) {
        res.status(404).json({ error: "No pending request from that player" });
        return;
      }

      await withTransaction(async (client) => {
        await client.query(
          `UPDATE friendships SET status = 'accepted', responded_at = now() WHERE id = $1`,
          [friendship.id]
        );
      });

      const [me, other] = await Promise.all([
        one<{ account_id: string }>(`SELECT account_id FROM users WHERE id = $1`, [req.auth!.id]),
        one<{ account_id: string }>(`SELECT account_id FROM users WHERE id = $1`, [friendship.requester_id]),
      ]);

      if (me && other) {
        await addGameFriend(me.account_id, other.account_id);
        await addGameFriend(other.account_id, me.account_id);
      }

      res.json({ ok: true });
    }, "friend-accept")
  );

  router.delete(
    "/friends/:id",
    requireAuth,
    route(async (req, res) => {
      const other = await one<{ id: string; account_id: string }>(
        `SELECT id, account_id FROM users WHERE id::text = $1 OR lower(username) = lower($1)`,
        [req.params.id]
      );
      if (!other) {
        res.status(404).json({ error: "Player not found" });
        return;
      }

      await query(
        `DELETE FROM friendships
          WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
        [req.auth!.id, other.id]
      );

      const me = await one<{ account_id: string }>(`SELECT account_id FROM users WHERE id = $1`, [req.auth!.id]);
      if (me) {
        await removeGameFriend(me.account_id, other.account_id);
        await removeGameFriend(other.account_id, me.account_id);
      }

      res.json({ ok: true });
    }, "friend-remove")
  );

  router.get(
    "/parties/me",
    requireAuth,
    route(async (req, res) => {
      const member = await one<{ party_id: string }>(
        `SELECT party_id FROM party_members WHERE user_id = $1`,
        [req.auth!.id]
      );
      if (!member) {
        res.json({ party: null });
        return;
      }
      const party = await one(`SELECT * FROM parties WHERE id = $1`, [member.party_id]);
      const members = await query(
        `SELECT m.role, m.joined_at, u.id, u.username, u.display_name, u.avatar_url
           FROM party_members m JOIN users u ON u.id = m.user_id
          WHERE m.party_id = $1 ORDER BY m.role DESC, m.joined_at`,
        [member.party_id]
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ party: { ...party, members: members.rows } });
    }, "party-me")
  );

  router.post(
    "/parties",
    requireAuth,
    route(async (req, res) => {
      const playlist = optionalString(req.body.playlist, "playlist", 64) || "playlist_defaultsolo";
      const region = optionalString(req.body.region, "region", 8) || "NAE";
      const maxSize = Math.min(16, Math.max(1, Number(req.body.maxSize || 4)));

      await query(`DELETE FROM parties WHERE leader_id = $1 AND id NOT IN (SELECT party_id FROM party_members WHERE user_id = $1)`, [
        req.auth!.id,
      ]);
      await query(`DELETE FROM party_members WHERE user_id = $1`, [req.auth!.id]);

      const created = await withTransaction(async (client) => {
        const party = await client.query(
          `INSERT INTO parties (code, leader_id, playlist, region, max_size)
           VALUES ($1,$2,$3,$4,$5) RETURNING *`,
          [partyCode(), req.auth!.id, playlist, region, maxSize]
        );
        await client.query(
          `INSERT INTO party_members (party_id, user_id, role) VALUES ($1,$2,'leader')`,
          [party.rows[0].id, req.auth!.id]
        );
        return party.rows[0];
      });

      res.status(201).json({ party: created });
    }, "party-create")
  );

  router.post(
    "/parties/:code/join",
    requireAuth,
    route(async (req, res) => {
      const party = await one<{ id: string; max_size: number; is_open: boolean }>(
        `SELECT id, max_size, is_open FROM parties WHERE upper(code) = upper($1)`,
        [req.params.code]
      );
      if (!party) {
        res.status(404).json({ error: "Party not found" });
        return;
      }
      if (!party.is_open) {
        res.status(403).json({ error: "This party is invite-only" });
        return;
      }
      const count = await one<{ count: number }>(
        `SELECT count(*)::int AS count FROM party_members WHERE party_id = $1`,
        [party.id]
      );
      if ((count?.count ?? 0) >= party.max_size) {
        res.status(409).json({ error: "This party is full" });
        return;
      }

      await withTransaction(async (client) => {
        await client.query(`DELETE FROM party_members WHERE user_id = $1`, [req.auth!.id]);
        await client.query(
          `INSERT INTO party_members (party_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [party.id, req.auth!.id]
        );
      });

      res.json({ ok: true, partyId: party.id });
    }, "party-join")
  );

  router.delete(
    "/parties/leave",
    requireAuth,
    route(async (req, res) => {
      const member = await one<{ party_id: string }>(
        `SELECT party_id FROM party_members WHERE user_id = $1`,
        [req.auth!.id]
      );
      if (!member) {
        res.json({ ok: true });
        return;
      }

      const party = await one<{ leader_id: string }>(`SELECT leader_id FROM parties WHERE id = $1`, [
        member.party_id,
      ]);
      await query(`DELETE FROM party_members WHERE user_id = $1`, [req.auth!.id]);

      if (party?.leader_id === req.auth!.id) {
        await query(`DELETE FROM parties WHERE id = $1`, [member.party_id]);
      }

      res.json({ ok: true });
    }, "party-leave")
  );

  return router;
}
