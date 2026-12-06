// A release publishes its routing pass rate, and a rate below the stated
// minimum blocks it: the newest CHANGELOG revision must carry the line the
// routing eval prints, at or above MIN.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MIN } from "../evals/routing/tasks.mjs";
import { PACKAGE } from "./helpers.mjs";

/**
 * The newest revision's routing result, or a reason it can't ship.
 * @param {string} changelog @returns {{ passed: number, total: number } | string}
 */
function routingOf(changelog) {
  const newest = changelog.split(/^## /m)[1] ?? "";
  const m = newest.match(/^- Routing: (\d+) of (\d+) runs passed \(([\d.]+)%\), (\d+) runs per task on \S+, minimum ([\d.]+)%\.$/m);
  if (!m) return "the newest revision has no routing line: run `npm run eval:routing` and paste its last line into it";
  const [passed, total] = [Number(m[1]), Number(m[2])];
  if (total === 0 || passed / total < MIN) return `routing passed ${passed} of ${total}, below the minimum of ${MIN * 100}%`;
  return { passed, total };
}

test("the newest revision publishes a routing pass rate at or above the minimum", () => {
  const r = routingOf(fs.readFileSync(path.join(PACKAGE, "CHANGELOG.md"), "utf8"));
  assert.equal(typeof r, "object", String(r));
});

test("a newest revision with no routing line, or one below the minimum, is refused", () => {
  const line = (/** @type {number} */ p, /** @type {number} */ n) => `- Routing: ${p} of ${n} runs passed (${((p / n) * 100).toFixed(1)}%), 3 runs per task on sonnet, minimum 66.0%.`;
  assert.match(String(routingOf("# c\n\n## 0.2.0\n\n- New.\n\n## 0.1.0\n\n" + line(9, 9) + "\n")), /no routing line/);
  assert.match(String(routingOf(`# c\n\n## 0.2.0\n\n${line(5, 9)}\n`)), /below the minimum/);
  assert.deepEqual(routingOf(`# c\n\n## 0.2.0\n\n${line(8, 9)}\n`), { passed: 8, total: 9 });
});
