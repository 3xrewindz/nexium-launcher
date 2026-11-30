import path from "node:path";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import { one } from "../db/pool";
import { createAccount, updatePassword } from "./accountService";
import { rotateSeason } from "./arenaService";
import { BCRYPT_ROUNDS } from "./security";
import { closePool } from "../db/pool";

dotenv.config({ path: path.resolve(process.cwd(), "config", ".env") });

async function createAdmin(args: string[]): Promise<void> {
  const [email, username, password] = args;
  if (!email || !username || !password) {
    throw new Error("usage: create-admin <email> <username> <password>");
  }
  if (password.length < 12) {
    throw new Error("administrator passwords must be at least 12 characters");
  }

  const existing = await one<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower($1)`, [email]);
  if (existing) {
    await one(`UPDATE users SET role = 'admin', password_hash = $2, updated_at = now() WHERE id = $1 RETURNING id`, [
      existing.id,
      await bcrypt.hash(password, BCRYPT_ROUNDS),
    ]);
    console.log(`promoted existing account ${email} to administrator`);
    return;
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await createAccount({ email, username, passwordHash, role: "admin" });
  console.log(`created administrator ${email}`);
}

async function resetPassword(args: string[]): Promise<void> {
  const [email, password] = args;
  if (!email || !password) {
    throw new Error("usage: reset-password <email> <new-password>");
  }
  if (password.length < 12) {
    throw new Error("passwords must be at least 12 characters");
  }

  const user = await one<{ id: string; account_id: string; username: string }>(
    `SELECT id, account_id, username FROM users WHERE lower(email) = lower($1)`,
    [email]
  );
  if (!user) throw new Error(`no account exists for ${email}`);

  await updatePassword(user.id, user.account_id, password);
  await one(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 RETURNING id`, [user.id]);
  console.log(`reset the password for ${user.username} (${email}); all sessions were revoked`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case "create-admin":
      await createAdmin(args);
      break;
    case "reset-password":
      await resetPassword(args);
      break;
    case "rotate-season": {
      const [slug, name] = args;
      if (!slug || !name) throw new Error("usage: rotate-season <slug> <name>");
      const season = await rotateSeason({ slug, name });
      console.log(`active season is now ${season.name} (${season.slug})`);
      break;
    }
    default:
      console.log(
        "commands: create-admin <email> <username> <password> | reset-password <email> <new-password> | rotate-season <slug> <name>"
      );
      process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error((error as Error).message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool().catch(() => undefined);
  });
