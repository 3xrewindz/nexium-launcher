import { ArenaRules } from "./types";

/**
 * OGFN Season X Arena ladder.
 *
 * These are the server's published rules. They are seeded into
 * arena_seasons.rules and can be changed per season by an administrator
 * without a code change. Placement/bus-fare values are documented in
 * documentation/ARENA.md.
 */
export const SEASON_X_RULES: ArenaRules = {
  eliminationPoints: 1,
  placementPoints: {
    "1": 20,
    "2": 16,
    "3": 13,
    "4": 11,
    "5": 10,
    "6": 9,
    "7": 8,
    "8": 7,
    "9": 6,
    "10": 5,
    "11-15": 4,
    "16-25": 2,
  },
  busFare: {
    open_1: 0,
    open_2: 1,
    open_3: 2,
    contender_1: 3,
    contender_2: 3,
    contender_3: 3,
    champion_1: 4,
    champion_2: 4,
    champion_3: 4,
  },
  divisions: [
    { key: "open_1", name: "Open League I", minPoints: 0, tier: "open" },
    { key: "open_2", name: "Open League II", minPoints: 150, tier: "open" },
    { key: "open_3", name: "Open League III", minPoints: 300, tier: "open" },
    { key: "contender_1", name: "Contender League I", minPoints: 500, tier: "contender" },
    { key: "contender_2", name: "Contender League II", minPoints: 750, tier: "contender" },
    { key: "contender_3", name: "Contender League III", minPoints: 1000, tier: "contender" },
    { key: "champion_1", name: "Champion League I", minPoints: 1500, tier: "champion" },
    { key: "champion_2", name: "Champion League II", minPoints: 2200, tier: "champion" },
    { key: "champion_3", name: "Champion League III", minPoints: 3000, tier: "champion" },
  ],
};
