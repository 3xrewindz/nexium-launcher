import crypto from "node:crypto";
import { one, query, withTransaction } from "../db/pool";
import log from "../utils/log";

/**
 * Central matchmaking.
 *
 * There is deliberately no in-memory queue and no statically seeded server
 * list. A ticket can only be matched to a row in `game_servers` that a trusted
 * dedicated-server agent registered and refreshed within the last 45 seconds.
 */

export const REGIONS = ["NAE", "NAW", "NAC", "EU"] as const;
export type Region = (typeof REGIONS)[number];

export const REGION_LABELS: Record<Region, string> = {
  NAE: "NA East",
  NAW: "NA West",
  NAC: "NA Central",
  EU: "Europe",
};

export interface TicketRow {
  id: string;
  ticket_id: string;
  user_id: string;
  account_id: string;
  build_id: string;
  playlist: string;
  region: Region;
  party_size: number;
  status: "queued" | "matched" | "cancelled" | "expired";
  server_id: string | null;
  session_id: string | null;
  created_at: Date;
  matched_at: Date | null;
  expires_at: Date;
}

export interface ServerRow {
  id: string;
  server_key: string;
  name: string;
  address: string;
  port: number;
  region: Region;
  playlist: string;
  build_id: string;
  capacity: number;
  players: number;
  state: string;
  last_heartbeat_at: Date;
}

const LOCAL_ADDRESS =
  /^(localhost|127\.|0\.0\.0\.0|::1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i;

export function normalizeRegion(value: unknown): Region | null {
  const raw = String(value || "").trim().toUpperCase();
  const aliases: Record<string, Region> = {
    NAE: "NAE",
    "NA-EAST": "NAE",
    NAEAST: "NAE",
    NAW: "NAW",
    "NA-WEST": "NAW",
    NAWEST: "NAW",
    NAC: "NAC",
    "NA-CENTRAL": "NAC",
    NACENTRAL: "NAC",
    EU: "EU",
    EUROPE: "EU",
  };
  return aliases[raw] || null;
}

export function normalizePlaylist(value: unknown): string {
  const raw = String(value || "").trim();
  const lower = raw.toLowerCase();
  const numeric: Record<string, string> = {
    "2": "playlist_defaultsolo",
    "10": "playlist_defaultduo",
    "9": "playlist_defaultsquad",
  };
  if (numeric[lower]) return numeric[lower];
  if (lower === "solo" || lower === "solos") return "playlist_defaultsolo";
  if (lower === "duo" || lower === "duos") return "playlist_defaultduo";
  if (lower === "squad" || lower === "squads") return "playlist_defaultsquad";
  if (lower.startsWith("playlist_")) return lower;
  return lower || "playlist_defaultsolo";
}

export function isLocalAddress(address: string): boolean {
  return LOCAL_ADDRESS.test(address.trim());
}

/** True only when an operator explicitly opted into loopback test servers. */
export function localServersAllowed(): boolean {
  return String(process.env.ALLOW_LOCAL_GAME_SERVERS || "false").toLowerCase() === "true";
}

function assertRegion(value: unknown): Region {
  const region = normalizeRegion(value);
  if (!region) throw new Error(`Unsupported region: ${String(value || "missing")}`);
  return region;
}

function sessionId(): string {
  return crypto.randomUUID().replace(/-/g, "").toUpperCase();
}

export async function getPlayerRegion(userId: string): Promise<Region | null> {
  const row = await one<{ region: string | null }>(
    `SELECT launcher->>'region' AS region FROM user_settings WHERE user_id = $1`,
    [userId]
  );
  return normalizeRegion(row?.region);
}

export async function setPlayerRegion(userId: string, region: Region): Promise<void> {
  await query(
    `INSERT INTO user_settings (user_id, launcher)
     VALUES ($1, jsonb_build_object('region', $2::text))
     ON CONFLICT (user_id) DO UPDATE SET
       launcher = jsonb_set(COALESCE(user_settings.launcher, '{}'::jsonb), '{region}', to_jsonb($2::text), true),
       updated_at = now()`,
    [userId, region]
  );
}

/** Number of usable servers for an exact queue bucket. */
export async function availableServerCount(
  region: Region,
  playlist: string,
  buildId: string
): Promise<number> {
  const row = await one<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM game_servers
      WHERE region = $1 AND playlist = $2 AND build_id = $3
        AND state = 'online'
        AND players < capacity
        AND last_heartbeat_at > now() - interval '45 seconds'
        AND NOT EXISTS (
          SELECT 1 FROM matchmaking_sessions ms
           WHERE ms.server_id = game_servers.id
             AND ms.status IN ('assigned','connected')
        )`,
    [region, playlist, buildId]
  );
  return Number(row?.count || 0);
}

export interface QueueSnapshot {
  queued: number;
  estimatedWaitSec: number;
}

export async function queueSnapshot(
  region: Region,
  playlist: string,
  buildId: string
): Promise<QueueSnapshot> {
  const row = await one<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM matchmaking_tickets
      WHERE status = 'queued' AND region = $1 AND playlist = $2 AND build_id = $3
        AND expires_at > now()`,
    [region, playlist, buildId]
  );
  const count = Number(row?.count || 0);
  // This is a coarse queue-position estimate, not a fabricated ping. A pair
  // needs at least two players; each additional queued player adds a slot.
  return { queued: count, estimatedWaitSec: count > 1 ? 5 : 15 };
}

