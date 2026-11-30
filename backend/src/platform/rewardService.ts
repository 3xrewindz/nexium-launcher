import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { one, query, withTransaction } from "../db/pool";
import { ClientError } from "./validate";

export const BATTLE_PASS_SEASON = 12;
export const BATTLE_PASS_XP_PER_TIER = 2500;
const MATCH_XP = 500;
const ELIMINATION_XP = 50;
const WIN_XP = 500;
const MAX_LEVEL = 100;

export const ELIMINATION_VBUCKS = 10;
export const VICTORY_VBUCKS = 50;
export const WIN_STREAK_VBUCKS = 300;

interface AccountsRow {
  data: any;
}

function balanceFrom(commonCore: any): number {
  const items = commonCore?.items;
  if (!items || typeof items !== "object") return 0;
  const key = Object.keys(items).find((candidate) => candidate.toLowerCase() === "currency:mtxpurchased");
  const item = key ? items[key] : null;
  const value = Number(item?.quantity);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function setBalance(commonCore: any, balance: number): void {
  commonCore.items = commonCore.items && typeof commonCore.items === "object" ? commonCore.items : {};
  const key =
    Object.keys(commonCore.items).find((candidate) => candidate.toLowerCase() === "currency:mtxpurchased") ||
    "Currency:MtxPurchased";
  commonCore.items[key] = {
    ...(commonCore.items[key] || {}),
    templateId: commonCore.items[key]?.templateId || "Currency:MtxPurchased",
    attributes: { ...(commonCore.items[key]?.attributes || {}), platform: commonCore.items[key]?.attributes?.platform || "EpicPC" },
    quantity: balance,
  };
  commonCore.rvn = Number(commonCore.rvn || 0) + 1;
  commonCore.commandRevision = Number(commonCore.commandRevision || 0) + 1;
  commonCore.Updated = new Date().toISOString();
}

function levelForXp(totalXp: number): number {
  return Math.min(MAX_LEVEL, 1 + Math.floor(Math.max(0, totalXp) / BATTLE_PASS_XP_PER_TIER));
}

function applyBattlePassProfile(account: any, totalXp: number): number {
  const athena = account.athena;
  if (!athena) return levelForXp(totalXp);
  athena.stats = athena.stats || {};
  athena.stats.attributes = athena.stats.attributes || {};
  const level = levelForXp(totalXp);
  athena.stats.attributes.book_purchased = true;
  athena.stats.attributes.book_level = level;
  athena.stats.attributes.book_xp = level >= MAX_LEVEL ? 0 : totalXp % BATTLE_PASS_XP_PER_TIER;
  athena.stats.attributes.season_num = BATTLE_PASS_SEASON;
  athena.rvn = Number(athena.rvn || 0) + 1;
  athena.commandRevision = Number(athena.commandRevision || 0) + 1;
  athena.Updated = new Date().toISOString();
  return level;
}

async function saveAccount(client: PoolClient, accountId: string, account: any): Promise<void> {
  account.profilerevision = Number(account.profilerevision || 1) + 1;
  account.RVN = Number(account.RVN || 1) + 1;
  await client.query(
    `UPDATE game_documents SET data = $2::jsonb, updated_at = now()
      WHERE collection = 'Accounts' AND id = $1`,
    [accountId, JSON.stringify(account)]
  );
}

/** Free Battle Pass access for every account. Never touches claims or items. */
export async function ensureBattlePassAccess(accountId: string): Promise<void> {
  await query(
    `UPDATE game_documents
        SET data = jsonb_set(
              data,
              '{athena,stats,attributes}',
              COALESCE(data #> '{athena,stats,attributes}', '{}'::jsonb)
                || jsonb_build_object(
                     'book_purchased', true,
                     'season_num', $2::int,
                     'book_level', GREATEST(COALESCE((data #>> '{athena,stats,attributes,book_level}')::int, 1), 1)
                   ),
              true
            ),
            updated_at = now()
      WHERE collection = 'Accounts' AND id = $1
        AND COALESCE((data #>> '{athena,stats,attributes,book_purchased}')::boolean, false) = false`,
    [accountId, BATTLE_PASS_SEASON]
  );
}

export interface MatchRewardInput {
  userId: string;
  matchKey: string;
  playlist: string;
  placement: number;
  eliminations: number;
  metadata?: Record<string, unknown>;
}

export interface MatchRewardResult {
  duplicate: boolean;
  match: any;
  balance: number;
  streak: number;
  battlePassLevel: number;
  battlePassXp: number;
  rewards: Array<{ kind: string; amount: number; description: string }>;
}

/**
 * Processes one verified server match exactly once. The unique
 * (user_id, match_key) row is the idempotency gate; a duplicate report
 * returns the stored result and never credits the wallet again.
 */
export async function processMatchRewards(input: MatchRewardInput): Promise<MatchRewardResult> {
  return withTransaction(async (client) => {
    const user = await client.query<{ id: string; account_id: string }>(
      `SELECT id, account_id FROM users
        WHERE id = $1 AND deleted_at IS NULL AND banned = false
        FOR UPDATE`,
      [input.userId]
    );
    if (!user.rows[0]) throw new ClientError("Account not found", 404);
    const accountId = user.rows[0].account_id;

    const inserted = await client.query(
      `INSERT INTO reward_matches
         (user_id, match_key, playlist, placement, eliminations, source, metadata)
       VALUES ($1,$2,$3,$4,$5,'service',$6::jsonb)
       ON CONFLICT (user_id, match_key) DO NOTHING
       RETURNING *`,
      [
        input.userId,
        input.matchKey,
        input.playlist,
        input.placement,
        input.eliminations,
        JSON.stringify(input.metadata || {}),
      ]
    );

    if (!inserted.rows[0]) {
      const existing = await client.query(
        `SELECT * FROM reward_matches WHERE user_id = $1 AND match_key = $2`,
        [input.userId, input.matchKey]
      );
      const row: any = existing.rows[0];
      const currentAccount = await client.query<AccountsRow>(
        `SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1`,
        [accountId]
      );
      const currentProgress = await client.query<{ total_xp: number; level: number }>(
        `SELECT total_xp, level FROM battle_pass_progress WHERE user_id = $1`,
        [input.userId]
      );
      return {
        duplicate: true,
        match: row,
        // Retries return the current wallet, not the historical snapshot.
        balance: balanceFrom(currentAccount.rows[0]?.data?.common_core),
        streak: Number(row?.streak_after ?? 0),
        battlePassLevel: Number(currentProgress.rows[0]?.level ?? row?.battle_pass_level ?? 1),
        battlePassXp: Number(currentProgress.rows[0]?.total_xp ?? row?.battle_pass_xp ?? 0),
        rewards: [],
      };
    }

    const match: any = inserted.rows[0];

    await client.query(
      `INSERT INTO reward_streaks (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [input.userId]
    );
    const streakRow = await client.query<{ current_streak: number }>(
      `SELECT current_streak FROM reward_streaks WHERE user_id = $1 FOR UPDATE`,
      [input.userId]
    );
    const streakBefore = Number(streakRow.rows[0]?.current_streak ?? 0);

    const accountRow = await client.query<AccountsRow>(
      `SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1 FOR UPDATE`,
      [accountId]
    );
    if (!accountRow.rows[0]) throw new ClientError("Game account not found", 404);
    const account = accountRow.rows[0].data;

    const victory = input.placement === 1;
    const eliminationVbucks = input.eliminations * ELIMINATION_VBUCKS;
    const streakVbucks = victory && streakBefore >= 1 ? WIN_STREAK_VBUCKS : 0;
    const victoryVbucks = victory && streakBefore < 1 ? VICTORY_VBUCKS : 0;
    const earned = eliminationVbucks + victoryVbucks + streakVbucks;
    const streakAfter = victory ? streakBefore + 1 : 0;

    const before = balanceFrom(account.common_core);
    const after = before + earned;
    setBalance(account.common_core, after);

    const battlePassXp =
      MATCH_XP + input.eliminations * ELIMINATION_XP + (victory ? WIN_XP : 0);

    const progressRow = await client.query<{ total_xp: number }>(
      `SELECT total_xp FROM battle_pass_progress WHERE user_id = $1 FOR UPDATE`,
      [input.userId]
    );
    const totalXp = Number(progressRow.rows[0]?.total_xp ?? 0) + battlePassXp;
    const battlePassLevel = levelForXp(totalXp);
    await client.query(
      `INSERT INTO battle_pass_progress (user_id, season, total_xp, level, updated_at)
       VALUES ($1,$2,$3,$4, now())
       ON CONFLICT (user_id) DO UPDATE SET
         total_xp = EXCLUDED.total_xp, level = EXCLUDED.level, season = EXCLUDED.season, updated_at = now()`,
      [input.userId, BATTLE_PASS_SEASON, totalXp, battlePassLevel]
    );
    applyBattlePassProfile(account, totalXp);
    await saveAccount(client, accountId, account);

    const rewards: Array<{ kind: string; amount: number; description: string }> = [];
    if (eliminationVbucks > 0) {
      rewards.push({
        kind: "elimination",
        amount: eliminationVbucks,
        description: `${input.eliminations} elimination${input.eliminations === 1 ? "" : "s"} × ${ELIMINATION_VBUCKS} V-Bucks`,
      });
    }
    if (victoryVbucks > 0) {
      rewards.push({ kind: "victory", amount: victoryVbucks, description: "Victory Royale" });
    }
    if (streakVbucks > 0) {
      rewards.push({
        kind: "win_streak",
        amount: streakVbucks,
        description: `Two-win streak (win ${streakAfter})`,
      });
    }

    for (const reward of rewards) {
      await client.query(
        `INSERT INTO reward_transactions (user_id, match_id, kind, amount, balance_after, description)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [input.userId, match.id, reward.kind, reward.amount, after, reward.description]
      );
    }

    await client.query(
      `UPDATE reward_matches SET
         victory = $2, streak_before = $3, streak_after = $4,
         elimination_vbucks = $5, victory_vbucks = $6, streak_vbucks = $7,
         vbucks_earned = $8, balance_after = $9, battle_pass_xp = $10, battle_pass_level = $11
       WHERE id = $1`,
      [
        match.id,
        victory,
        streakBefore,
        streakAfter,
        eliminationVbucks,
        victoryVbucks,
        streakVbucks,
        earned,
        after,
        battlePassXp,
        battlePassLevel,
      ]
    );

    await client.query(
      `UPDATE reward_streaks SET
         current_streak = $2,
         last_win_at = CASE WHEN $3 THEN now() ELSE last_win_at END,
         updated_at = now()
       WHERE user_id = $1`,
      [input.userId, streakAfter, victory]
    );

    return {
      duplicate: false,
      match: {
        ...match,
        victory,
        streak_before: streakBefore,
        streak_after: streakAfter,
        elimination_vbucks: eliminationVbucks,
        victory_vbucks: victoryVbucks,
        streak_vbucks: streakVbucks,
        vbucks_earned: earned,
        balance_after: after,
        battle_pass_xp: battlePassXp,
        battle_pass_level: battlePassLevel,
      },
      balance: after,
      streak: streakAfter,
      battlePassLevel,
      battlePassXp,
      rewards,
    };
  });
}

