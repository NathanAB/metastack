// A release publishes its routing pass rate, and a rate below the stated
// minimum blocks it: the newest CHANGELOG revision must carry the line the
// routing eval prints, at or above MIN.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MIN, TASKS } from "../evals/routing/tasks.mjs";
import { RELEASING, skillContent } from "../evals/skill-content.mjs";
import { PACKAGE } from "./helpers.mjs";

/**
 * The newest revision's routing result, or a reason it can't ship: every task
 * of the fixed set must have a result, and each task and the whole at or above MIN.
 * With `content`, the line must have run on that skill content.
 * @param {string} changelog @param {string} [content] @returns {{ passed: number, total: number } | string}
 */
function routingOf(changelog, content) {
  const newest = changelog.split(/^## /m)[1] ?? "";
  const m = newest.match(/^- Routing: (\d+) of (\d+) runs passed \([\d.]+%\), \d+ runs per task on \S+, minimum [\d.]+%; per task: (.+); skill content ([0-9a-f]{12})\.$/m);
  if (!m) return "the newest revision has no routing line: run `npm run eval:routing` and paste its last line into it";
  if (content !== undefined && m[4] !== content) return `the routing line ran on skill content ${m[4]}, not this revision's ${content}: run \`npm run eval:routing\` again and paste its last line`;
  const [passed, total] = [Number(m[1]), Number(m[2])];
  const tasks = new Map(m[3].split(", ").map((t) => t.match(/^(\S+) (\d+) of (\d+)$/)).filter((t) => t !== null).map((t) => [t[1], [Number(t[2]), Number(t[3])]]));
  const missing = TASKS.map((t) => t.id).filter((id) => !tasks.has(id));
  if (missing.length > 0) return `the routing line has no result for ${missing.join(", ")}: run every task`;
  const low = [...tasks].filter(([, [p, n]]) => n === 0 || p / n < MIN).map(([id, [p, n]]) => `${id} ${p} of ${n}`);
  if (total === 0 || passed / total < MIN) low.push(`overall ${passed} of ${total}`);
  if (low.length > 0) return `routing is below the minimum of ${MIN * 100}%: ${low.join(", ")}`;
  return { passed, total };
}

// As with the other release lines (test/release.test.mjs), the line is required
// when RELEASING: a pull request to main, main itself, or METASTACK_RELEASE=1.
// On any other branch a revision still being written may have no line yet,
// since only the maintainer runs the eval; a line it does carry must be good.
test("the newest revision publishes a routing pass rate at or above the minimum", (t) => {
  const r = routingOf(fs.readFileSync(path.join(PACKAGE, "CHANGELOG.md"), "utf8"), RELEASING ? skillContent() : undefined);
  if (!RELEASING && typeof r === "string" && /has no routing line/.test(r)) return t.skip(`${r}. A release needs it.`);
  assert.equal(typeof r, "object", String(r));
});

/** A routing line as the eval prints it. @param {[string, number, number][]} tasks */
const line = (tasks) => {
  const [p, n] = tasks.reduce(([a, b], [, x, y]) => [a + x, b + y], [0, 0]);
  return `- Routing: ${p} of ${n} runs passed (${((p / n) * 100).toFixed(1)}%), 3 runs per task on sonnet, minimum 66%; per task: ${tasks.map(([id, x, y]) => `${id} ${x} of ${y}`).join(", ")}; skill content 0123456789ab.`;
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

test("a routing line from a run on other skill content is refused, and one with no skill content isn't a routing line", () => {
  const good = `## 0.2.0\n\n${line(ALL.map((id) => [id, 3, 3]))}\n`;
  assert.equal(typeof routingOf(good, "0123456789ab"), "object");
  assert.match(String(routingOf(good, "ba9876543210")), /ran on skill content 0123456789ab, not this revision's ba9876543210/);
  assert.match(String(routingOf(good.replace("; skill content 0123456789ab", ""))), /no routing line/);
});