export interface CreateTicketInput {
  userId: string;
  accountId: string;
  buildId: string;
  playlist: string;
  region: Region;
  partySize?: number;
}

export async function createTicket(input: CreateTicketInput): Promise<TicketRow> {
  const partySize = Math.max(1, Math.min(4, Number(input.partySize || 1)));
  const available = await availableServerCount(input.region, input.playlist, input.buildId);
  if (available === 0) {
    throw Object.assign(
      new Error(
        `No ${REGION_LABELS[input.region]} game servers are available for this playlist right now.`
      ),
      { status: 503, code: "no_game_servers" }
    );
  }

  // One active queue ticket per account and bucket. Reconnecting replaces the
  // old ticket instead of putting the same player in the queue twice.
  await query(
    `UPDATE matchmaking_tickets SET status = 'cancelled'
      WHERE account_id = $1 AND status = 'queued'
        AND region = $2 AND playlist = $3 AND build_id = $4`,
    [input.accountId, input.region, input.playlist, input.buildId]
  );

  const ticketId = crypto.randomBytes(20).toString("hex");
  const row = await one<TicketRow>(
    `INSERT INTO matchmaking_tickets
       (ticket_id, user_id, account_id, build_id, playlist, region, party_size, status, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'queued', now() + interval '10 minutes')
     RETURNING *`,
    [
      ticketId,
      input.userId,
      input.accountId,
      input.buildId,
      input.playlist,
      input.region,
      partySize,
    ]
  );
  if (!row) throw new Error("Could not create matchmaking ticket");
  return row;
}

export async function getTicketForAccount(
  ticketId: string,
  accountId: string
): Promise<TicketRow | null> {
  return one<TicketRow>(
    `SELECT * FROM matchmaking_tickets WHERE ticket_id = $1 AND account_id = $2`,
    [ticketId, accountId]
  );
}

export async function latestOpenTicket(accountId: string): Promise<TicketRow | null> {
  return one<TicketRow>(
    `SELECT * FROM matchmaking_tickets
      WHERE account_id = $1 AND status IN ('queued','matched') AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1`,
    [accountId]
  );
}

export async function cancelTicket(ticketId: string, accountId: string): Promise<void> {
  await query(
    `UPDATE matchmaking_tickets SET status = 'cancelled'
      WHERE ticket_id = $1 AND account_id = $2 AND status = 'queued'`,
    [ticketId, accountId]
  );
}

export interface MatchedAssignment {
  ticket: TicketRow;
  server: ServerRow;
  sessionId: string;
}

export async function getAssignment(ticket: TicketRow): Promise<MatchedAssignment | null> {
  if (ticket.status !== "matched" || !ticket.server_id || !ticket.session_id) return null;
  const server = await one<ServerRow>(`SELECT * FROM game_servers WHERE id = $1`, [
    ticket.server_id,
  ]);
  if (!server) return null;
  return { ticket, server, sessionId: ticket.session_id };
}

/**
 * Atomically pairs queued tickets and reserves a registered server.
 *
 * `FOR UPDATE SKIP LOCKED` means two backend processes (or two allocation
 * loops) can run this safely without assigning the same ticket or the same
 * free slots twice.
 */