export async function rewardProfile(userId: string, accountId: string) {
  const [account, streak, matches, transactions] = await Promise.all([
    one<AccountsRow>(
      `SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1`,
      [accountId]
    ),
    one<{ current_streak: number }>(`SELECT current_streak FROM reward_streaks WHERE user_id = $1`, [userId]),
    query(
      `SELECT match_key, playlist, placement, eliminations, victory, streak_after,
              vbucks_earned, balance_after, battle_pass_xp, battle_pass_level, created_at
         FROM reward_matches WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
      [userId]
    ),
    query(
      `SELECT kind, amount, balance_after, description, created_at
         FROM reward_transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
      [userId]
    ),
  ]);

  return {
    balance: balanceFrom(account?.data?.common_core),
    winStreak: Number(streak?.current_streak ?? 0),
    matches: matches.rows,
    transactions: transactions.rows,
    rules: {
      elimination: ELIMINATION_VBUCKS,
      victory: VICTORY_VBUCKS,
      winStreak: WIN_STREAK_VBUCKS,
      note: "A two-win streak pays 300 V-Bucks for the second win instead of 50 + 300.",
    },
  };
}

interface RewardDefinition {
  key: string;
  track: "free" | "paid";
  tier: number;
  templateId: string;
  canonicalId: string;
  name: string;
  quantity: number;
}

