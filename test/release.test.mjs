// A release can't ship while a release check fails: the newest CHANGELOG
// revision must be a version above the last, group its changes the way an
// Update shows them, and carry the passing line of each paid release check
// (the routing line is checked in routing-release.test.mjs). RELEASING.md maps
// every risk the spec names to a check that exists.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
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

/** The sorted list a release line ends with ("samples: a, b." or "checks: a, b."). */
const listAfter = (/** @type {string} */ text, /** @type {RegExp} */ line, /** @type {string} */ label) => {
  const m = text.match(line);
  if (!m) return null;
  const tail = m[0].match(new RegExp(`${label}: (.+)\\.$`));
  return tail ? tail[1].split(", ") : [];
};

/**
 * Why the newest revision can't ship. With lines off, only its version and groups are checked.
 * @param {string} changelog @param {{ samples: string[], updateChecks: string[] }} expected
 */
export function releaseProblems(changelog, expected, { lines = true } = {}) {
  const [newest, previous] = revisions(changelog);
  if (!newest) return ["the CHANGELOG has no revision"];
  const problems = [];
  if (!SEMVER.test(newest.revision)) problems.push(`the newest revision "${newest.revision}" isn't a version like 1.2.3`);
  else if (previous && !above(newest.revision, previous.revision)) problems.push(`the newest revision ${newest.revision} isn't above ${previous.revision}`);
  for (const g of GROUPS) if (!newest.text.split("\n").includes(g)) problems.push(`the newest revision has no "${g}" group`);
  if (!lines) return problems;
  const samples = listAfter(newest.text, /^- Bootstrap evals: .+$/m, "samples");
  if (samples === null) problems.push("the newest revision has no Bootstrap evals line: run `npm run eval` and paste its last line");
  else if (samples.join() !== [...expected.samples].sort().join()) {
    problems.push(`the Bootstrap evals line covers ${samples.join(", ")}, not every sample (${[...expected.samples].sort().join(", ")}): run them all`);
  }
  const checks = listAfter(newest.text, /^- Update check: .+$/m, "checks");
  if (checks === null) problems.push("the newest revision has no Update check line: run `npm run eval:update` and paste its last line");
  else if (checks.join() !== expected.updateChecks.join()) {
    problems.push(`the Update check line ran ${checks.join(", ")}, not this revision's checks (${expected.updateChecks.join(", ")}): run it again`);
  }
  return problems;
}

