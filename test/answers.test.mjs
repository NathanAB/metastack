// What the Installer records from the Bootstrap Skill's interview: traits, a
// module's choices, the checks each git hook runs, the Tested Environment label
// and the Repo-owned Files.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, ROOT_MAP, STANDARDS, TESTED_PACKAGE, answers, sandbox } from "./helpers.mjs";

/** Answers that turn the Closed Design System on: the one module with a choice of its own, visual-restraint. */
const withDesignSystem = (/** @type {Record<string, string>} */ choices = {}) => ({ ...answers({ modules: ["design-system"], choices }), commands: { "design-system": "bun run check" } });
const json = (/** @type {unknown} */ v) => JSON.stringify(v, null, 2) + "\n";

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

test("a module's choice left out is recorded at its default, and the choices of a module that is off aren't recorded", (t) => {
  const on = sandbox(t);
  assert.equal(on.bootstrap(withDesignSystem()).status, 0);
  assert.deepEqual(on.manifest().choices, { "visual-restraint": "off" });
  const off = sandbox(t);
  assert.equal(off.bootstrap().status, 0);
  assert.deepEqual(off.manifest().choices, {});
});

test("new answers on a later run change a choice; a run without answers keeps it", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withDesignSystem()).status, 0);
  sb.commitAll();

  const r = sb.bootstrap(withDesignSystem({ "visual-restraint": "on" }));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().choices, { "visual-restraint": "on" });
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
  assert.equal(sb.exists(MANIFEST), false);
});

