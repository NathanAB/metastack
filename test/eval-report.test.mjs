// Pass rates, the minimum, and the printed report. No agent runs here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { belowMinimum, formatReport, releaseLine, summarize } from "../evals/bootstrap/report.mjs";

/** @typedef {import("../evals/bootstrap/report.mjs").RunResult} RunResult */

const pass = { pass: true, detail: "ok" };
/** @param {string} detail */
const fail = (detail) => ({ pass: false, detail });
const na = { na: "no rules" };

/** @type {RunResult[]} */
const RESULTS = [
  { sample: "shop", run: 1, costUsd: 1.5, status: "checked", checks: { label: pass, rules: fail("rule X found in 2 files") } },
  { sample: "shop", run: 2, costUsd: 1.25, status: "checked", checks: { label: pass, rules: pass } },
  { sample: "recipe-box", run: 1, costUsd: 0.25, status: "checked", checks: { label: fail("Manifest records Adapted"), rules: na } },
];

/** @type {RunResult[]} */
const ERRORS = [
  { sample: "shop", run: 3, costUsd: 0.5, status: "error", error: "turn 2 ended with no result event (exit null SIGTERM)" },
  { sample: "garden", run: 1, costUsd: 0, status: "error", error: "the run crashed: git failed" },
];

test("pass rates count passes over applicable runs, per sample and overall, leaving n/a out", () => {
  assert.deepEqual(summarize(RESULTS), {
    samples: {
      shop: { label: { passed: 2, applicable: 2 }, rules: { passed: 1, applicable: 2 } },
      "recipe-box": { label: { passed: 0, applicable: 1 }, rules: { passed: 0, applicable: 0 } },
    },
    overall: { label: { passed: 2, applicable: 3 }, rules: { passed: 1, applicable: 2 } },
    runs: 3,
  });
});

test("error runs count in no pass rate", () => {
  assert.deepEqual(summarize([...RESULTS, ...ERRORS]), summarize(RESULTS));
});

test("the minimum applies per check across all runs, and a sample fails a check only when it failed every run of it", () => {
  assert.deepEqual(belowMinimum(summarize(RESULTS), 0.6), [
    { scope: "recipe-box", id: "label", passed: 0, applicable: 1 },
    { scope: "overall", id: "rules", passed: 1, applicable: 2 },
  ]);
  assert.deepEqual(belowMinimum(summarize(RESULTS), 0), [{ scope: "recipe-box", id: "label", passed: 0, applicable: 1 }], "a sample that failed every run of a check misses it at any minimum");
  assert.deepEqual(belowMinimum({ samples: {}, overall: { rules: { passed: 0, applicable: 0 } }, runs: 1 }, 1), []);
});