type CatalogMap = Map<string, string>;

let canonicalCache: CatalogMap | null = null;

/** Canonical cosmetic casings from the game catalogue, loaded once. */
function canonicalCosmetics(): CatalogMap {
  if (canonicalCache) return canonicalCache;
  canonicalCache = new Map();
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const all = require("../common/resources/mcp/AllCosmetics.json") as Record<string, any>;
    for (const key of Object.keys(all)) {
      const templateId = String(all[key]?.templateId || key);
      canonicalCache.set(templateId.toLowerCase(), templateId);
    }
  } catch {
    // The catalogue is optional at runtime; the reward IDs are still usable.
  }
  return canonicalCache;
}

function humanize(templateId: string, quantity: number): string {
  if (/^Currency:/i.test(templateId)) return `${quantity.toLocaleString("en-GB")} V-Bucks`;
  const raw = templateId.split(":").slice(1).join(":") || templateId;
  const words = raw
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[_\s]+/)
    .filter((part) => part && !/^(cid|bid|eid|lsid|pickaxe|glider|wrap|musicpack|spid|emoji|id|s\d+|\d+)$/i.test(part));
  const name = words
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ")
    .trim();
  return name || raw;
}

let rewardCache: RewardDefinition[] | null = null;

export function battlePassRewards(): RewardDefinition[] {
  if (rewardCache) return rewardCache;
  const tracks: Array<{ track: "free" | "paid"; file: string }> = [
    { track: "free", file: "Free/Season12FreeRewards.json" },
    { track: "paid", file: "Paid/Season12PaidRewards.json" },
  ];
  const canonical = canonicalCosmetics();
  const rewards: RewardDefinition[] = [];
  for (const { track, file } of tracks) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const rows = require(`../common/resources/storefront/battlepasses/BattlePassRewards/${file}`) as Array<{
      Item: string;
      Quantity: number;
      Tier: number;
    }>;
    rows.forEach((row, index) => {
      const templateId = String(row.Item || "").trim();
      if (!templateId) return;
      const tier = Number(row.Tier);
      if (!Number.isFinite(tier) || tier < 1 || tier > MAX_LEVEL) return;
      const quantity = Math.max(1, Number(row.Quantity) || 1);
      rewards.push({
        key: `${track}:${tier}:${index}:${templateId}`,
        track,
        tier,
        templateId,
        canonicalId: canonical.get(templateId.toLowerCase()) || templateId,
        name: humanize(templateId, quantity),
        quantity,
      });
    });
  }
  rewards.sort((a, b) => a.tier - b.tier || a.track.localeCompare(b.track));
  rewardCache = rewards;
  return rewards;
}

