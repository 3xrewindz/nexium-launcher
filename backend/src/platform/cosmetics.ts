import { randomUUID } from "node:crypto";
import { withTransaction } from "../db/pool";
import { ClientError } from "./validate";

export interface CosmeticCatalogItem {
  templateId: string;
  id: string;
  name: string;
  type: string;
  typeLabel: string;
  rarity: string | null;
  series: string | null;
  icon: string | null;
  chapter: number | null;
  season: number | null;
}

interface Cache {
  at: number;
  items: CosmeticCatalogItem[];
}

let cache: Cache | null = null;
const CACHE_MS = 60 * 60 * 1000;

/**
 * The public Fortnite API already powers the launcher's cosmetics browser. The
 * website reuses it so administrators can grant items that actually exist in
 * the client instead of maintaining a second, drifting catalogue.
 */
export async function cosmeticsCatalog(force = false): Promise<CosmeticCatalogItem[]> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.items;

  let response: Response;
  try {
    response = await fetch("https://fortnite-api.com/v2/cosmetics/br?language=en", {
      headers: { Accept: "application/json", "User-Agent": "Nexium/1.0" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    if (cache) return cache.items;
    throw new ClientError(`Cosmetics catalogue could not be reached: ${(error as Error).message}`, 502);
  }

  if (!response.ok) {
    if (cache) return cache.items;
    throw new ClientError(`Cosmetics catalogue returned HTTP ${response.status}`, 502);
  }

  const payload: any = await response.json().catch(() => null);
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  if (!rows.length) {
    if (cache) return cache.items;
    throw new ClientError("Cosmetics catalogue was empty", 502);
  }

  const items: CosmeticCatalogItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const backendValue = String(row?.type?.backendValue || "").trim();
    const id = String(row?.id || "").trim();
    if (!backendValue || !id) continue;
    // 12.50 only ships Athena cosmetics up to Chapter 2 Season 2.
    if (!backendValue.startsWith("Athena")) continue;
    const introductionChapter = Number(row?.introduction?.chapter);
    const introductionSeason = Number(row?.introduction?.season);
    if (Number.isFinite(introductionChapter) && introductionChapter > 2) continue;
    if (introductionChapter === 2 && Number.isFinite(introductionSeason) && introductionSeason > 2) continue;
    const templateId = `${backendValue}:${id}`;
    if (seen.has(templateId)) continue;
    seen.add(templateId);
    items.push({
      templateId,
      id,
      name: String(row?.name || id),
      type: backendValue,
      typeLabel: String(row?.type?.displayValue || backendValue),
      rarity: row?.rarity?.value ? String(row.rarity.value) : null,
      series: row?.series?.value ? String(row.series.value) : null,
      icon: row?.images?.icon ? String(row.images.icon) : null,
      chapter: Number.isFinite(Number(row?.introduction?.chapter)) ? Number(row.introduction.chapter) : null,
      season: Number.isFinite(Number(row?.introduction?.season)) ? Number(row.introduction.season) : null,
    });
  }

  items.sort((a, b) => a.name.localeCompare(b.name));
  cache = { at: Date.now(), items };
  return items;
}

const TEMPLATE_RE = /^[A-Za-z][A-Za-z0-9_]*:[A-Za-z0-9_.-]{1,96}$/;

/**
 * Adds owned cosmetics to the account's Athena profile. The game reads this
 * document on the next profile query, so a relog (or lobby reload) is enough
 * for granted items to appear in the locker.
 */
export async function grantCosmetics(
  accountId: string,
  templateIds: string[]
): Promise<{ granted: number; skipped: number; totalOwned: number }> {
  const unique = [...new Set(templateIds.map((id) => String(id).trim()).filter(Boolean))];
  if (!unique.length) throw new ClientError("Choose at least one cosmetic", 400);
  // The 12.50-compatible catalogue is ~4.4k Athena entries; leave headroom.
  if (unique.length > 30000) throw new ClientError("Too many cosmetics in one request", 400);
  for (const templateId of unique) {
    if (!TEMPLATE_RE.test(templateId)) throw new ClientError(`Invalid cosmetic template: ${templateId}`, 400);
  }

  return withTransaction(async (client) => {
    const result = await client.query(
      `SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1 FOR UPDATE`,
      [accountId]
    );
    const account = result.rows[0]?.data;
    if (!account?.athena) throw new ClientError("This account has no Athena profile", 404);

    const items: Record<string, any> = account.athena.items || {};
    const owned = new Set<string>();
    for (const item of Object.values(items) as any[]) {
      if (item?.templateId) owned.add(String(item.templateId));
    }

    let granted = 0;
    let skipped = 0;
    for (const templateId of unique) {
      if (owned.has(templateId)) {
        skipped += 1;
        continue;
      }
      items[randomUUID()] = {
        templateId,
        attributes: { item_seen: true },
        quantity: 1,
      };
      owned.add(templateId);
      granted += 1;
    }

    account.athena.items = items;
    account.athena.rvn = Number(account.athena.rvn || 0) + 1;
    account.athena.Updated = new Date().toISOString();
    account.profilerevision = Number(account.profilerevision || 1) + 1;
    account.RVN = Number(account.RVN || 1) + 1;

    await client.query(
      `UPDATE game_documents SET data = $2::jsonb, updated_at = now()
        WHERE collection = 'Accounts' AND id = $1`,
      [accountId, JSON.stringify(account)]
    );

    return { granted, skipped, totalOwned: owned.size };
  });
}