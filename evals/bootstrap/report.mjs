// Pass rates per check, the minimum they must meet, and the printed report.

/**
 * @typedef {import("./checks.mjs").CheckResult} CheckResult
 * @typedef {{ sample: string, run: number, costUsd: number }} RunBase
 * @typedef {RunBase & { status: "checked", checks: Record<string, CheckResult> }} CheckedRun
 * @typedef {RunBase & { status: "error", error: string }} ErrorRun   a crash or an infrastructure failure: no verdict on the skill
 * @typedef {CheckedRun | ErrorRun} RunResult
 * @typedef {{ passed: number, applicable: number }} Tally
 * @typedef {Record<string, Tally>} Rates   by check id
 * @typedef {{ samples: Record<string, Rates>, overall: Rates, runs: number }} Summary   runs: completed runs
 * @typedef {{ scope: string, id: string, runs?: number } & Tally} Miss
 *   scope: a sample's name, or "overall"; runs: set when the check applied on too few runs
 */

/** The minimum pass rate a release needs, per check across all runs. */
export const MIN = 0.8;

/** Checks that must pass on every run, whatever the minimum: a failure means the run can't be trusted. */
const EVERY_RUN = new Set(["skill-unchanged"]);

/**
 * Checks that must apply on at least the minimum share of runs, so that a step
 * blocked on every run can't pass the gate with no run checked.
 */
const MUST_APPLY = new Set(["skills-installed"]);

/** @param {RunResult[]} results @returns {CheckedRun[]} */
const checked = (results) => results.filter((r) => r.status === "checked");

/** @param {CheckedRun[]} results @returns {Rates} */
function tally(results) {
  /** @type {Rates} */
  const out = {};
  for (const r of results) {
    for (const [id, result] of Object.entries(r.checks)) {
      const t = (out[id] ??= { passed: 0, applicable: 0 });
      if ("na" in result) continue;
      t.applicable += 1;
      if (result.pass) t.passed += 1;
    }
  }
  return out;
}

/**
 * Passed over applicable runs (n/a left out), per sample and overall. Error
 * runs are in no rate.
 * @param {RunResult[]} results @returns {Summary}
 */
export function summarize(results) {
  const done = checked(results);
  const names = [...new Set(done.map((r) => r.sample))];
  return {
    samples: Object.fromEntries(names.map((n) => [n, tally(done.filter((r) => r.sample === n))])),
    overall: tally(done),
    runs: done.length,
  };
}

/**
 * Each check whose rate across all runs is under `min`, and each sample that
 * failed a check on every run of it. With `perSample: "rate"` (the routing
 * eval's tasks), a sample misses a check when its own rate is under `min`. A
 * check that never applied has no rate, but a MUST_APPLY check misses when it
 * applied on fewer than `min` of the runs.
 * @param {Summary} summary @param {number} min @param {{ perSample?: "every-run" | "rate" }} [opts] @returns {Miss[]}
 */
export function belowMinimum({ samples, overall, runs }, min, { perSample = "every-run" } = {}) {
  /** @type {(scope: string, rates: Rates, misses: (id: string, t: Tally) => boolean) => { scope: string, id: string, passed: number, applicable: number }[]} */
  const below = (scope, rates, misses) =>
    Object.entries(rates)
      .filter(([id, t]) => t.applicable > 0 && misses(id, t))
      .map(([id, t]) => ({ scope, id, ...t }));
  return [
    // A sample misses a check only when it failed every run of it.
    ...Object.entries(samples).flatMap(([scope, rates]) =>
      below(scope, rates, (id, t) => (EVERY_RUN.has(id) ? t.passed < t.applicable : perSample === "rate" ? t.passed / t.applicable < min : t.passed === 0)),
    ),
    ...below("overall", overall, (id, t) => t.passed / t.applicable < (EVERY_RUN.has(id) ? 1 : min)),
    ...Object.entries(overall)
      .filter(([id, t]) => MUST_APPLY.has(id) && t.applicable < min * runs)
      .map(([id, t]) => ({ scope: "overall", id, ...t, runs })),
  ];
}