test("the report prints each rate, the cost, the time, each failure and each miss", () => {
  const out = formatReport({ results: RESULTS, min: 0.8, wallMs: 125_000 });
  assert.match(out, /shop \(2 runs\)/);
  assert.match(out, /label\s+2\/2\s+100\.0%/);
  assert.match(out, /rules\s+1\/2\s+50\.0%/);
  assert.match(out, /rules\s+0\/0\s+n\/a/);
  assert.match(out, /Overall \(3 runs\)[\s\S]*label\s+2\/3\s+66\.6%/);
  assert.match(out, /\$3\.00/);
  assert.match(out, /2m 05s/);
  assert.match(out, /shop #1 rules: rule X found in 2 files/);
  assert.match(out, /recipe-box #1 label: Manifest records Adapted/);
  assert.match(out, /Below the minimum of 80%:/);
  assert.doesNotMatch(out, /^  shop rules/m, "shop passed rules once, so only the overall rate counts");
  assert.match(out, /^  recipe-box label: 0\/1 \(0\.0%\)$/m);
  assert.match(out, /^  overall label: 2\/3 \(66\.6%\)$/m);
  assert.match(out, /^  overall rules: 1\/2 \(50\.0%\)$/m);
  assert.doesNotMatch(out, /^  shop label/m);
});

test("a rate is truncated, never rounded up to the minimum", () => {
  /** @type {RunResult[]} */
  const results = Array.from({ length: 49 }, (_, i) => ({
    sample: "shop",
    run: i + 1,
    costUsd: 0,
    status: "checked",
    checks: { label: i < 39 ? pass : fail("no") },
  }));
  const out = formatReport({ results, min: 0.8, wallMs: 0 });
  assert.match(out, /label\s+39\/49\s+79\.5%/);
  assert.match(out, /^  overall label: 39\/49 \(79\.5%\)$/m);
  assert.doesNotMatch(out, /Every check met the minimum/);
});

test("error runs are listed on their own and left out of the run counts", () => {
  const out = formatReport({ results: [...RESULTS, ...ERRORS], min: 0.8, wallMs: 0 });
  assert.match(out, /shop \(2 runs\)/);
  assert.match(out, /Overall \(3 runs\)/);
  assert.match(out, /Errors \(2 runs, in no pass rate\)\n  shop #3: turn 2 ended with no result event \(exit null SIGTERM\)\n  garden #1: the run crashed: git failed/);
  assert.match(out, /\$3\.50/);
});

test("the report says so when no run completed", () => {
  const out = formatReport({ results: ERRORS, min: 0.8, wallMs: 0 });
  assert.match(out, /No run completed/);
  assert.doesNotMatch(out, /Every check met the minimum/);
});

/** @param {string} sample @param {number} run @returns {RunResult} */
const passing = (sample, run) => ({ sample, run, costUsd: 0, status: "checked", checks: { label: pass, rules: na } });

test("the release line states the minimum, the runs, the model and the samples when every check met it", () => {
  const results = ["shop", "ledger", "garden"].flatMap((s) => [1, 2, 3].map((n) => passing(s, n)));
  assert.equal(
    releaseLine({ results, min: 0.8, model: "sonnet", content: "0123456789ab" }),
    "- Bootstrap evals: every check met the 80% minimum across all runs, and none failed every run of a sample; 9 runs, 3 per sample, on sonnet; samples: garden, ledger, shop; skill content 0123456789ab.",
  );
  assert.match(releaseLine({ results, min: 0.955, model: "opus" }) ?? "", /the 95% minimum/);
});

test("the release line leaves error runs out and gives the range when samples ran unevenly", () => {
  const results = [passing("shop", 1), passing("shop", 2), passing("garden", 1), ...ERRORS];
  assert.match(releaseLine({ results, min: 0.8, model: "sonnet", content: "0123456789ab" }) ?? "", /; 3 runs, 1 to 2 per sample, on sonnet; samples: garden, shop; skill content 0123456789ab\.$/);
});

test("there is no release line when a check missed the minimum or no run completed", () => {
  assert.equal(releaseLine({ results: RESULTS, min: 0.8, model: "sonnet" }), null);
  assert.equal(releaseLine({ results: ERRORS, min: 0.8, model: "sonnet" }), null);
});

test("skill-unchanged must pass on every run: one failure is below the minimum whatever the rate", () => {
  const ok = { pass: true, detail: "" };
  const runs = [1, 2, 3, 4, 5].map((run) => ({ sample: "a", run, costUsd: 0, status: "checked", checks: { label: ok, "skill-unchanged": run === 1 ? { pass: false, detail: "edited" } : ok } }));
  const below = belowMinimum(summarize(/** @type {any} */ (runs)), 0.8);
  assert.deepEqual(below.map((b) => `${b.scope} ${b.id}`), ["a skill-unchanged", "overall skill-unchanged"]);
  assert.equal(releaseLine({ results: /** @type {any} */ (runs), min: 0.8, model: "sonnet" }), null);
});

test("skills-installed must apply on at least the minimum share of runs: blocked everywhere is no release line", () => {
  const ok = { pass: true, detail: "" };
  const blocked = { na: "the skills step was blocked, and the closing report says so" };
  const runs = (/** @type {number} */ applied) =>
    /** @type {any} */ ([1, 2, 3, 4, 5].map((run) => ({ sample: "a", run, costUsd: 0, status: "checked", checks: { label: ok, "skills-installed": run <= applied ? ok : blocked } })));
  assert.deepEqual(belowMinimum(summarize(runs(0)), 0.8), [{ scope: "overall", id: "skills-installed", passed: 0, applicable: 0, runs: 5 }]);
  assert.equal(releaseLine({ results: runs(0), min: 0.8, model: "sonnet" }), null);
  assert.match(formatReport({ results: runs(0), min: 0.8, wallMs: 0 }), /overall skills-installed: applied in 0 of 5 runs/);
  assert.equal(belowMinimum(summarize(runs(3)), 0.8).length, 1, "3 of 5 applicable is under 80%");
  assert.deepEqual(belowMinimum(summarize(runs(4)), 0.8), [], "4 of 5 applicable meets 80%");
});
