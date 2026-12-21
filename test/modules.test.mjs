// A Metastack Module through the real Installer, with the worktree module as
// the example: switched on at bootstrap or later, kept by a run with no
// answers, and switched off. A module is a name in the Manifest and rows in
// --rules: the Installer writes no file for one.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, answers, sandbox } from "./helpers.mjs";

const MODULE = path.join(PACKAGE, "modules", "worktree");
const DEF = JSON.parse(fs.readFileSync(path.join(MODULE, "module.json"), "utf8"));
const ROWS = fs.readFileSync(path.join(MODULE, "rules.md"), "utf8").trimEnd().split("\n");

/** @param {{ defaultBranch?: string, installCommand?: string | null }} [repo] */
const withWorktree = (repo = { defaultBranch: "main", installCommand: "bun install --frozen-lockfile" }) =>
  answers({
    modules: ["worktree"],
    repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, ...repo },
  });

test("turning a module on records it and the traits it reads, and writes no file but the Manifest", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withWorktree({ defaultBranch: "trunk", installCommand: null }));
  assert.equal(r.status, 0, r.output);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core", "worktree"]);
  assert.equal(m.traits.repository.defaultBranch, "trunk");
  assert.equal(m.traits.repository.installCommand, null);
  assert.match(r.stdout, /^Modules turned on: worktree\. Set each one up with its guide\.md/m);
  assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), `?? ${MANIFEST}\n`);
});

test("a module is refused when the answers lack a trait it needs, and nothing is written", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withWorktree({ installCommand: "npm ci" }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /worktree.*defaultBranch/);
  assert.equal(sb.exists(MANIFEST), false);
});

test("a module the package doesn't ship is refused, naming the ones on offer", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(answers({ modules: ["worktrees"] }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /there is no module named "worktrees"; the modules on offer are .*worktree/);
  assert.equal(sb.exists(MANIFEST), false);
});

test("a later run with answers turns the module on, says so, and --rules gains its rows", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();
  for (const row of ROWS) assert.ok(!sb.install(["--rules"]).stdout.includes(row));
  const r = sb.bootstrap(withWorktree());
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /^Modules turned on: worktree\. Set each one up with its guide\.md, then rebuild the table in AGENTS\.md from --rules\.$/m);
  const rules = sb.install(["--rules"]);
  assert.equal(rules.status, 0, rules.output);
  for (const row of ROWS) assert.ok(rules.stdout.includes(row), row);
  assert.deepEqual(sb.manifest().modules, ["core", "worktree"]);
});

test("a run with no answers keeps the module on", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withWorktree()).status, 0);
  sb.commitAll();
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.doesNotMatch(r.stdout, /turned on/);
  assert.deepEqual(sb.manifest().modules, ["core", "worktree"]);
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("turning a module off takes it out of the Manifest and names what it left, removing nothing", (t) => {
  const sb = sandbox(t);
  const on = { ...withWorktree(), modules: ["worktree", "quality-gate"], commands: { "quality-gate": "bun run check" }, repoOwned: ["AGENTS.md", "knip.json"] };
  sb.write("knip.json", "{}\n");
  sb.write("package.json", JSON.stringify({ scripts: { check: "tsc", knip: "knip" }, devDependencies: { knip: "^5.0.0" } }, null, 2) + "\n");
  sb.commitAll("the gate's files");
  assert.equal(sb.bootstrap(on).status, 0);
  assert.equal(sb.manifest().files["knip.json"], "quality-gate");
  sb.commitAll();

  const r = sb.bootstrap({ ...withWorktree(), modules: [], repoOwned: ["AGENTS.md"] });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core"]);
  assert.deepEqual(sb.manifest().files, { "AGENTS.md": "core" });
  assert.equal(sb.manifest().commands, undefined);
  assert.ok(sb.exists("knip.json"), "a file that is the maintainer's is never removed");
  assert.match(r.stdout, /^Leftovers of modules turned off\. Remove each one the module added, then commit; \.metastack\/manifest\.json no longer lists them:$/m);
  assert.match(r.stdout, /^ {2}knip\.json: a file that is yours, from module "quality-gate"$/m);
  assert.match(r.stdout, /^ {2}package\.json: .*as module "quality-gate" adds them; remove each one it added here$/m);
  if (DEF.leftover) assert.ok(r.stdout.includes(`  ${DEF.leftover}`), "the module's own note on what it leaves");
});
