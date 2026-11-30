import {
  ArenaDivision,
  ArenaMatchInput,
  ArenaProfileSnapshot,
  ArenaRules,
  ArenaScore,
} from "./types";

/**
 * Resolves placement points for a final placement.
 * Exact keys ("1") take priority, then the narrowest matching band ("11-25").
 */
export function placementPoints(placement: number, rules: ArenaRules): number {
  assertPlacement(placement);

  const exact = rules.placementPoints[String(placement)];
  if (typeof exact === "number") return exact;

  let points = 0;
  let narrowest = Number.POSITIVE_INFINITY;

  for (const [key, value] of Object.entries(rules.placementPoints)) {
    if (typeof value !== "number") continue;
    const match = /^(\d+)\s*-\s*(\d+)$/.exec(key.trim());
    if (!match) continue;

    const low = Number(match[1]);
    const high = Number(match[2]);
    if (high < low) continue;

    if (placement >= low && placement <= high && high - low < narrowest) {
      points = value;
      narrowest = high - low;
    }
  }

  return points;
}

/** Returns the highest division whose minPoints threshold has been reached. */
export function divisionFor(points: number, divisions: ArenaDivision[]): ArenaDivision {
  if (!Array.isArray(divisions) || divisions.length === 0) {
    throw new Error("Arena rules contain no divisions");
  }

  const ordered = [...divisions].sort((a, b) => a.minPoints - b.minPoints);
  let current = ordered[0];

  for (const division of ordered) {
    if (points >= division.minPoints) current = division;
    else break;
  }

  return current;
}

/** Next division in the ladder, or null when the player is at the top. */
export function nextDivision(
  division: ArenaDivision,
  divisions: ArenaDivision[]
): ArenaDivision | null {
  const ordered = [...divisions].sort((a, b) => a.minPoints - b.minPoints);
  const index = ordered.findIndex((item) => item.key === division.key);
  return index >= 0 && index < ordered.length - 1 ? ordered[index + 1] : null;
}

/** 0..1 progress toward the next division (1 when maxed). */
export function divisionProgress(points: number, rules: ArenaRules): number {
  const current = divisionFor(points, rules.divisions);
  const next = nextDivision(current, rules.divisions);
  if (!next) return 1;

  const span = next.minPoints - current.minPoints;
  if (span <= 0) return 0;

  return Math.min(1, Math.max(0, (points - current.minPoints) / span));
}

/**
 * Scores one Arena match.
 *
 * Bus fare is charged based on the division the player entered with, matching
 * how Arena deducts the entry cost before the match. Points never drop below 0.
 */
export function scoreMatch(
  profile: ArenaProfileSnapshot,
  match: ArenaMatchInput,
  rules: ArenaRules
): ArenaScore {
  validateRules(rules);

  const pointsBefore = Math.max(0, Math.floor(profile.points));
  assertPlacement(match.placement);

  if (!Number.isInteger(match.eliminations) || match.eliminations < 0) {
    throw new Error("Eliminations must be a non-negative integer");
  }
  if (match.eliminations > 99) {
    throw new Error("Eliminations value is implausible (max 99)");
  }
  if (
    match.players !== undefined &&
    (!Number.isInteger(match.players) || match.players < match.placement)
  ) {
    throw new Error("Player count must be an integer and at least the placement");
  }

  const divisionBefore = divisionFor(pointsBefore, rules.divisions);
  const busFare = Math.max(0, Number(rules.busFare[divisionBefore.key] ?? 0));
  const elimPoints = match.eliminations * Math.max(0, rules.eliminationPoints);
  const placePoints = Math.max(0, placementPoints(match.placement, rules));

  const pointsDelta = elimPoints + placePoints - busFare;
  const pointsAfter = Math.max(0, pointsBefore + pointsDelta);
  const divisionAfter = divisionFor(pointsAfter, rules.divisions);

  return {
    placementPoints: placePoints,
    eliminationPoints: elimPoints,
    busFare,
    pointsDelta,
    pointsBefore,
    pointsAfter,
    divisionBefore: divisionBefore.key,
    divisionAfter: divisionAfter.key,
  };
}

/** Throws when a season rule set is structurally invalid. */
export function validateRules(rules: ArenaRules): void {
  if (!rules || typeof rules !== "object") throw new Error("Arena rules are missing");
  if (!Number.isFinite(rules.eliminationPoints) || rules.eliminationPoints < 0) {
    throw new Error("eliminationPoints must be a number >= 0");
  }

  if (!Array.isArray(rules.divisions) || rules.divisions.length === 0) {
    throw new Error("At least one division is required");
  }

  const seen = new Set<string>();
  let previous = -Infinity;

  for (const division of rules.divisions) {
    if (!division.key || !division.name) {
      throw new Error("Every division needs a key and a name");
    }
    if (seen.has(division.key)) {
      throw new Error(`Duplicate division key: ${division.key}`);
    }
    seen.add(division.key);

    if (!Number.isInteger(division.minPoints) || division.minPoints < 0) {
      throw new Error(`Division ${division.key} has an invalid minPoints`);
    }
    if (division.minPoints <= previous) {
      throw new Error("Divisions must have strictly ascending minPoints");
    }
    previous = division.minPoints;
  }

  const lowest = [...rules.divisions].sort((a, b) => a.minPoints - b.minPoints)[0];
  if (lowest.minPoints !== 0) {
    throw new Error("The lowest division must start at 0 points");
  }

  for (const [key, value] of Object.entries(rules.placementPoints ?? {})) {
    if (typeof value !== "number" || value < 0) {
      throw new Error(`Invalid placement points for "${key}"`);
    }
    if (!/^\d+$/.test(key) && !/^\d+\s*-\s*\d+$/.test(key)) {
      throw new Error(`Placement key "${key}" must be a placement or a range`);
    }
  }

  for (const [key, value] of Object.entries(rules.busFare ?? {})) {
    if (typeof value !== "number" || value < 0) {
      throw new Error(`Invalid bus fare for "${key}"`);
    }
  }
}

function assertPlacement(placement: number): void {
  if (!Number.isInteger(placement) || placement < 1) {
    throw new Error("Placement must be a positive integer");
  }
}
