#!/usr/bin/env node
/**
 * Credential-safe database check used by the interactive VPS installer.
 * The connection string is supplied through NEXIUM_TEST_DATABASE_URL so it
 * never appears on the command line, in output, or in a log file.
 *
 * TLS is always verify-full: libpq-style URL parameters are removed because
 * pg lets them override the explicit ssl option (for example
 * uselibpqcompat=1&sslmode=require would disable certificate verification).
 */
const path = require("node:path");

const backend = path.resolve(__dirname, "..", "runtime", "backend");
const { Pool } = require(path.join(backend, "node_modules", "pg"));

function cleanError(value) {
  return String(value || "Unknown database error")
    .replace(/postgres(?:ql)?:\/\/[^\s@]+@/gi, "postgresql://***@")
    .replace(/\b(password|pwd)=([^&\s]+)/gi, "$1=***")
    .slice(0, 800);
}

function fail(message) {
  console.error(cleanError(message));
  process.exitCode = 1;
}

const url = String(process.env.NEXIUM_TEST_DATABASE_URL || "").trim();
if (!url) {
  fail("DATABASE_URL was not provided to the database check.");
} else {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail("The connection string is not a valid PostgreSQL URL.");
  }
  if (!parsed) {
    // Invalid URL: fail() already set the exit code.
  } else if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
    fail("The connection string must use postgres:// or postgresql://.");
  } else if (!parsed.hostname || !parsed.username) {
    fail("The connection string must include a host and username.");
  } else {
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
      connectionTimeoutMillis: 12000,
      ssl: { rejectUnauthorized: true },
      application_name: "nexium-installer-check",
    });

    (async () => {
      try {
        const result = await pool.query(
          "SELECT current_database() AS database, current_user AS username"
        );
        const row = result.rows[0];
        console.log(`Database connection OK: ${parsed.hostname}/${row.database}`);

        const schema = await pool.query(`
          SELECT
            to_regclass('public.users') IS NOT NULL AS has_users,
            to_regclass('public.shop_items') IS NOT NULL AS has_shop
        `);
        const state = schema.rows[0];
        if (state.has_users && state.has_shop) {
          console.log("Schema check: users and shop tables are present.");
        } else {
          console.log("Schema check: base tables are not present yet; install will apply migrations.");
        }
        process.exitCode = 0;
      } catch (error) {
        fail(`Database connection failed: ${error.message}`);
      } finally {
        await pool.end().catch(() => undefined);
      }
    })();
  }
}
