// Pass rates per check, the minimum they must meet, and the printed report.

/**
 * @typedef {import("./checks.mjs").CheckResult} CheckResult
 * @typedef {{ sample: string, run: number, costUsd: number, checks: Record<string, CheckResult> }} RunResult
 * @typedef {{ passed: number, applicable: number }} Tally
 * @typedef {Record<string, Tally>} Rates   by check id
 */

/** @param {RunResult[]} results @returns {Rates} */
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
 * Passed over applicable runs (n/a left out), per sample and overall.
 * @param {RunResult[]} results
 * @returns {{ samples: Record<string, Rates>, overall: Rates }}
 */
export function summarize(results) {
  const names = [...new Set(results.map((r) => r.sample))];
  return {
    samples: Object.fromEntries(names.map((n) => [n, tally(results.filter((r) => r.sample === n))])),
    overall: tally(results),
  };
}

/**
 * The checks whose rate is under `min`. A check that never applied has no rate.
 * @param {Rates} rates @param {number} min @returns {{ id: string, rate: number }[]}
 */
export function belowMinimum(rates, min) {
  return Object.entries(rates)
    .filter(([, t]) => t.applicable > 0 && t.passed / t.applicable < min)
    .map(([id, t]) => ({ id, rate: t.passed / t.applicable }));
}

/** @param {number} rate */
const percent = (rate) => `${Math.round(rate * 100)}%`;

/** @param {number} ms */
function duration(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** @param {string} title @param {Rates} rates */
function table(title, rates) {
  const width = Math.max(...Object.keys(rates).map((id) => id.length));
  const rows = Object.entries(rates).map(([id, t]) => {
    const rate = t.applicable ? percent(t.passed / t.applicable) : "n/a";
    return `  ${id.padEnd(width)}  ${`${t.passed}/${t.applicable}`.padStart(5)}  ${rate.padStart(4)}`;
  });
  return [title, ...rows].join("\n");
}

/**
 * The report the runner prints.
 * @param {{ results: RunResult[], min: number, wallMs: number }} args
 * @returns {string}
 */
export function formatReport({ results, min, wallMs }) {
  const { samples, overall } = summarize(results);
  const runs = (/** @type {number} */ n) => `${n} run${n === 1 ? "" : "s"}`;
  const parts = Object.entries(samples).map(([name, rates]) =>
    table(`${name} (${runs(results.filter((r) => r.sample === name).length)})`, rates),
  );
  parts.push(table(`Overall (${runs(results.length)})`, overall));

  const cost = results.reduce((sum, r) => sum + r.costUsd, 0);
  parts.push(`Cost: $${cost.toFixed(2)}   Wall time: ${duration(wallMs)}`);

  const failures = results.flatMap((r) =>
    Object.entries(r.checks).flatMap(([id, c]) => ("pass" in c && !c.pass ? [`  ${r.sample} #${r.run} ${id}: ${c.detail}`] : [])),
  );
  if (failures.length) parts.push(["Failures", ...failures].join("\n"));

  const below = belowMinimum(overall, min);
  parts.push(
    below.length
      ? `Below the minimum of ${percent(min)}: ${below.map((b) => `${b.id} (${percent(b.rate)})`).join(", ")}`
      : `Every check met the minimum of ${percent(min)}.`,
  );
  return parts.join("\n\n") + "\n";
}
