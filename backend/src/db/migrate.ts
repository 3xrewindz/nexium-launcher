import fs from "node:fs";
import path from "node:path";
import log from "../utils/log";
import { getPool } from "./pool";

const CANDIDATES = [
  process.env.MIGRATIONS_DIR,
  path.resolve(process.cwd(), "database", "migrations"),
  path.resolve(process.cwd(), "..", "database", "migrations"),
  path.resolve(__dirname, "..", "..", "..", "database", "migrations"),
  path.resolve(__dirname, "..", "..", "..", "..", "database", "migrations"),
];

function findMigrationsDirectory(): string {
  for (const candidate of CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    "Could not locate database/migrations. Set MIGRATIONS_DIR to the directory that holds the SQL files."
  );
}

/**
 * Applies every *.sql migration once, in filename order, each in its own
 * transaction. Safe to run on every boot and from the CLI.
 */
export async function runMigrations(): Promise<string[]> {
  const directory = findMigrationsDirectory();
  const pool = getPool();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const applied = new Set(
    (await pool.query<{ filename: string }>("SELECT filename FROM schema_migrations")).rows.map(
      (row) => row.filename
    )
  );

  const files = fs
    .readdirSync(directory)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;

    const sql = fs.readFileSync(path.join(directory, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
      await client.query("COMMIT");
      newlyApplied.push(file);
      log.log(`Applied migration ${file}`, "Database", "magentaBright");
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
    } finally {
      client.release();
    }
  }

  if (newlyApplied.length === 0) {
    log.log("Database schema is up to date", "Database", "magentaBright");
  }

  return newlyApplied;
}

if (require.main === module) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  require("dotenv").config({ path: path.resolve(process.cwd(), "config", ".env") });
  runMigrations()
    .then(async () => {
      await getPool().end();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error(error.message);
      await getPool().end().catch(() => undefined);
      process.exit(1);
    });
}
