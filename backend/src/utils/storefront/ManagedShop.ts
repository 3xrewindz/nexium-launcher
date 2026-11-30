import { one, query } from "../../db/pool";
import log from "../log";
import type { ShopItem, SavedData } from "./types/ShopTypes";

interface RotationRow {
  id: string;
  title: string;
  revision: number;
  published_at: Date | string | null;
}

interface ItemRow {
  id: string;
  template_id: string;
  name: string;
  item_type: string;
  rarity: string;
  section: "daily" | "weekly";
  price: number;
  sort_order: number;
  metadata: Record<string, any> | null;
}

export interface ManagedShop {
  id: string;
  title: string;
  revision: number;
  publishedAt: string | null;
  expiration: string;
  daily: ShopItem[];
  weekly: ShopItem[];
}

const RARITY_NUMBER: Record<string, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 4,
  mythic: 5,
};

function suffix(templateId: string): string {
  const value = templateId.split(":").slice(1).join(":");
  return value.replace(/[^A-Za-z0-9_]/g, "") || "Item";
}

function toShopItem(row: ItemRow): ShopItem {
  const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata : {};
  const templateId = String(row.template_id);
  const displayAssetPath =
    typeof metadata.displayAssetPath === "string" && metadata.displayAssetPath
      ? metadata.displayAssetPath
      : `/Game/Catalog/DisplayAssets/DA_Featured_${suffix(templateId)}.DA_Featured_${suffix(templateId)}`;

  return {
    section: row.section === "weekly" ? "Featured" : "Daily",
    id:
      typeof metadata.offerId === "string" && metadata.offerId
        ? metadata.offerId
        : String(row.id).replace(/-/g, ""),
    item: templateId,
    name: String(row.name),
    items: [],
    price: Number(row.price),
    rarity: RARITY_NUMBER[String(row.rarity).toLowerCase()] ?? 0,
    displayAssetPath,
    metaInfo: Array.isArray(metadata.metaInfo)
      ? metadata.metaInfo
      : [
          { key: "SectionId", value: row.section === "weekly" ? "Featured" : "Daily" },
          { key: "TileSize", value: "Small" },
        ],
    categories: [],
  } as ShopItem;
}

/**
 * The website admin is the source of truth once a published rotation exists.
 * A missing table (fresh local database) simply falls back to shop.json.
 */
export async function getManagedShop(): Promise<ManagedShop | null> {
  try {
    const rotation = await one<RotationRow>(
      `SELECT id, title, revision, published_at
         FROM shop_rotations
        WHERE status = 'published'
        ORDER BY published_at DESC NULLS LAST
        LIMIT 1`
    );
    if (!rotation) return null;

    const result = await query<ItemRow>(
      `SELECT id, template_id, name, item_type, rarity, section, price, sort_order, metadata
         FROM shop_items
        WHERE rotation_id = $1
        ORDER BY section, sort_order, name`,
      [rotation.id]
    );

    const daily = result.rows.filter((row) => row.section === "daily").map(toShopItem);
    const weekly = result.rows.filter((row) => row.section === "weekly").map(toShopItem);
    const publishedAt = rotation.published_at ? new Date(rotation.published_at) : new Date();
    const expiration = new Date(publishedAt.getTime() + 24 * 60 * 60 * 1000);
    if (expiration.getTime() <= Date.now()) expiration.setTime(Date.now() + 24 * 60 * 60 * 1000);

    return {
      id: rotation.id,
      title: rotation.title,
      revision: rotation.revision,
      publishedAt: rotation.published_at ? new Date(rotation.published_at).toISOString() : null,
      expiration: expiration.toISOString(),
      daily,
      weekly,
    };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "42P01") {
      log.error(`Could not read the managed item shop: ${(error as Error).message}`, "Storefront");
    }
    return null;
  }
}

export async function getManagedShopData(): Promise<SavedData | null> {
  const managed = await getManagedShop();
  if (!managed) return null;
  return {
    weekly: managed.weekly,
    weeklyFields: [],
    daily: managed.daily,
    dailyFields: [],
  };
}