for (const [label, mutate, mention] of [
  ["an unknown choice", (/** @type {any} */ a) => (a.choices = { "visual-restrain": "on" }), /visual-restrain"; the choices are visual-restraint/],
  ["a choice of a module that is off", (/** @type {any} */ a) => Object.assign(a, { modules: [], commands: {}, choices: { "visual-restraint": "on" } }), /no choice named "visual-restraint" for the options turned on/],
  ["a value a choice doesn't offer", (/** @type {any} */ a) => (a.choices = { "visual-restraint": "loud" }), /loud/],
  ["no packages", (/** @type {any} */ a) => (a.traits.packages = {}), /packages/],
  ["a package with no language", (/** @type {any} */ a) => delete a.traits.packages["."].language, /language/],
  ["a remote carrying credentials", (/** @type {any} */ a) => (a.traits.repository.remote = "https://x-access-token:ghp_secret@github.com/acme/app.git"), /remote/],
  ["the Manifest as a Repo-owned path", (/** @type {any} */ a) => a.repoOwned.push(MANIFEST), /manifest\.json can't be one of your own files/],
  ["a Repo-owned path outside the repository", (/** @type {any} */ a) => a.repoOwned.push("../elsewhere.md"), /elsewhere/],
  ["checks for something that isn't a git hook", (/** @type {any} */ a) => (a.checks = { "pre-comit": [{ name: "x", run: "true" }] }), /"pre-comit", which isn't a git hook Metastack runs/],
  ["checks that aren't a list for each hook", (/** @type {any} */ a) => (a.checks = { "pre-commit": { name: "x", run: "true" } }), /checks\["pre-commit"\] in the answers must be a list/],
  ["a check whose name isn't lowercase letters, digits and dashes", (/** @type {any} */ a) => (a.checks = { "pre-commit": [{ name: "Lint It", run: "true" }] }), /needs a name of lowercase letters, digits and "-".*"Lint It"/],
  ["two checks of one hook with the same name", (/** @type {any} */ a) => (a.checks = { "pre-commit": [{ name: "lint", run: "true" }, { name: "lint", run: "false" }] }), /names "lint" twice/],
  ["a check with no command", (/** @type {any} */ a) => (a.checks = { "pre-commit": [{ name: "lint", run: " " }] }), /\("lint"\) needs run/],
  ["a check with an empty fix", (/** @type {any} */ a) => (a.checks = { "pre-commit": [{ name: "lint", run: "true", fix: "" }] }), /\("lint"\) has an empty fix/],
  ["a check with a key the hooks don't read", (/** @type {any} */ a) => (a.checks = { "pre-commit": [{ name: "lint", run: "true", timeout: 5 }] }), /may hold only name, run and fix; it also holds timeout/],
  ["the commit check of a guardrail that is off", (/** @type {any} */ a) => (a.checks = { "pre-commit": [{ name: "commit-gate", run: "true" }] }), /"commit-gate" under pre-commit, the commit check of a guardrail that isn't turned on/],
]) {
  test(`answers with ${label} are refused and nothing is written`, (t) => {
    const sb = sandbox(t);
    const a = structuredClone(withDesignSystem());
    /** @type {Function} */ (mutate)(a);
    const r = sb.bootstrap(a);
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /** @type {RegExp} */ (mention));
    assert.doesNotMatch(r.output, /ghp_secret/);
    assert.equal(sb.exists(MANIFEST), false);
  });
}

// --- The checks each git hook runs ---------------------------------------------

const GATE = { name: "commit-gate", run: "bun run check:staged", fix: "Run `bun run format`, stage the fix, and commit again." };

test("the answers' checks are recorded for the hooks to read, each hook's in the order given", (t) => {
  const sb = sandbox(t);
  const checks = { "pre-push": [{ name: "tests", run: "bun test" }], "pre-commit": [{ name: "zz-first", run: "true" }, GATE] };
  const r = sb.bootstrap(answers({ modules: ["commit-gate"], checks }));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().checks, checks);
  assert.deepEqual(Object.keys(sb.manifest().checks), ["pre-commit", "pre-push"], "hooks are written in name order, so the same checks give the same bytes");
  assert.deepEqual(sb.manifest().checks["pre-commit"].map((/** @type {{ name: string }} */ c) => c.name), ["zz-first", "commit-gate"]);
  assert.doesNotMatch(r.stdout, /no commit check yet/);
});

test("a run without answers keeps the recorded checks; answers that give checks replace them all", (t) => {
  const sb = sandbox(t);
  const first = { "pre-commit": [GATE], "pre-push": [{ name: "tests", run: "bun test" }] };
  assert.equal(sb.bootstrap(answers({ modules: ["commit-gate"], checks: first })).status, 0);
  sb.commitAll();
  assert.equal(sb.install().status, 0);
  assert.deepEqual(sb.manifest().checks, first);
  assert.equal(sb.git("status", "--porcelain"), "");

  const kept = sb.bootstrap(answers({ modules: ["commit-gate"] }));
  assert.equal(kept.status, 0, `answers that say nothing about checks keep them too: ${kept.output}`);
  assert.deepEqual(sb.manifest().checks, first);

  const next = { "pre-commit": [{ ...GATE, run: "bun run check:staged --quiet" }] };
  assert.equal(sb.bootstrap(answers({ modules: ["commit-gate"], checks: next })).status, 0);
  assert.deepEqual(sb.manifest().checks, next);
  sb.commitAll();
  assert.equal(sb.bootstrap(answers({ modules: ["commit-gate"], checks: {} })).status, 0);
  assert.equal(sb.manifest().checks, undefined, "an empty list of checks takes every check out");
});

test("a commit guardrail with no check of its own name has no commit check yet, and --rules leaves it out", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(answers({ modules: ["commit-gate", "secret-safety"], repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, envSecrets: [".env"] }, checks: { "pre-commit": [{ name: "lint", run: "true" }, { name: "secret-safety", run: "true" }] } }));
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /^Guardrails with no commit check yet: Commit gate$/m);
  assert.match(r.stdout, /^Guardrails with no proof yet: Secret safety$/m);

  const rules = sb.install(["--rules"]);
  assert.equal(rules.status, 0, rules.output);
  assert.doesNotMatch(rules.stdout, /^\| A commit's staged files pass/m);
  assert.match(rules.stdout, /^Not enforced, no commit check recorded: Commit gate\./m);
  assert.match(rules.stdout, /^Not enforced, no proof recorded: Secret safety\./m);
});

