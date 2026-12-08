// A release can't ship while a release check fails: the newest CHANGELOG
// revision must be a version above the last, group its changes the way an
// Update shows them, and carry the passing line of each paid release check
// (the routing line is checked in routing-release.test.mjs). RELEASING.md maps
// every risk the spec names to a check that exists.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MIN } from "../evals/bootstrap/report.mjs";
import { RELEASING, skillContent } from "../evals/skill-content.mjs";
import { CHECKOUT, PACKAGE } from "./helpers.mjs";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const GROUPS = ["### Metastack Managed Files", "### Catalog"];

/** @param {string} changelog @returns {{ revision: string, text: string }[]} */
const revisions = (changelog) =>
  changelog
    .split(/^(?=## )/m)
    .slice(1)
    .map((part) => ({ revision: part.slice(3, part.indexOf("\n")).trim(), text: part }));

/** @param {string} a @param {string} b */
const above = (a, b) => {
  const [x, y] = [a, b].map((v) => (v.match(SEMVER) ?? []).slice(1).map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

// Each line exactly as its eval prints it on a pass (evals/bootstrap/report.mjs, evals/update/checks.mjs),
// ending with the skill content the run used (evals/skill-content.mjs).
const BOOTSTRAP_LINE = /^- Bootstrap evals: every check met the (\d+)% minimum across all runs, and none failed every run of a sample; \d+ runs, \d+(?: to \d+)? per sample, on \S+; samples: (.+); skill content ([0-9a-f]{12})\.$/;
const UPDATE_LINE = /^- Update check: from [0-9a-f]{7} \((\S+)\) to this revision, every check passed; checks: (.+); skill content ([0-9a-f]{12})\.$/;

/** Why a line that ran on other skill content can't count, or nothing. */
const stale = (/** @type {string} */ name, /** @type {string} */ ran, /** @type {string} */ now, /** @type {string} */ command) =>
  ran === now ? [] : [`the ${name} line ran on skill content ${ran}, not this revision's ${now}: run \`${command}\` again and paste its last line`];

/** The revision's line that starts with `prefix`, matched whole against `line`, or why it can't count. */
const lineOf = (/** @type {string} */ text, /** @type {string} */ prefix, /** @type {RegExp} */ line, /** @type {string} */ command) => {
  const found = text.split("\n").find((l) => l.startsWith(prefix));
  if (!found) return `the newest revision has no ${prefix.slice(2, -2)} line: run \`${command}\` and paste its last line`;
  return found.match(line) ?? `the ${prefix.slice(2, -2)} line isn't the passing line \`${command}\` prints: "${found}"`;
};

/**
 * Why the newest revision can't ship. With lines off, only its version and groups are checked.
 * @param {string} changelog @param {{ samples: string[], updateChecks: string[], minimum: number, content: string }} expected
 */
export function releaseProblems(changelog, expected, { lines = true } = {}) {
  const [newest, previous] = revisions(changelog);
  if (!newest) return ["the CHANGELOG has no revision"];
  const problems = [];
  if (!SEMVER.test(newest.revision)) problems.push(`the newest revision "${newest.revision}" isn't a version like 1.2.3`);
  else if (previous && !above(newest.revision, previous.revision)) problems.push(`the newest revision ${newest.revision} isn't above ${previous.revision}`);
  for (const g of GROUPS) if (!newest.text.split("\n").includes(g)) problems.push(`the newest revision has no "${g}" group`);
  if (!lines) return problems;
  const boot = lineOf(newest.text, "- Bootstrap evals: ", BOOTSTRAP_LINE, "npm run eval");
  if (typeof boot === "string") problems.push(boot);
  else {
    const [, percent, samples, content] = boot;
    problems.push(...stale("Bootstrap evals", content, expected.content, "npm run eval"));
    if (Number(percent) < expected.minimum) problems.push(`the Bootstrap evals line met a ${percent}% minimum; a release needs ${expected.minimum}%`);
    const want = [...expected.samples].sort().join(", ");
    if (samples !== want) problems.push(`the Bootstrap evals line covers ${samples}, not every sample (${want}): run them all`);
  }
  const update = lineOf(newest.text, "- Update check: ", UPDATE_LINE, "npm run eval:update");
  if (typeof update === "string") problems.push(update);
  else {
    const [, from, checks, content] = update;
    problems.push(...stale("Update check", content, expected.content, "npm run eval:update"));
    if (previous && from !== previous.revision) problems.push(`the Update check ran from ${from}, not the previous release ${previous.revision}: run it --from v${previous.revision}`);
    if (checks !== expected.updateChecks.join(", ")) problems.push(`the Update check line ran ${checks}, not this revision's checks (${expected.updateChecks.join(", ")}): run it again`);
  }
  return problems;
}

const sampleNames = () =>
  fs.readdirSync(path.join(CHECKOUT, "evals/bootstrap/samples"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const updateChecks = async () => (await import("../evals/update/checks.mjs")).CHECKS.map((/** @type {{ id: string }} */ c) => c.id);

// Work on other branches needs a valid version and groups; the passing lines,
// run on this skill content, are required when RELEASING (evals/skill-content.mjs).

test(`the newest revision is a higher version, grouped${RELEASING ? ", with a passing line from every release check" : ""}`, async () => {
  const changelog = fs.readFileSync(path.join(PACKAGE, "CHANGELOG.md"), "utf8");
  assert.deepEqual(releaseProblems(changelog, { samples: sampleNames(), updateChecks: await updateChecks(), minimum: MIN * 100, content: skillContent() }, { lines: RELEASING }), []);
});

test("the skill content hash changes with any file of the skill, but not with its CHANGELOG", (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "metastack-content-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(PACKAGE, dir, { recursive: true });
  const before = skillContent(dir);
  assert.match(before, /^[0-9a-f]{12}$/);
  fs.appendFileSync(path.join(dir, "CHANGELOG.md"), "\n- Another line.\n");
  fs.writeFileSync(path.join(dir, ".DS_Store"), "junk");
  assert.equal(skillContent(dir), before);
  // Each of these is a change to the skill, and each must change the hash.
  const changes = {
    "a line in SKILL.md": () => fs.appendFileSync(path.join(dir, "SKILL.md"), "\nOne more line.\n"),
    "the Catalog": () => fs.appendFileSync(path.join(dir, "catalog.json"), "\n"),
    "a file in a subfolder": () => fs.appendFileSync(path.join(dir, "references", "bootstrap.md"), "\nOne more line.\n"),
    "a rename with the same bytes": () => fs.renameSync(path.join(dir, "references", "bootstrap.md"), path.join(dir, "references", "bootstrap-renamed.md")),
    "a new symlink": () => fs.symlinkSync("SKILL.md", path.join(dir, "references", "link.md")),
    "a symlink's target": () => {
      fs.rmSync(path.join(dir, "references", "link.md"));
      fs.symlinkSync("catalog.json", path.join(dir, "references", "link.md"));
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    const was = skillContent(dir);
    change();
    assert.notEqual(skillContent(dir), was, `${what} left the hash as it was`);
  }
});

test("a newest revision is refused when it isn't a higher version, lacks a group, or a release check didn't run whole", () => {
  const expected = { samples: ["b", "a"], updateChecks: ["x", "y"], minimum: 80, content: "0123456789ab" };
  const body = (/** @type {string} */ v, /** @type {string} */ extra = "") =>
    `# c\n\n## ${v}\n\n### Metastack Managed Files\n\n- A.\n\n### Catalog\n\n- B.\n\n` +
    `- Bootstrap evals: every check met the 80% minimum across all runs, and none failed every run of a sample; 2 runs, 1 per sample, on sonnet; samples: a, b; skill content 0123456789ab.\n` +
    `- Update check: from abc1234 (0.1.0) to this revision, every check passed; checks: x, y; skill content 0123456789ab.\n${extra}`;
  assert.deepEqual(releaseProblems(`${body("0.2.0")}\n## 0.1.0\n`, expected), []);
  assert.match(releaseProblems(`${body("0.1.0")}\n## 0.1.0\n`, expected).join(), /isn't above 0\.1\.0/);
  assert.match(releaseProblems(`${body("next")}`, expected).join(), /isn't a version/);
  assert.match(releaseProblems(body("0.2.0").replace("### Catalog", "### Skills"), expected).join(), /no "### Catalog" group/);
  assert.match(releaseProblems(body("0.2.0").replace("samples: a, b;", "samples: a;"), expected).join(), /not every sample/);
  assert.match(releaseProblems(body("0.2.0").replace(/^- Bootstrap evals.*\n/m, ""), expected).join(), /no Bootstrap evals line/);
  assert.match(releaseProblems(body("0.2.0").replace("checks: x, y;", "checks: x;"), expected).join(), /run it again/);
  assert.match(releaseProblems(body("0.2.0").replace(/^- Update check.*\n/m, ""), expected).join(), /no Update check line/);
  // A line that reports a failure, a lower minimum, or another starting revision isn't a passing line.
  const bootstrap = (/** @type {string} */ line) => body("0.2.0").replace(/^- Bootstrap evals.*$/m, line);
  assert.match(releaseProblems(bootstrap("- Bootstrap evals: 2 checks FAILED, label 0% below the 80% minimum; samples: a, b."), expected).join(), /isn't the passing line/);
  assert.match(releaseProblems(bootstrap("- Bootstrap evals: every check met the 10% minimum across all runs, and none failed every run of a sample; 2 runs, 1 per sample, on sonnet; samples: a, b; skill content 0123456789ab."), expected).join(), /10% minimum.*80%/);
  assert.match(releaseProblems(body("0.2.0").replace(/^- Update check.*$/m, "- Update check: 3 checks FAILED; checks: x, y."), expected).join(), /isn't the passing line/);
  assert.match(releaseProblems(`${body("0.2.0").replace("(0.1.0)", "(0.0.1)")}\n## 0.1.0\n`, expected).join(), /from 0\.0\.1.*0\.1\.0/);
  assert.deepEqual(releaseProblems(bootstrap("- Bootstrap evals: every check met the 90% minimum across all runs, and none failed every run of a sample; 6 runs, 2 to 4 per sample, on opus; samples: a, b; skill content 0123456789ab."), expected), []);
  // A line from a run on other skill content is stale, whatever it says.
  assert.match(releaseProblems(body("0.2.0"), { ...expected, content: "ba9876543210" }).join("\n"), /Bootstrap evals line ran on skill content 0123456789ab, not this revision's ba9876543210[^\n]*\n.*Update check line ran on skill content 0123456789ab/);
  assert.match(releaseProblems(bootstrap("- Bootstrap evals: every check met the 80% minimum across all runs, and none failed every run of a sample; 2 runs, 1 per sample, on sonnet; samples: a, b."), expected).join(), /isn't the passing line/, "a line with no skill content is refused");
  assert.deepEqual(releaseProblems(body("0.2.0").replace(/^- (Update check|Bootstrap evals).*\n/gm, ""), expected, { lines: false }), []);
  assert.match(releaseProblems(body("0.2.0").replace("### Catalog", "### Skills"), expected, { lines: false }).join(), /no "### Catalog" group/);
});

/**
 * What RELEASING.md's risk table misses: a spec risk with no row, a row for no spec risk,
 * a row with no check, and a check that doesn't exist.
 * A check is `test/<file>: <test title>`, `eval bootstrap: <check id>`, `eval update: <check id>` or `eval routing`.
 * @param {string} doc @param {(rel: string) => string | null} read @param {string[]} specRisks
 */
export function riskProblems(doc, read, specRisks) {
  const table = doc.slice(doc.indexOf("| Risk |"));
  const rows = table
    .split("\n")
    .slice(2)
    .filter((l) => l.startsWith("|"))
    .map((l) => l.split("|").map((c) => c.trim()))
    .map(([, risk, checks]) => ({ risk, refs: [...(checks ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]) }));
  const problems = rows.length === 0 ? ["RELEASING.md has no risk table"] : [];
  for (const risk of specRisks) if (!rows.some((r) => r.risk === risk)) problems.push(`no row for the spec's risk: ${risk}`);
  for (const { risk } of rows) if (!specRisks.includes(risk)) problems.push(`the row "${risk}" isn't a risk the spec names: copy it from the spec, or add the risk to test/fixtures/spec-risks.json with the spec`);
  for (const { risk, refs } of rows) {
    if (refs.length === 0) problems.push(`no check covers: ${risk}`);
    for (const ref of refs) {
      const t = ref.match(/^(test\/[\w.-]+\.test\.mjs): (.+)$/);
      const e = ref.match(/^eval (bootstrap|update): ([\w-]+)$/);
      const found = t
        ? read(t[1])?.includes(JSON.stringify(t[2]))
        : e
          ? read(`evals/${e[1]}/checks.mjs`)?.includes(`id: "${e[2]}"`)
          : ref === "eval routing" && read("evals/routing/tasks.mjs") !== null;
      if (!found) problems.push(`"${ref}" names no check that exists (risk: ${risk})`);
    }
  }
  return problems;
}

const readRepo = (/** @type {string} */ rel) => {
  const p = path.join(CHECKOUT, rel);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
};

// The spec's risks, copied from issue #1's testing section.
const SPEC_RISKS = JSON.parse(readRepo("test/fixtures/spec-risks.json") ?? "{}").risks;

test("every risk the spec names has a row in RELEASING.md, covered by a release check that exists", () => {
  assert.equal(SPEC_RISKS.length, 12);
  assert.deepEqual(riskProblems(readRepo("RELEASING.md") ?? "", readRepo, SPEC_RISKS), []);
});

test("a spec risk whose row was dropped, or a row for no spec risk, is refused", () => {
  const doc = readRepo("RELEASING.md") ?? "";
  const dropped = doc.split("\n").filter((l) => !l.startsWith("| A staged secret") && !l.startsWith("| Worktree teardown")).join("\n");
  const problems = riskProblems(dropped, readRepo, SPEC_RISKS).join("\n");
  assert.match(problems, /no row for the spec's risk: A staged secret/);
  assert.match(problems, /no row for the spec's risk: Worktree teardown/);
  assert.match(riskProblems(doc, readRepo, [...SPEC_RISKS, "A new risk."]).join(), /no row for the spec's risk: A new risk\./);
  assert.match(riskProblems(doc, readRepo, SPEC_RISKS.slice(1)).join(), /isn't a risk the spec names/);
});

test("a risk with no check, or a check renamed away, is refused", () => {
  const doc = (/** @type {string} */ cell) => `# R\n\n| Risk | Checked by |\n| --- | --- |\n| Bad thing | ${cell} |\n`;
  const files = { "test/a.test.mjs": 'test("it works", () => {});', "evals/bootstrap/checks.mjs": '{ id: "label" }' };
  const read = (/** @type {string} */ rel) => files[/** @type {keyof typeof files} */ (rel)] ?? null;
  assert.deepEqual(riskProblems(doc("`test/a.test.mjs: it works`, `eval bootstrap: label`"), read, ["Bad thing"]), []);
  assert.match(riskProblems(doc("nothing yet"), read, ["Bad thing"]).join(), /no check covers: Bad thing/);
  assert.match(riskProblems(doc("`test/a.test.mjs: it worked`"), read, ["Bad thing"]).join(), /names no check/);
  assert.match(riskProblems(doc("`eval bootstrap: lable`"), read, ["Bad thing"]).join(), /names no check/);
  assert.match(riskProblems(doc("`eval update: x`"), read, ["Bad thing"]).join(), /names no check/);
});
