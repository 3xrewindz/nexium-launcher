/** Arena rules are stored per season in PostgreSQL (arena_seasons.rules). */
export interface ArenaDivision {
  /** Stable key persisted on arena_profiles.division */
  key: string;
  /** Display name, e.g. "Contender League II" */
  name: string;
  /** Minimum points required to enter the division */
  minPoints: number;
  /** League family, used for presentation and bus-fare grouping */
  tier: "open" | "contender" | "champion";
}

export interface ArenaRules {
  /** Points awarded per elimination. */
  eliminationPoints: number;
  /**
   * Placement awards. Keys are either an exact placement ("1") or an
   * inclusive band ("11-25"). The most specific match wins.
   */
  placementPoints: Record<string, number>;
  /** Points removed at match start, keyed by the division the player entered with. */
  busFare: Record<string, number>;
  /** Ordered from lowest to highest minPoints. */
  divisions: ArenaDivision[];
}

export interface ArenaMatchInput {
  /** Final placement (1 = victory royale). */
  placement: number;
  /** Eliminations credited to the player. */
  eliminations: number;
  /** Players in the lobby, used for validation and profile stats. */
  players?: number;
}

export interface ArenaScore {
  placementPoints: number;
  eliminationPoints: number;
  busFare: number;
  pointsDelta: number;
  pointsBefore: number;
  pointsAfter: number;
  divisionBefore: string;
  divisionAfter: string;
}

export interface ArenaProfileSnapshot {
  points: number;
  division: string;
}