export async function allocateMatches(limitGroups = 25): Promise<number> {
  const groups = await query<{
    region: Region;
    playlist: string;
    build_id: string;
    queued: string;
  }>(
    `SELECT region, playlist, build_id, count(*)::text AS queued
       FROM matchmaking_tickets
      WHERE status = 'queued' AND expires_at > now()
      GROUP BY region, playlist, build_id
     HAVING count(*) >= 2
      ORDER BY min(created_at) ASC
      LIMIT $1`,
    [Math.max(1, limitGroups)]
  );

  let assigned = 0;
  for (const group of groups.rows) {
    const created = await withTransaction(async (client) => {
      const serverResult = await client.query<ServerRow>(
        `SELECT * FROM game_servers
          WHERE region = $1 AND playlist = $2 AND build_id = $3
            AND state = 'online'
            AND players < capacity
            AND last_heartbeat_at > now() - interval '45 seconds'
            AND NOT EXISTS (
              SELECT 1 FROM matchmaking_sessions ms
               WHERE ms.server_id = game_servers.id
                 AND ms.status IN ('assigned','connected')
            )
          ORDER BY players ASC, last_heartbeat_at DESC
          FOR UPDATE SKIP LOCKED
          LIMIT 1`,
        [group.region, group.playlist, group.build_id]
      );
      const server = serverResult.rows[0];
      if (!server) return 0;

      const free = Math.max(0, Number(server.capacity) - Number(server.players));
      const take = Math.min(free, 100);
      if (take < 2) return 0;

      const ticketResult = await client.query<TicketRow>(
        `SELECT * FROM matchmaking_tickets
          WHERE status = 'queued' AND expires_at > now()
            AND region = $1 AND playlist = $2 AND build_id = $3
          ORDER BY created_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT $4`,
        [group.region, group.playlist, group.build_id, take]
      );
      const tickets = ticketResult.rows;
      if (tickets.length < 2) return 0;

      const sid = sessionId();
      for (const ticket of tickets) {
        await client.query(
          `UPDATE matchmaking_tickets
              SET status = 'matched', server_id = $2, session_id = $3, matched_at = now()
            WHERE id = $1 AND status = 'queued'`,
          [ticket.id, server.id, sid]
        );
        await client.query(
          `INSERT INTO matchmaking_sessions
             (session_id, ticket_id, user_id, account_id, server_id, region, playlist, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'assigned')`,
          [
            sid,
            ticket.id,
            ticket.user_id,
            ticket.account_id,
            server.id,
            group.region,
            group.playlist,
          ]
        );
      }

      const players = Number(server.players) + tickets.length;
      await client.query(
        `UPDATE game_servers
            SET players = $2,
                state = CASE WHEN $2 >= capacity THEN 'full' ELSE 'online' END,
                updated_at = now()
          WHERE id = $1`,
        [server.id, players]
      );

      log.info(
        `Allocated ${tickets.length} player(s) to ${server.name} (${group.region}/${group.playlist}) session ${sid}`,
        "Matchmaking"
      );
      return tickets.length;
    });
    assigned += created;
  }
  return assigned;
}

export interface SessionAssignment {
  sessionId: string;
  server: ServerRow;
  playlist: string;
  region: Region;
  accountId: string;
  status: string;
}

export async function getSessionForAccount(
  sid: string,
  accountId: string
): Promise<SessionAssignment | null> {
  const row = await one<
    SessionAssignment & { address: string; port: number; capacity: number; players: number; state: string; name: string; server_key: string; last_heartbeat_at: Date; build_id: string }
  >(
    `SELECT s.session_id AS "sessionId", s.playlist, s.region, s.account_id AS "accountId", s.status,
            g.id, g.server_key, g.name, g.address, g.port, g.region AS server_region,
            g.playlist AS server_playlist, g.build_id, g.capacity, g.players, g.state,
            g.last_heartbeat_at
       FROM matchmaking_sessions s
       JOIN game_servers g ON g.id = s.server_id
      WHERE s.session_id = $1 AND s.account_id = $2
        AND s.status IN ('assigned','connected')
      ORDER BY s.assigned_at DESC LIMIT 1`,
    [sid, accountId]
  );
  if (!row) return null;
  if (new Date(row.last_heartbeat_at).getTime() < Date.now() - 45_000) return null;
  if (row.state === "offline" || row.state === "draining") return null;
  return {
    sessionId: row.sessionId,
    accountId: row.accountId,
    playlist: row.playlist,
    region: row.region,
    status: row.status,
    server: {
      id: (row as any).id,
      server_key: row.server_key,
      name: row.name,
      address: row.address,
      port: row.port,
      region: row.region,
      playlist: row.playlist,
      build_id: row.build_id,
      capacity: row.capacity,
      players: row.players,
      state: row.state,
      last_heartbeat_at: row.last_heartbeat_at,
    },
  };
}