export async function battlePassState(userId: string, accountId: string) {
  await ensureBattlePassAccess(accountId);
  const [progress, claims, account] = await Promise.all([
    one<{ total_xp: number; level: number }>(
      `SELECT total_xp, level FROM battle_pass_progress WHERE user_id = $1`,
      [userId]
    ),
    query<{ reward_key: string }>(
      `SELECT reward_key FROM battle_pass_claims WHERE user_id = $1 AND season = $2`,
      [userId, BATTLE_PASS_SEASON]
    ),
    one<AccountsRow>(`SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1`, [accountId]),
  ]);

  const bookLevel = Number(account?.data?.athena?.stats?.attributes?.book_level || 1);
  const level = Math.max(Number(progress?.level || 1), Number.isFinite(bookLevel) ? bookLevel : 1);
  const totalXp = Number(progress?.total_xp || 0);
  const claimed = new Set(claims.rows.map((row) => row.reward_key));
  const rewards = battlePassRewards().map((reward) => ({
    key: reward.key,
    id: reward.key,
    track: reward.track,
    tier: reward.tier,
    templateId: reward.canonicalId,
    name: reward.name,
    quantity: reward.quantity,
    claimed: claimed.has(reward.key),
    claimable: !claimed.has(reward.key) && reward.tier <= level,
  }));

  return {
    season: BATTLE_PASS_SEASON,
    seasonName: "Chapter 2 Season 2",
    free: true,
    bookPurchased: true,
    level,
    totalXp,
    xpPerTier: BATTLE_PASS_XP_PER_TIER,
    xpIntoLevel: level >= MAX_LEVEL ? 0 : totalXp % BATTLE_PASS_XP_PER_TIER,
    claimedCount: claimed.size,
    claimableCount: rewards.filter((reward) => reward.claimable).length,
    rewards,
  };
}

