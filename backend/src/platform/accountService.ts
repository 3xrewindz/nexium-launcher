import { randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import bcrypt from "bcryptjs";
import { withTransaction } from "../db/pool";
import { BCRYPT_ROUNDS } from "./security";

/**
 * Creates the platform account and the matching game account records in one
 * transaction, so a player never ends up with a website login that the game
 * services cannot authenticate.
 */
export async function createAccount(input: {
  email: string;
  username: string;
  passwordHash: string;
  role?: "player" | "admin" | "moderator";
  displayName?: string;
  discordId?: string | null;
  passwordSet?: boolean;
}): Promise<{ id: string; accountId: string }> {
  const accountId = randomUUID();
  const id = randomUUID();

  const profileFactory = await import("../common/mcp/utils/profile");

  const athena = await profileFactory.CreateAthenaProfileItem({ accountId });
  const commonCore = await profileFactory.CreateCommonCoreProfileItem({ accountId });
  const meta = await profileFactory.CreateMetaDataProfileItem({ accountId });
  const outpost = await profileFactory.CreateOutpost0ProfileItem({ accountId });
  const theater = await profileFactory.CreateTheater0ProfileItem({ accountId });
  const people = await profileFactory.CreateBookItem("collection_book_people0", { accountId });
  const schematics = await profileFactory.CreateBookItem("collection_book_schematics0", { accountId });

  await withTransaction(async (client: PoolClient) => {
    await client.query(
      `INSERT INTO users
         (id, account_id, email, username, password_hash, role, display_name,
          discord_id, discord_linked_at, password_set)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        id,
        accountId,
        input.email,
        input.username,
        input.passwordHash,
        input.role || "player",
        input.displayName || input.username,
        input.discordId || null,
        input.discordId ? new Date() : null,
        input.passwordSet !== false,
      ]
    );

    await client.query(
      `INSERT INTO user_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [id]
    );

    for (const mode of ["solos", "duos", "squad", "ltm"]) {
      await client.query(
        `INSERT INTO player_stats (user_id, mode) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [id, mode]
      );
    }

    // Game protocol account records (document store).
    const gameUser = {
      _id: accountId,
      accountId,
      email: input.email,
      username: input.username,
      password: input.passwordHash,
      discordId: input.discordId || "",
      banned: false,
      hasFL: false,
    };

    const gameAccount = {
      _id: accountId,
      accountId,
      discordId: input.discordId || "",
      banned: false,
      athena,
      common_core: commonCore,
      metadata: meta,
      outpost0: outpost,
      theater0: theater,
      collection_book_people0: people,
      collection_book_schematics0: schematics,
      optOutOfPublicLeaderboards: false,
      accessToken: [],
      refreshToken: [],
      clientToken: [],
      stats: {
        solos: { wins: 0, kills: 0, matchplayed: 0 },
        duos: { wins: 0, kills: 0, matchplayed: 0 },
        squad: { wins: 0, kills: 0, matchplayed: 0 },
        ltm: { wins: 0, kills: 0, matchplayed: 0 },
      },
      profilerevision: 1,
      baseRevision: 0,
      RVN: 1,
    };

    const gameFriends = {
      _id: accountId,
      accountId,
      friends: { accepted: [], incoming: [], outgoing: [], blocked: [] },
    };

    for (const [collection, document] of [
      ["Users", gameUser],
      ["Accounts", gameAccount],
      ["Friends", gameFriends],
    ] as const) {
      await client.query(
        `INSERT INTO game_documents (collection, id, data) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [collection, accountId, JSON.stringify(document)]
      );
    }
  });

  const { ensureBattlePassAccess } = await import("./rewardService");
  await ensureBattlePassAccess(accountId);

  return { id, accountId };
}

/** Keeps the website and game password hashes in lock-step. */
export async function updatePassword(userId: string, accountId: string, plain: string): Promise<string> {
  const hash = await bcrypt.hash(plain, BCRYPT_ROUNDS);
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE users SET password_hash = $2, password_set = true, updated_at = now() WHERE id = $1`,
      [userId, hash]
    );
    await client.query(
      `UPDATE game_documents
         SET data = jsonb_set(data, '{password}', to_jsonb($3::text), true), updated_at = now()
       WHERE collection = 'Users' AND id = $2`,
      [userId, accountId, hash]
    );
  });
  return hash;
}

/** Promotes or creates the bootstrap administrator. */
export async function ensureBootstrapAdmin(): Promise<void> {
  const email = process.env.ADMIN_BOOTSTRAP_EMAIL;
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!email || !password) return;

  const { one } = await import("../db/pool");
  const existing = await one<{ id: string; role: string }>(
    `SELECT id, role FROM users WHERE lower(email) = lower($1)`,
    [email]
  );

  if (existing) {
    if (existing.role !== "admin") {
      await one(`UPDATE users SET role = 'admin', updated_at = now() WHERE id = $1 RETURNING id`, [
        existing.id,
      ]);
    }
    return;
  }

  const username = process.env.ADMIN_BOOTSTRAP_USERNAME || "Admin";
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await createAccount({ email, username, passwordHash, role: "admin" });
  // eslint-disable-next-line no-console
  console.log(`[bootstrap] created administrator ${email}`);
}
