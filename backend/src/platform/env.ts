import path from "node:path";
import dotenv from "dotenv";

/**
 * Loads backend/config/.env for both local and Windows VPS deployments.
 * Existing process environment variables always win (dotenv does not
 * override by default), so a managed host can inject its own values. The VPS
 * installer restricts the file to SYSTEM and Administrators.
 */
dotenv.config({ path: path.resolve(process.cwd(), "config", ".env") });
