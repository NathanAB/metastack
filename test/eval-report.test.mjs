// Pass rates, the minimum, and the printed report. No agent runs here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { belowMinimum, formatReport, summarize } from "../evals/bootstrap/report.mjs";

/** @typedef {import("../evals/bootstrap/report.mjs").RunResult} RunResult */

const pass = { pass: true, detail: "ok" };
/** @param {string} detail */
const fail = (detail) => ({ pass: false, detail });
const na = { na: "no rules" };

/** @type {RunResult[]} */
const RESULTS = [
  { sample: "shop", run: 1, costUsd: 1.5, checks: { label: pass, rules: fail("rule X found in 2 files") } },
  { sample: "shop", run: 2, costUsd: 1.25, checks: { label: pass, rules: pass } },
  { sample: "recipe-box", run: 1, costUsd: 0.25, checks: { label: fail("Manifest records Adapted"), rules: na } },
];

test("pass rates count passes over applicable runs, per sample and overall, leaving n/a out", () => {
  assert.deepEqual(summarize(RESULTS), {
    samples: {
      shop: { label: { passed: 2, applicable: 2 }, rules: { passed: 1, applicable: 2 } },
      "recipe-box": { label: { passed: 0, applicable: 1 }, rules: { passed: 0, applicable: 0 } },
    },
    overall: { label: { passed: 2, applicable: 3 }, rules: { passed: 1, applicable: 2 } },
  });
});

test("a check below the minimum is named; one that never applied is not", () => {
  const { overall } = summarize(RESULTS);
  assert.deepEqual(belowMinimum(overall, 0.6), [{ id: "rules", rate: 0.5 }]);
  assert.deepEqual(belowMinimum(overall, 0.5), []);
  assert.deepEqual(belowMinimum({ rules: { passed: 0, applicable: 0 } }, 1), []);
});

test("the report prints each rate, the cost, the time, each failure and each miss", () => {
  const out = formatReport({ results: RESULTS, min: 0.8, wallMs: 125_000 });
  assert.match(out, /shop/);
  assert.match(out, /label\s+2\/2\s+100%/);
  assert.match(out, /rules\s+1\/2\s+50%/);
  assert.match(out, /rules\s+0\/0\s+n\/a/);
  assert.match(out, /Overall[\s\S]*label\s+2\/3\s+67%/);
  assert.match(out, /\$3\.00/);
  assert.match(out, /2m 05s/);
  assert.match(out, /shop #1 rules: rule X found in 2 files/);
  assert.match(out, /recipe-box #1 label: Manifest records Adapted/);
  assert.match(out, /Below the minimum of 80%: label \(67%\), rules \(50%\)/);
});
