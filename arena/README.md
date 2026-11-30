# @ogfn/arena

Framework-free TypeScript scoring engine shared by the backend and (through the API) the website.

```ts
import { SEASON_X_RULES, scoreMatch, divisionFor, validateRules } from "@ogfn/arena";
```

## Surface

- `SEASON_X_RULES` — published Season X rules (placement table, bus fare, divisions).
- `scoreMatch({ placement, eliminations }, rules, pointsBefore)` → placement/elimination/bus-fare
  breakdown, `pointsDelta`, `pointsAfter`, `divisionBefore/After`.
- `placementPoints(placement, rules)` — exact keys first, then ranges such as `"11-15"`.
- `divisionFor(points, divisions)`, `nextDivision(...)`, `divisionProgress(...)`.
- `validateRules(rules)` — rejects empty divisions, non-numeric/negative values, unknown placement
  keys and overlapping ranges; used by the admin API before persisting rules.

## Rules

See `documentation/ARENA.md` for the full tables (20/16/13… placement points, 1 per elimination,
division bus fares, thresholds 0 → 3000).

## Test

```bash
npm install
npm test          # builds, then runs the scoring/validation assertions in dist
```

The suite checks placement ranges (1, 11, 15, 16, 25, 26), elimination maths, bus fare by division,
peak-points behaviour, division transitions, progress clamping and rule validation failures.
