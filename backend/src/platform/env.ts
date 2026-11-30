import path from "node:path";
import dotenv from "dotenv";

/**
 * Loads backend/config/.env for local development.
 *
 * Production deployments provide real environment variables (Docker Compose);
 * dotenv never overrides variables that are already set, and is skipped
 * entirely when NODE_ENV=production so a stray local file cannot affect a
 * deployed server.
 */
if (process.env.NODE_ENV !== "production") {
  dotenv.config({ path: path.resolve(process.cwd(), "config", ".env") });
}
