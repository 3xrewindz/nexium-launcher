import fs from "node:fs";
import path from "node:path";
import { DateTime } from "luxon";
import log from "../log";
import Shop from "./generator/Shop";
import { SavedData } from "./types/ShopTypes";
import { SendWebhook } from "../discord/SendShopWebhook";
import { getEnv } from "../getEnv";
import { getManagedShopData } from "./ManagedShop";

/** The shop changes at midday in the UK, matching the community schedule. */
const SHOP_ZONE = "Europe/London";
const SHOP_HOUR = 12;

const SHOP_FILE = path.join(
  __dirname,
  "..",
  "..",
  "common",
  "resources",
  "storefront",
  "shop.json"
);

const sleep = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, milliseconds)));

function nextShopTime(): DateTime {
  const now = DateTime.now().setZone(SHOP_ZONE);
  let target = now.set({
    hour: SHOP_HOUR,
    minute: 0,
    second: 0,
    millisecond: 0,
  });
  if (target <= now) target = target.plus({ days: 1 });
  return target;
}

/** True when the saved shop has not passed its expiration yet. */
function shopIsFresh(): boolean {
  try {
    const data = JSON.parse(fs.readFileSync(SHOP_FILE, "utf8"));
    const expiration = DateTime.fromISO(String(data.expiration), { zone: "utc" });
    return expiration.isValid && expiration > DateTime.utc();
  } catch {
    return false;
  }
}

function emptyShopData(): SavedData {
  return { weekly: [], weeklyFields: [], daily: [], dailyFields: [] };
}

async function generateShop(): Promise<SavedData> {
  const savedData = emptyShopData();
  await Shop.Initialize(savedData);
  return savedData;
}

export default async function Schedule(): Promise<void> {
  const autoRotate = String(getEnv("AutoRotate", "false")) === "true";

  const managedAtStartup = await getManagedShopData();

  // A missing or expired shop would leave the client with nothing to show
  // until the next midday, so refresh it in place on startup. No webhook is
  // sent here: the announcement belongs to the scheduled rotation. An
  // admin-published rotation is already complete and must not be overwritten.
  if (!managedAtStartup && !shopIsFresh()) {
    try {
      await generateShop();
      log.log("Generated a fresh item shop for this session.", "Schedule", "blue");
    } catch (error) {
      log.error(
        `Storefront generation failed: ${(error as Error).message}`,
        "Schedule"
      );
    }
  }

  if (!autoRotate) {
    log.warn("AutoRotate is disabled; the item shop will not rotate daily.", "Schedule");
    return;
  }

  for (;;) {
    const target = nextShopTime();
    log.log(
      `Next item shop update at ${target.toFormat("dd LLL yyyy, h:mm a")} (${SHOP_ZONE}).`,
      "Schedule",
      "blue"
    );

    await sleep(target.diff(DateTime.now()).as("milliseconds"));

    try {
      const managed = await getManagedShopData();
      const savedData = managed ?? (await generateShop());
      await SendWebhook(savedData);
      log.log(
        `Item shop rotated from ${managed ? "the admin-published rotation" : "the generated catalog"} at ${DateTime.now().setZone(SHOP_ZONE).toFormat("h:mm a")} (${SHOP_ZONE}).`,
        "Schedule",
        "green"
      );
    } catch (error) {
      log.error(
        `Scheduled item shop update failed: ${(error as Error).message}`,
        "Schedule"
      );
    }

    // Keep a full minute clear so a restart inside the same minute cannot
    // publish the same rotation twice.
    await sleep(60000);
  }
}