export async function markSessionConnected(sid: string, accountId: string): Promise<void> {
  await query(
    `UPDATE matchmaking_sessions
        SET status = 'connected', connected_at = COALESCE(connected_at, now())
      WHERE session_id = $1 AND account_id = $2 AND status IN ('assigned','connected')`,
    [sid, accountId]
  );
}

export async function markSessionEnded(
  sid: string,
  accountId?: string
): Promise<void> {
  await query(
    `UPDATE matchmaking_sessions
        SET status = 'ended', ended_at = now()
      WHERE session_id = $1
        AND status IN ('assigned','connected')
        AND ($2::text IS NULL OR account_id = $2)`,
    [sid, accountId ?? null]
  );
  // A single-match server becomes available again only once every player's
  // session row for it has ended. This prevents a second match being sent to a
  // host that is still running the previous match.
  await query(
    `UPDATE game_servers g
        SET players = COALESCE((
              SELECT SUM(t.party_size)::int
                FROM matchmaking_sessions s
                JOIN matchmaking_tickets t ON t.id = s.ticket_id
               WHERE s.server_id = g.id AND s.status IN ('assigned','connected')
            ), 0),
            state = CASE
              WHEN NOT EXISTS (
                SELECT 1 FROM matchmaking_sessions s
                 WHERE s.server_id = g.id AND s.status IN ('assigned','connected')
              ) THEN 'online'
              ELSE g.state
            END,
            updated_at = now()
      WHERE g.id = (SELECT server_id FROM matchmaking_sessions WHERE session_id = $1 LIMIT 1)`,
    [sid]
  );
}

/** Result ingestion may be retried after the match has already ended. */
export async function getSessionForResult(
  sid: string,
  accountId: string
): Promise<SessionAssignment | null> {
  const row = await one<{ server_id: string; region: Region; playlist: string; account_id: string; status: string }>(
    `SELECT server_id, region, playlist, account_id, status
       FROM matchmaking_sessions
      WHERE session_id = $1 AND account_id = $2
      ORDER BY assigned_at DESC LIMIT 1`,
    [sid, accountId]
  );
  if (!row) return null;
  const server = await one<ServerRow>(`SELECT * FROM game_servers WHERE id = $1`, [row.server_id]);
  if (!server) return null;
  return {
    sessionId: sid,
    server,
    playlist: row.playlist,
    region: row.region,
    accountId: row.account_id,
    status: row.status,
  };
}

export interface ServerRegistration {
  serverKey: string;
  name: string;
  address: string;
  port: number;
  region: Region;
  playlist: string;
  buildId: string;
  capacity: number;
  players?: number;
  state?: "starting" | "online" | "full" | "draining" | "offline";
}

export async function registerServer(input: ServerRegistration): Promise<ServerRow> {
  if (!localServersAllowed() && isLocalAddress(input.address)) {
    throw Object.assign(
      new Error(
        "Refusing to register a loopback/private game server in production. Set GAME_SERVER_ADDRESS to a publicly reachable address."
      ),
      { status: 400, code: "loopback_server_rejected" }
    );
  }
  const row = await one<ServerRow>(
    `INSERT INTO game_servers
       (server_key, name, address, port, region, playlist, build_id, capacity, players, state, last_heartbeat_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), now())
     ON CONFLICT (server_key) DO UPDATE SET
       name = EXCLUDED.name,
       address = EXCLUDED.address,
       port = EXCLUDED.port,
       region = EXCLUDED.region,
       playlist = EXCLUDED.playlist,
       build_id = EXCLUDED.build_id,
       capacity = EXCLUDED.capacity,
       players = EXCLUDED.players,
       state = EXCLUDED.state,
       last_heartbeat_at = now(),
       updated_at = now()
     RETURNING *`,
    [
      input.serverKey,
      input.name,
      input.address,
      input.port,
      input.region,
      normalizePlaylist(input.playlist),
      input.buildId,
      Math.max(1, Math.min(1000, input.capacity)),
      Math.max(0, input.players || 0),
      input.state || "online",
    ]
  );
  if (!row) throw new Error("Could not register game server");
  return row;
}