test("turning a commit guardrail off takes its check out of the Manifest and says so; other checks stay", (t) => {
  const sb = sandbox(t);
  const other = { name: "lint", run: "true" };
  assert.equal(sb.bootstrap(answers({ modules: ["commit-gate"], checks: { "pre-commit": [other, GATE] } })).status, 0);
  sb.commitAll();
  const r = sb.bootstrap(answers({ modules: [] }));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().checks, { "pre-commit": [other] });
  assert.match(r.stdout, /^Commit checks taken out of \.metastack\/manifest\.json, since their guardrail is turned off: commit-gate$/m);
});

test("a Manifest whose checks were edited into a shape the hooks can't read stops the run and names the file", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(answers({ checks: { "pre-commit": [{ name: "lint", run: "true" }] } })).status, 0);
  sb.write(MANIFEST, json({ ...sb.manifest(), checks: { "pre-commit": [{ name: "lint" }] } }));
  sb.commitAll();
  const r = sb.install();
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /checks\["pre-commit"\]\[0\] in \.metastack\/manifest\.json \("lint"\) needs run/);
});

test("a run from a newer copy leaves the root map and coding standards byte-identical and offers their notes as suggestions", (t) => {
  const sb = sandbox(t, { copy: true });
  assert.equal(sb.bootstrap().status, 0);
  sb.write(ROOT_MAP, "# Our map\n\n| Rule | What enforces it |\n| --- | --- |\n");
  sb.write(STANDARDS, "# Our standards\n\n- Ours.\n");
  sb.commitAll();
  const map = sb.read(ROOT_MAP);
  const standards = sb.read(STANDARDS);

  sb.newRevision("9.0.0", "- Notes for revision 9.0.0.\n\n### Suggestions for your own files\n\n- Root map: add a row for the new check.");

  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.read(ROOT_MAP), map);
  assert.deepEqual(sb.read(STANDARDS), standards);
  assert.deepEqual(sb.manifest().files, { [ROOT_MAP]: "core", [STANDARDS]: "core" });
  const after = r.stdout.slice(r.stdout.indexOf("Metastack 9.0.0 applied."));
  assert.match(after, /Suggestions for your own files[^\n]*\n(.*\n)*- Root map: add a row for the new check\./);
  assert.equal(sb.git("status", "--porcelain", "--", ROOT_MAP, STANDARDS), "");
});

test("everything Metastack ships for a repository uses capability language, not a Harness's tool names", () => {
  const banned =
    /\b(?:Claude|Codex|Cursor|Copilot|Windsurf|Gemini CLI|Bash tool|Read tool|Edit tool|Write tool|Grep|Glob|TodoWrite|AskUserQuestion|WebFetch|WebSearch|subagent_type)\b|CLAUDE\.md|\.claude\/|\.cursor\//;
  const root = path.join(PACKAGE, "modules");
  for (const rel of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const file = path.join(root, rel);
    // The worktree guide has to say where each Harness puts the worktrees it makes.
    if (!fs.statSync(file).isFile() || rel === path.join("worktree", "guide.md")) continue;
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), banned, rel);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(PACKAGE, "references", "setup-skills.md"), "utf8"), banned, "references/setup-skills.md");
  const catalog = JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8"));
  for (const e of catalog.sources) for (const s of e.skills) assert.doesNotMatch(s.why, banned, `catalog.json: ${e.id}: ${s.name}`);
});

/** Bootstraps with the Closed Design System on, then edits the recorded choices as an older revision might have left them. */
function storedChoices(/** @type {import("node:test").TestContext} */ t, /** @type {Record<string, string>} */ extra) {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withDesignSystem()).status, 0);
  const m = sb.manifest();
  Object.assign(m.choices, extra);
  sb.write(MANIFEST, json(m));
  sb.commitAll();
  return sb;
}

test("a run drops a recorded choice no enabled module defines any more, and says so", (t) => {
  const sb = storedChoices(t, { "old-choice": "x" });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /old-choice/);
  assert.deepEqual(sb.manifest().choices, { "visual-restraint": "off" });
});

test("a run moves a recorded value a choice no longer offers to its default, and says so", (t) => {
  const sb = storedChoices(t, { "visual-restraint": "loud" });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /visual-restraint/);
  assert.match(r.stdout, /loud/);
  assert.equal(sb.manifest().choices["visual-restraint"], "off");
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
