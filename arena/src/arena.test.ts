import assert from "node:assert/strict";
import test from "node:test";
import {
  divisionFor,
  divisionProgress,
  nextDivision,
  placementPoints,
  scoreMatch,
  SEASON_X_RULES,
  validateRules,
} from "./index";

const rules = SEASON_X_RULES;

test("placement points use exact placements and narrowest bands", () => {
  assert.equal(placementPoints(1, rules), 20);
  assert.equal(placementPoints(11, rules), 4);
  assert.equal(placementPoints(15, rules), 4);
  assert.equal(placementPoints(16, rules), 2);
  assert.equal(placementPoints(25, rules), 2);
  assert.equal(placementPoints(26, rules), 0);
});

test("victory royale with eliminations scores correctly", () => {
  const score = scoreMatch({ points: 0, division: "open_1" }, { placement: 1, eliminations: 5 }, rules);
  assert.equal(score.placementPoints, 20);
  assert.equal(score.eliminationPoints, 5);
  assert.equal(score.busFare, 0);
  assert.equal(score.pointsAfter, 25);
  assert.equal(score.divisionAfter, "open_1");
});

test("bus fare depends on the entering division", () => {
  const score = scoreMatch(
    { points: 320, division: "open_3" },
    { placement: 18, eliminations: 0 },
    rules
  );
  assert.equal(score.busFare, 2);
  assert.equal(score.placementPoints, 2);
  assert.equal(score.pointsDelta, 0);
  assert.equal(score.pointsAfter, 320);
});

test("points never drop below zero", () => {
  const score = scoreMatch(
    { points: 1, division: "contender_1" },
    { placement: 90, eliminations: 0 },
    rules
  );
  assert.equal(score.pointsAfter, 0);
});

test("promotion is reflected immediately", () => {
  const score = scoreMatch(
    { points: 145, division: "open_1" },
    { placement: 2, eliminations: 3 },
    rules
  );
  assert.equal(score.divisionBefore, "open_1");
  assert.equal(score.pointsAfter, 164);
  assert.equal(score.divisionAfter, "open_2");
});

test("division lookup and progress", () => {
  assert.equal(divisionFor(0, rules.divisions).key, "open_1");
  assert.equal(divisionFor(3000, rules.divisions).key, "champion_3");
  assert.equal(nextDivision(divisionFor(0, rules.divisions), rules.divisions)?.key, "open_2");
  assert.equal(nextDivision(divisionFor(99999, rules.divisions), rules.divisions), null);
  assert.equal(divisionProgress(0, rules), 0);
  assert.ok(divisionProgress(75, rules) > 0.4 && divisionProgress(75, rules) < 0.6);
  assert.equal(divisionProgress(99999, rules), 1);
});

test("invalid rules are rejected", () => {
  assert.throws(() => validateRules({ ...rules, divisions: [] }), /At least one division/);
  assert.throws(
    () =>
      validateRules({
        ...rules,
        divisions: [
          { key: "a", name: "A", minPoints: 10, tier: "open" },
        ],
      }),
    /must start at 0/
  );
  assert.throws(
    () => validateRules({ ...rules, placementPoints: { overtime: 5 } }),
    /must be a placement or a range/
  );
});

test("invalid match input is rejected", () => {
  assert.throws(() => scoreMatch({ points: 0, division: "open_1" }, { placement: 0, eliminations: 0 }, rules));
  assert.throws(() => scoreMatch({ points: 0, division: "open_1" }, { placement: 1, eliminations: -1 }, rules));
});
