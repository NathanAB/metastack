// A release publishes its routing pass rate, and a rate below the stated
// minimum blocks it: the newest CHANGELOG revision must carry the line the
// routing eval prints, at or above MIN.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MIN, TASKS } from "../evals/routing/tasks.mjs";
import { PACKAGE } from "./helpers.mjs";

/**
 * The newest revision's routing result, or a reason it can't ship: every task
 * of the fixed set must have a result, and each task and the whole at or above MIN.
 * @param {string} changelog @returns {{ passed: number, total: number } | string}
 */
function routingOf(changelog) {
  const newest = changelog.split(/^## /m)[1] ?? "";
  const m = newest.match(/^- Routing: (\d+) of (\d+) runs passed \([\d.]+%\), \d+ runs per task on \S+, minimum [\d.]+%; per task: (.+)\.$/m);
  if (!m) return "the newest revision has no routing line: run `npm run eval:routing` and paste its last line into it";
  const [passed, total] = [Number(m[1]), Number(m[2])];
  const tasks = new Map(m[3].split(", ").map((t) => t.match(/^(\S+) (\d+) of (\d+)$/)).filter((t) => t !== null).map((t) => [t[1], [Number(t[2]), Number(t[3])]]));
  const missing = TASKS.map((t) => t.id).filter((id) => !tasks.has(id));
  if (missing.length > 0) return `the routing line has no result for ${missing.join(", ")}: run every task`;
  const low = [...tasks].filter(([, [p, n]]) => n === 0 || p / n < MIN).map(([id, [p, n]]) => `${id} ${p} of ${n}`);
  if (total === 0 || passed / total < MIN) low.push(`overall ${passed} of ${total}`);
  if (low.length > 0) return `routing is below the minimum of ${MIN * 100}%: ${low.join(", ")}`;
  return { passed, total };
}

test("the newest revision publishes a routing pass rate at or above the minimum", () => {
  const r = routingOf(fs.readFileSync(path.join(PACKAGE, "CHANGELOG.md"), "utf8"));
  assert.equal(typeof r, "object", String(r));
});

/** A routing line as the eval prints it. @param {[string, number, number][]} tasks */
const line = (tasks) => {
  const [p, n] = tasks.reduce(([a, b], [, x, y]) => [a + x, b + y], [0, 0]);
  return `- Routing: ${p} of ${n} runs passed (${((p / n) * 100).toFixed(1)}%), 3 runs per task on sonnet, minimum 66%; per task: ${tasks.map(([id, x, y]) => `${id} ${x} of ${y}`).join(", ")}.`;
};
const ALL = TASKS.map((t) => t.id);

test("a newest revision is refused with no routing line, a task below the minimum, or a task missing", () => {
  const good = line(ALL.map((id) => [id, 3, 3]));
  assert.match(String(routingOf(`# c\n\n## 0.2.0\n\n- New.\n\n## 0.1.0\n\n${good}\n`)), /no routing line/);
  // 6 of 9 overall meets 66%, but one task passed none of its runs.
  assert.match(String(routingOf(`## 0.2.0\n\n${line([[ALL[0], 0, 3], [ALL[1], 3, 3], [ALL[2], 3, 3]])}\n`)), /below the minimum/);
  // A run of one task alone.
  assert.match(String(routingOf(`## 0.2.0\n\n${line([[ALL[0], 3, 3]])}\n`)), /no result for/);
  assert.match(String(routingOf(`## 0.2.0\n\n${line(ALL.map((id) => [id, 1, 3]))}\n`)), /below the minimum/);
  assert.equal(typeof routingOf(`## 0.2.0\n\n${line(ALL.map((id, i) => [id, i === 0 ? 2 : 3, 3]))}\n`), "object");
});