export async function claimBattlePassReward(userId: string, accountId: string, rewardKey: string) {
  const reward = battlePassRewards().find((candidate) => candidate.key === rewardKey);
  if (!reward) throw new ClientError("Unknown Battle Pass reward", 404);

  return withTransaction(async (client) => {
    const progress = await client.query<{ level: number; total_xp: number }>(
      `SELECT level, total_xp FROM battle_pass_progress WHERE user_id = $1 FOR UPDATE`,
      [userId]
    );
    const accountRow = await client.query<AccountsRow>(
      `SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1 FOR UPDATE`,
      [accountId]
    );
    if (!accountRow.rows[0]) throw new ClientError("Game account not found", 404);
    const account = accountRow.rows[0].data;
    const bookLevel = Number(account?.athena?.stats?.attributes?.book_level || 1);
    const level = Math.max(Number(progress.rows[0]?.level || 1), Number.isFinite(bookLevel) ? bookLevel : 1);
    if (reward.tier > level) {
      throw new ClientError(`Tier ${reward.tier} is locked. Reach Battle Pass level ${reward.tier} first.`, 403);
    }

    const inserted = await client.query(
      `INSERT INTO battle_pass_claims
         (user_id, season, reward_key, tier, track, item_template, item_name, quantity)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (user_id, season, reward_key) DO NOTHING
       RETURNING *`,
      [
        userId,
        BATTLE_PASS_SEASON,
        reward.key,
        reward.tier,
        reward.track,
        reward.canonicalId,
        reward.name,
        reward.quantity,
      ]
    );

    if (!inserted.rows[0]) {
      return {
        duplicate: true,
        reward: { id: reward.key, tier: reward.tier, name: reward.name, templateId: reward.canonicalId },
        balance: balanceFrom(account.common_core),
      };
    }

    let granted = false;
    let balance = balanceFrom(account.common_core);
    if (/^Currency:/i.test(reward.canonicalId)) {
      balance += reward.quantity;
      setBalance(account.common_core, balance);
      granted = true;
    } else {
      const target =
        /^(BannerToken|Token|ChallengeBundleSchedule):/i.test(reward.canonicalId)
          ? account.common_core
          : account.athena;
      if (!target) throw new ClientError("This account has no matching profile", 409);
      target.items = target.items && typeof target.items === "object" ? target.items : {};
      const owned = Object.values<any>(target.items).some(
        (item) => String(item?.templateId || "").toLowerCase() === reward.canonicalId.toLowerCase()
      );
      if (!owned) {
        target.items[randomUUID()] = {
          templateId: reward.canonicalId,
          attributes: { item_seen: false },
          quantity: reward.quantity,
        };
        granted = true;
      }
      target.rvn = Number(target.rvn || 0) + 1;
      target.commandRevision = Number(target.commandRevision || 0) + 1;
      target.Updated = new Date().toISOString();
    }

    applyBattlePassProfile(
      account,
      Math.max(Number(progress.rows[0]?.total_xp || 0), (level - 1) * BATTLE_PASS_XP_PER_TIER)
    );
    await saveAccount(client, accountId, account);

    return {
      duplicate: false,
      granted,
      balance,
      reward: {
        id: reward.key,
        tier: reward.tier,
        track: reward.track,
        name: reward.name,
        templateId: reward.canonicalId,
        quantity: reward.quantity,
      },
    };
  });
}
