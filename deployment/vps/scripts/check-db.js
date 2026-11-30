#!/usr/bin/env node
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const backend = path.join(root, "runtime", "backend");
const dotenv = require(path.join(backend, "node_modules", "dotenv"));
const { Pool } = require(path.join(backend, "node_modules", "pg"));

dotenv.config({ path: path.join(backend, "config", ".env") });

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is missing from runtime\\backend\\config\\.env");
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(url);
} catch {
  console.error("DATABASE_URL is not a valid PostgreSQL URL");
  process.exit(1);
}
if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
  console.error("DATABASE_URL must use postgres:// or postgresql://");
  process.exit(1);
}

// Force verify-full regardless of libpq-style parameters in the saved URL.
// pg would otherwise let sslmode/uselibpqcompat override the ssl option.
for (const key of [
  "sslmode",
  "ssl",
  "uselibpqcompat",
  "sslcert",
  "sslkey",
  "sslrootcert",
  "sslnegotiation",
]) {
  parsed.searchParams.delete(key);
}

const pool = new Pool({
  connectionString: parsed.toString(),
  max: 1,
  connectionTimeoutMillis: 10000,
  ssl: { rejectUnauthorized: true },
  application_name: "nexium-vps-check",
});

(async () => {
  try {
    const result = await pool.query("SELECT current_database() AS database, count(*)::int AS users FROM users");
    console.log(`Database OK: ${parsed.hostname}${parsed.pathname} · ${result.rows[0].database} · ${result.rows[0].users} users`);
    const shop = await pool.query("SELECT count(*)::int AS count FROM shop_items");
    console.log(`Shop schema OK: ${shop.rows[0].count} items across all rotations`);
  } catch (error) {
    console.error(`Database check failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
})();