export async function heartbeatServer(
  serverKey: string,
  patch: { players?: number; capacity?: number; state?: string }
): Promise<ServerRow | null> {
  const state = ["starting", "online", "full", "draining", "offline"].includes(
    String(patch.state || "")
  )
    ? String(patch.state)
    : null;
  return one<ServerRow>(
    `UPDATE game_servers
        SET players = GREATEST(0, COALESCE($2, players)),
            capacity = COALESCE($3, capacity),
            state = COALESCE($4, state),
            last_heartbeat_at = now(),
            updated_at = now()
      WHERE server_key = $1
      RETURNING *`,
    [
      serverKey,
      typeof patch.players === "number" ? Math.max(0, patch.players) : null,
      typeof patch.capacity === "number" ? Math.max(1, patch.capacity) : null,
      state,
    ]
  );
}

export async function unregisterServer(serverKey: string): Promise<void> {
  await query(
    `UPDATE game_servers SET state = 'offline', updated_at = now() WHERE server_key = $1`,
    [serverKey]
  );
}

export interface RegionAvailability {
  id: Region;
  label: string;
  available: boolean;
  servers: number;
  slots: number;
  ping: { host: string; port: number } | null;
}

export async function regionAvailability(
  playlist?: string,
  buildId?: string
): Promise<RegionAvailability[]> {
  const result = await query<{
    region: Region;
    servers: string;
    slots: string;
    host: string;
    port: number;
  }>(
    `SELECT region,
            count(*)::text AS servers,
            COALESCE(sum(GREATEST(0, capacity - players)), 0)::text AS slots,
            (array_agg(address ORDER BY players ASC, last_heartbeat_at DESC))[1] AS host,
            (array_agg(port ORDER BY players ASC, last_heartbeat_at DESC))[1] AS port
       FROM game_servers
      WHERE state = 'online'
        AND players < capacity
        AND last_heartbeat_at > now() - interval '45 seconds'
        AND NOT EXISTS (
          SELECT 1 FROM matchmaking_sessions ms
           WHERE ms.server_id = game_servers.id
             AND ms.status IN ('assigned','connected')
        )
        AND ($1::text IS NULL OR playlist = $1)
        AND ($2::text IS NULL OR build_id = $2)
      GROUP BY region`,
    [playlist ? normalizePlaylist(playlist) : null, buildId || null]
  );

  const byRegion = new Map(result.rows.map((row) => [row.region, row]));
  return REGIONS.map((region) => {
    const row = byRegion.get(region);
    return {
      id: region,
      label: REGION_LABELS[region],
      available: Boolean(row && Number(row.servers) > 0),
      servers: Number(row?.servers || 0),
      slots: Number(row?.slots || 0),
      ping: row ? { host: row.host, port: Number(row.port) } : null,
    };
  });
}

export async function recordMatchResult(input: {
  sessionId: string;
  accountId: string;
  placement?: number;
  eliminations?: number;
  outcome?: "completed" | "eliminated" | "abandoned";
  payload?: Record<string, unknown>;
}): Promise<void> {
  await query(
    `INSERT INTO matchmaking_results
       (session_id, account_id, placement, eliminations, outcome, payload)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb)
     ON CONFLICT (session_id, account_id) DO UPDATE SET
       placement = COALESCE(EXCLUDED.placement, matchmaking_results.placement),
       eliminations = COALESCE(EXCLUDED.eliminations, matchmaking_results.eliminations),
       outcome = EXCLUDED.outcome,
       payload = EXCLUDED.payload`,
    [
      input.sessionId,
      input.accountId,
      input.placement ?? null,
      input.eliminations ?? null,
      input.outcome || "completed",
      JSON.stringify(input.payload || {}),
    ]
  );
}

/**
 * Removes stale queue entries and expired/lost sessions. A server that stops
 * heartbeating is marked offline immediately, so new players cannot be sent to
 * a process that has gone away.
 */
export async function cleanupMatchmaking(): Promise<void> {
  await query(
    `UPDATE matchmaking_tickets SET status = 'expired'
      WHERE status = 'queued' AND expires_at <= now()`
  );
  await query(
    `UPDATE matchmaking_sessions SET status = 'abandoned', ended_at = now()
      WHERE status = 'assigned' AND assigned_at < now() - interval '15 minutes'`
  );
  await query(
    `UPDATE game_servers SET state = 'offline', updated_at = now()
      WHERE state <> 'offline' AND last_heartbeat_at < now() - interval '90 seconds'`
  );
}
