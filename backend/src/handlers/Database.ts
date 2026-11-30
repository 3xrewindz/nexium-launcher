import { getPool } from "../db/pool";
import { runMigrations } from "../db/migrate";
import log from "../utils/log";

const connectToDatabase = async (): Promise<void> => {
  const attempts = 10;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await getPool().query("SELECT 1");
      log.log("Connected to PostgreSQL", "Database", "magentaBright");
      const applied = await runMigrations();
      if (applied.length > 0) {
        log.log(`Applied ${applied.length} migration(s)`, "Database", "magentaBright");
      }
      return;
    } catch (error) {
      const message = (error as Error).message;
      log.error(`PostgreSQL connection error: ${message}`, "Database");
      if (attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, Math.min(10_000, 1000 * attempt)));
    }
  }
};

export default {
  connect: connectToDatabase,
};
