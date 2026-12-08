// What the Installer records from the Bootstrap Skill's interview, and what it
// renders from it: traits, choices, the Tested Environment label, Repo-owned Files.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, ROOT_MAP, STANDARDS, TESTED_PACKAGE, WORKFLOW, answers, fingerprint, sandbox } from "./helpers.mjs";

const CHOICES = JSON.parse(fs.readFileSync(path.join(PACKAGE, "modules", "core", "choices.json"), "utf8"));

/** @param {object} over */
const pkg = (over) => ({ ...TESTED_PACKAGE, ...over });

for (const [label, packages, environment] of [
  ["TypeScript + Bun + Vite + shadcn", { ".": TESTED_PACKAGE }, "Tested Environment"],
  ["a monorepo on the stack with a UI-less library package", { "apps/web": TESTED_PACKAGE, "packages/lib": pkg({ ui: null }) }, "Tested Environment"],
  ["Python", { ".": pkg({ language: "python", runtime: "cpython", packageManager: "uv", ui: null }) }, "Adapted Engineering System"],
  ["TypeScript on Node", { ".": pkg({ runtime: "node", packageManager: "pnpm" }) }, "Adapted Engineering System"],
  ["TypeScript + Bun with no UI anywhere", { ".": pkg({ ui: null }) }, "Adapted Engineering System"],
  ["Vite with another component library", { ".": pkg({ ui: { framework: "react", bundler: "vite", components: "mui" } }) }, "Adapted Engineering System"],
  ["a monorepo with one package off the stack", { "apps/web": TESTED_PACKAGE, "services/api": pkg({ language: "go", runtime: "go", ui: null }) }, "Adapted Engineering System"],
]) {
  test(`${label} is recorded as ${environment}, with traits per package`, (t) => {
    const sb = sandbox(t);
    const a = answers({ packages: /** @type {any} */ (packages) });
    const r = sb.bootstrap(a);
    assert.equal(r.status, 0, r.output);
    const m = sb.manifest();
    assert.equal(m.environment, environment);
    assert.deepEqual(m.traits, a.traits);
    assert.match(r.stdout, environment === "Tested Environment" ? /^Setup: the stack Metastack is tested on$/m : /^Setup: fitted to this repository's stack$/m);
  });
}

test("the workflow guide states who approves commits and merges, as recorded", (t) => {
  const agentCommits = sandbox(t);
  const maintainerCommits = sandbox(t);
  const sameChoicesOtherRepo = sandbox(t);
  const choices = { "commit-approval": "agent", "merge-approval": "maintainer" };
  assert.equal(agentCommits.bootstrap(answers({ choices })).status, 0);
  assert.equal(maintainerCommits.bootstrap(answers({ choices: { ...choices, "commit-approval": "maintainer" } })).status, 0);
  // Another stack and remote, but a UI too: whether a UI exists is the one trait the guide reads.
  const other = answers({ choices, packages: { ".": pkg({ language: "python", runtime: "python", packageManager: "uv" }) } });
  other.traits.repository = { ci: "github-actions", remote: "github.com/acme/other", instructionFiles: ["CLAUDE.md"], hookRunner: "husky", monorepo: null };
  assert.equal(sameChoicesOtherRepo.bootstrap(other).status, 0);

  const guide = agentCommits.read(WORKFLOW).toString();
  assert.ok(guide.includes(CHOICES["commit-approval"].values.agent), guide);
  assert.ok(guide.includes(CHOICES["merge-approval"].values.maintainer), guide);
  assert.ok(!guide.includes(CHOICES["commit-approval"].values.maintainer), guide);
  assert.doesNotMatch(guide, /\{\{/);
  assert.ok(maintainerCommits.read(WORKFLOW).toString().includes(CHOICES["commit-approval"].values.maintainer));
  assert.deepEqual(agentCommits.manifest().choices, choices);
  assert.equal(agentCommits.manifest().files[WORKFLOW].fingerprint, fingerprint(agentCommits.read(WORKFLOW)));

  // Same revision, choices and skills, different repository: the same bytes.
  assert.deepEqual(sameChoicesOtherRepo.read(WORKFLOW), agentCommits.read(WORKFLOW));
});

test("a choice left out is recorded at its default: agents commit, the maintainer approves a merge", (t) => {
  const sb = sandbox(t);
  const a = answers();
  delete (/** @type {any} */ (a).choices);
  assert.equal(sb.bootstrap(a).status, 0);
  assert.deepEqual(sb.manifest().choices, { "commit-approval": "agent", "merge-approval": "maintainer" });
});

test("new answers on a later run re-render the guide; a run without answers keeps them", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();

  const changed = answers({ choices: { "commit-approval": "agent", "merge-approval": "agent" } });
  const r = sb.bootstrap(changed);
  assert.equal(r.status, 0, r.output);
  assert.ok(sb.read(WORKFLOW).toString().includes(CHOICES["merge-approval"].values.agent));
  assert.deepEqual(sb.manifest().choices, changed.choices);
  sb.commitAll();

  const again = sb.install();
  assert.equal(again.status, 0, again.output);
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("a first run without the interview's answers is refused", (t) => {
  const sb = sandbox(t);
  const r = sb.install();
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /--answers/);
  assert.equal(sb.exists(WORKFLOW), false);
  assert.equal(sb.exists(MANIFEST), false);
});

for (const [label, mutate, mention] of [
  ["an unknown choice", (/** @type {any} */ a) => (a.choices["commit-aproval"] = "agent"), /commit-aproval/],
  ["a value a choice doesn't offer", (/** @type {any} */ a) => (a.choices["merge-approval"] = "nobody"), /nobody/],
  ["no packages", (/** @type {any} */ a) => (a.traits.packages = {}), /packages/],
  ["a package with no language", (/** @type {any} */ a) => delete a.traits.packages["."].language, /language/],
  ["a remote carrying credentials", (/** @type {any} */ a) => (a.traits.repository.remote = "https://x-access-token:ghp_secret@github.com/acme/app.git"), /remote/],
  ["a Repo-owned path a module ships", (/** @type {any} */ a) => a.repoOwned.push(WORKFLOW), /WORKFLOW\.md/],
  ["a Repo-owned path outside the repository", (/** @type {any} */ a) => a.repoOwned.push("../elsewhere.md"), /elsewhere/],
]) {
  test(`answers with ${label} are refused and nothing is written`, (t) => {
    const sb = sandbox(t);
    const a = structuredClone(answers());
    /** @type {Function} */ (mutate)(a);
    const r = sb.bootstrap(a);
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /** @type {RegExp} */ (mention));
    assert.doesNotMatch(r.output, /ghp_secret/);
    assert.equal(sb.exists(WORKFLOW), false);
    assert.equal(sb.exists(MANIFEST), false);
  });
}

test("an Update leaves the root map and coding standards byte-identical and offers their notes as suggestions", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.write(ROOT_MAP, "# Our map\n\n| Rule | What enforces it |\n| --- | --- |\n");
  sb.write(STANDARDS, "# Our standards\n\n- Ours.\n");
  sb.commitAll();
  const map = sb.read(ROOT_MAP);
  const standards = sb.read(STANDARDS);

  sb.newRevision("0.2.0");
  const changelog = path.join(sb.pkg, "CHANGELOG.md");
  const text = fs.readFileSync(changelog, "utf8").replace(
    "- Notes for revision 0.2.0.\n",
    "- Notes for revision 0.2.0.\n\n### Suggestions for your own files\n\n- Root map: add a row for the new check.\n",
  );
  fs.writeFileSync(changelog, text);

  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.read(ROOT_MAP), map);
  assert.deepEqual(sb.read(STANDARDS), standards);
  assert.deepEqual(sb.manifest().files[ROOT_MAP], { kind: "repo-owned", module: "core" });
  assert.deepEqual(sb.manifest().files[STANDARDS], { kind: "repo-owned", module: "core" });
  const after = r.stdout.slice(r.stdout.indexOf(`${WORKFLOW}: replaced`));
  assert.match(after, /Suggestions for your own files[^\n]*\n(.*\n)*- Root map: add a row for the new check\./);
  assert.equal(sb.git("status", "--porcelain", "--", ROOT_MAP, STANDARDS), "");
});