const sampleNames = () =>
  fs.readdirSync(path.join(CHECKOUT, "evals/bootstrap/samples"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const updateChecks = async () => (await import("../evals/update/checks.mjs")).CHECKS.map((/** @type {{ id: string }} */ c) => c.id);

// The default branch is what `npx skills add` installs, so a change ships when
// it reaches main. Work on other branches needs a valid version and groups; the
// passing lines are required on a pull request into main, a push to main, or
// with METASTACK_RELEASE=1.
const RELEASING =
  process.env.GITHUB_BASE_REF === "main" || process.env.GITHUB_REF === "refs/heads/main" || process.env.METASTACK_RELEASE === "1";

test(`the newest revision is a higher version, grouped${RELEASING ? ", with a passing line from every release check" : ""}`, async () => {
  const changelog = fs.readFileSync(path.join(PACKAGE, "CHANGELOG.md"), "utf8");
  assert.deepEqual(releaseProblems(changelog, { samples: sampleNames(), updateChecks: await updateChecks() }, { lines: RELEASING }), []);
});

test("a newest revision is refused when it isn't a higher version, lacks a group, or a release check didn't run whole", () => {
  const expected = { samples: ["b", "a"], updateChecks: ["x", "y"] };
  const body = (/** @type {string} */ v, /** @type {string} */ extra = "") =>
    `# c\n\n## ${v}\n\n### Metastack Managed Files\n\n- A.\n\n### Catalog\n\n- B.\n\n` +
    `- Bootstrap evals: every check met the 80% minimum on each sample; 2 runs, 1 per sample, on sonnet; samples: a, b.\n` +
    `- Update check: from abc1234 (0.1.0) to this revision, every check passed; checks: x, y.\n${extra}`;
  assert.deepEqual(releaseProblems(`${body("0.2.0")}\n## 0.1.0\n`, expected), []);
  assert.match(releaseProblems(`${body("0.1.0")}\n## 0.1.0\n`, expected).join(), /isn't above 0\.1\.0/);
  assert.match(releaseProblems(`${body("next")}`, expected).join(), /isn't a version/);
  assert.match(releaseProblems(body("0.2.0").replace("### Catalog", "### Skills"), expected).join(), /no "### Catalog" group/);
  assert.match(releaseProblems(body("0.2.0").replace("samples: a, b.", "samples: a."), expected).join(), /not every sample/);
  assert.match(releaseProblems(body("0.2.0").replace(/^- Bootstrap evals.*\n/m, ""), expected).join(), /no Bootstrap evals line/);
  assert.match(releaseProblems(body("0.2.0").replace("checks: x, y.", "checks: x."), expected).join(), /run it again/);
  assert.match(releaseProblems(body("0.2.0").replace(/^- Update check.*\n/m, ""), expected).join(), /no Update check line/);
  assert.deepEqual(releaseProblems(body("0.2.0").replace(/^- (Update check|Bootstrap evals).*\n/gm, ""), expected, { lines: false }), []);
  assert.match(releaseProblems(body("0.2.0").replace("### Catalog", "### Skills"), expected, { lines: false }).join(), /no "### Catalog" group/);
});

/**
 * The rows of RELEASING.md's risk table, and each check a row names that doesn't exist.
 * A check is `test/<file>: <test title>`, `eval bootstrap: <check id>`, `eval update: <check id>` or `eval routing`.
 * @param {string} doc @param {(rel: string) => string | null} read
 */
export function riskProblems(doc, read) {
  const table = doc.slice(doc.indexOf("| Risk |"));
  const rows = table
    .split("\n")
    .slice(2)
    .filter((l) => l.startsWith("|"))
    .map((l) => l.split("|").map((c) => c.trim()))
    .map(([, risk, checks]) => ({ risk, refs: [...(checks ?? "").matchAll(/`([^`]+)`/g)].map((m) => m[1]) }));
  const problems = rows.length === 0 ? ["RELEASING.md has no risk table"] : [];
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

test("every risk in RELEASING.md is covered by a release check that exists", () => {
  assert.deepEqual(riskProblems(readRepo("RELEASING.md") ?? "", readRepo), []);
});

test("a risk with no check, or a check renamed away, is refused", () => {
  const doc = (/** @type {string} */ cell) => `# R\n\n| Risk | Checked by |\n| --- | --- |\n| Bad thing | ${cell} |\n`;
  const files = { "test/a.test.mjs": 'test("it works", () => {});', "evals/bootstrap/checks.mjs": '{ id: "label" }' };
  const read = (/** @type {string} */ rel) => files[/** @type {keyof typeof files} */ (rel)] ?? null;
  assert.deepEqual(riskProblems(doc("`test/a.test.mjs: it works`, `eval bootstrap: label`"), read), []);
  assert.match(riskProblems(doc("nothing yet"), read).join(), /no check covers: Bad thing/);
  assert.match(riskProblems(doc("`test/a.test.mjs: it worked`"), read).join(), /names no check/);
  assert.match(riskProblems(doc("`eval bootstrap: lable`"), read).join(), /names no check/);
  assert.match(riskProblems(doc("`eval update: x`"), read).join(), /names no check/);
});

/**
 * What the front page leaves out before its install command: each opt-in module by name,
 * each Catalog pack by title and source, the Tested Environment, and the supported systems.
 * @param {string} readme @param {{ modules: string[], packs: string[], sources: string[] }} shipped
 */
export function frontPageGaps(readme, shipped) {
  const at = readme.indexOf("npx skills add NathanAB/metastack");
  if (at === -1) return ["the front page has no install command"];
  const before = readme.slice(0, at).toLowerCase();
  const wanted = [...shipped.modules, ...shipped.packs, ...shipped.sources, "Tested Environment", "TypeScript", "Bun", "Vite", "shadcn", "macOS", "Linux", "WSL", "optional and proven"];
  const gaps = wanted.filter((w) => !before.includes(w.toLowerCase())).map((w) => `the front page doesn't name "${w}" before the install command`);
  return readme.includes("[NEED") ? [...gaps, "the front page still holds a [NEED ...] placeholder"] : gaps;
}

test("the front page names every module, pack, the Tested Environment and the supported systems before the install command", () => {
  const modules = fs
    .readdirSync(path.join(PACKAGE, "modules"))
    .filter((m) => fs.existsSync(path.join(PACKAGE, "modules", m, "module.json")))
    .map((m) => JSON.parse(fs.readFileSync(path.join(PACKAGE, "modules", m, "module.json"), "utf8")).name.replace(/ lifecycle$/, ""));
  const catalog = JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8"));
  const shipped = {
    modules,
    packs: Object.values(catalog.packs).map((/** @type {{ title: string }} */ p) => p.title.split(" ")[0]),
    sources: [...new Set(catalog.sources.filter((/** @type {{ when: string }} */ s) => s.when === "always").map((/** @type {{ source: string }} */ s) => s.source))],
  };
  assert.deepEqual(frontPageGaps(readRepo("README.md") ?? "", shipped), []);
  assert.match(frontPageGaps("# M\n\nnpx skills add NathanAB/metastack\n\nCommit gate", shipped).join(), /doesn't name "Commit gate"/);
  assert.match(frontPageGaps("[NEED: x]\nnpx skills add NathanAB/metastack", shipped).join(), /placeholder/);
});