/** The rate cut to one decimal, never rounded up: 39/49 is 79.5%, not 79.6% or 80%. */
const rate = (/** @type {Tally} */ t) => `${(Math.floor((t.passed * 1000) / t.applicable) / 10).toFixed(1)}%`;

/** @param {number} min 0 to 1, as given */
const minimum = (min) => `${Number((min * 100).toPrecision(12))}%`;

/** @param {number} ms */
function duration(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** @param {string} title @param {Rates} rates */
function table(title, rates) {
  const width = Math.max(...Object.keys(rates).map((id) => id.length));
  const rows = Object.entries(rates).map(([id, t]) => {
    const shown = t.applicable ? rate(t) : "n/a";
    return `  ${id.padEnd(width)}  ${`${t.passed}/${t.applicable}`.padStart(5)}  ${shown.padStart(6)}`;
  });
  return [title, ...rows].join("\n");
}

/**
 * The report the runner prints.
 * @param {{ results: RunResult[], min: number, wallMs: number, perSample?: "every-run" | "rate" }} args
 * @returns {string}
 */
export function formatReport({ results, min, wallMs, perSample }) {
  const summary = summarize(results);
  const done = checked(results);
  const runs = (/** @type {number} */ n) => `${n} run${n === 1 ? "" : "s"}`;
  const parts = Object.entries(summary.samples).map(([name, rates]) =>
    table(`${name} (${runs(done.filter((r) => r.sample === name).length)})`, rates),
  );
  if (done.length) parts.push(table(`Overall (${runs(done.length)})`, summary.overall));

  const cost = results.reduce((sum, r) => sum + r.costUsd, 0);
  parts.push(`Cost: $${cost.toFixed(2)}   Wall time: ${duration(wallMs)}`);

  const failures = done.flatMap((r) =>
    Object.entries(r.checks).flatMap(([id, c]) => ("pass" in c && !c.pass ? [`  ${r.sample} #${r.run} ${id}: ${c.detail}`] : [])),
  );
  if (failures.length) parts.push(["Failures", ...failures].join("\n"));

  const errors = results.flatMap((r) => (r.status === "error" ? [`  ${r.sample} #${r.run}: ${r.error}`] : []));
  if (errors.length) parts.push([`Errors (${runs(errors.length)}, in no pass rate)`, ...errors].join("\n"));

  if (!done.length) {
    parts.push("No run completed: every run ended in an error, so there is no pass rate.");
  } else {
    const below = belowMinimum(summary, min, { perSample });
    parts.push(
      below.length
        ? [`Below the minimum of ${minimum(min)}:`, ...below.map((b) =>
            b.runs === undefined
              ? `  ${b.scope} ${b.id}: ${b.passed}/${b.applicable} (${rate(b)})`
              : `  ${b.scope} ${b.id}: applied in ${b.applicable} of ${b.runs} runs; the rest were not applicable`,
          )].join("\n")
        : `Every check met the minimum of ${minimum(min)} across all runs, and none failed every run of a sample.`,
    );
  }
  return parts.join("\n\n") + "\n";
}

/**
 * The line a release's notes quote when every check met the minimum, or null
 * when one did not or no run completed. Runs are completed runs: error runs are
 * in no count. Samples ran unevenly when some ended in an error, and then the
 * runs per sample show as a range.
 * @param {{ results: RunResult[], min: number, model: string, content: string }} args   content: the skill content the runs used
 * @returns {string | null}
 */
export function releaseLine({ results, min, model, content }) {
  const done = checked(results);
  if (!done.length || belowMinimum(summarize(results), min).length) return null;
  const names = [...new Set(done.map((r) => r.sample))].sort();
  const counts = names.map((n) => done.filter((r) => r.sample === n).length);
  const [low, high] = [Math.min(...counts), Math.max(...counts)];
  const perSample = low === high ? `${low}` : `${low} to ${high}`;
  // Cut, never rounded up: a 95.5% minimum is not a 96% one.
  const percent = Math.floor(Number((min * 100).toPrecision(12)));
  return `- Bootstrap evals: every check met the ${percent}% minimum across all runs, and none failed every run of a sample; ${done.length} runs, ${perSample} per sample, on ${model}; samples: ${names.join(", ")}; skill content ${content}.`;
}