test("everything Metastack ships for a repository uses capability language, not a Harness's tool names", () => {
  const banned =
    /\b(?:Claude|Codex|Cursor|Copilot|Windsurf|Gemini CLI|Bash tool|Read tool|Edit tool|Write tool|Grep|Glob|TodoWrite|AskUserQuestion|WebFetch|WebSearch|subagent_type)\b|CLAUDE\.md|\.claude\/|\.cursor\//;
  const root = path.join(PACKAGE, "modules");
  for (const rel of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const file = path.join(root, rel);
    if (!fs.statSync(file).isFile()) continue;
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), banned, rel);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(PACKAGE, "references", "upstream-skills.md"), "utf8"), banned, "references/upstream-skills.md");
  const catalog = JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8"));
  for (const e of catalog.sources) for (const s of e.skills) assert.doesNotMatch(s.why, banned, `catalog.json: ${e.id}: ${s.name}`);
});

/** Bootstraps, then edits the recorded choices as an older revision might have left them. */
function storedChoices(/** @type {import("node:test").TestContext} */ t, /** @type {Record<string, string>} */ extra) {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  const m = sb.manifest();
  Object.assign(m.choices, extra);
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  sb.commitAll();
  return sb;
}

test("an Update drops a recorded choice no enabled module defines any more, and says so", (t) => {
  const sb = storedChoices(t, { "old-choice": "x" });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /old-choice/);
  assert.deepEqual(sb.manifest().choices, { "commit-approval": "maintainer", "merge-approval": "maintainer" });
});

test("an Update moves a recorded value a choice no longer offers to its default, and says so", (t) => {
  const sb = storedChoices(t, { "merge-approval": "robot" });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /merge-approval/);
  assert.match(r.stdout, /robot/);
  assert.equal(sb.manifest().choices["merge-approval"], "maintainer");
  assert.ok(sb.read(WORKFLOW).toString().includes(CHOICES["merge-approval"].values.maintainer));
});

test("trait spellings are trimmed and lowercased before the label is worked out, and recorded that way", (t) => {
  const sb = sandbox(t);
  const spelled = { ...TESTED_PACKAGE, language: " TypeScript", runtime: "Bun ", ui: { framework: "react", bundler: "Vite", components: "shadcn " } };
  const r = sb.bootstrap(answers({ packages: { ".": spelled } }));
  assert.equal(r.status, 0, r.output);
  const m = sb.manifest();
  assert.equal(m.environment, "Tested Environment");
  assert.deepEqual(m.traits.packages["."], TESTED_PACKAGE);
});
