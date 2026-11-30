import path from "node:path";
import dotenv from "dotenv";

/**
 * The VPS bot is its own process: it must not start the Express website or
 * game API. This entrypoint loads only the dedicated bot environment file.
 */
const envPath = process.env.NEXIUM_BOT_ENV || path.resolve(__dirname, "..", "..", "config", ".env.bot");
dotenv.config({ path: envPath, override: false });

void import("./bot.js").catch((error) => {
  console.error(`[Nexium bot] failed to start: ${(error as Error).message}`);
  process.exit(1);
});
