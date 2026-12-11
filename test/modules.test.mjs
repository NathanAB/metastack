// The worktree module through the real Installer: switched on at bootstrap or
// later, switched off, and the section it adds to the workflow guide.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { MANIFEST, PACKAGE, WORKFLOW, answers, fingerprint, guideFor, sandbox } from "./helpers.mjs";

const CREATE = ".metastack/worktree-create.mjs";
const FRESH = ".metastack/worktree-fresh.mjs";
const TEARDOWN = ".metastack/worktree-teardown.mjs";
const IGNORE = ".worktrees/.gitignore";
const WORKTREE_FILES = [CREATE, FRESH, TEARDOWN, IGNORE];
const CHOICES = { "commit-approval": "maintainer", "merge-approval": "maintainer" };
const CORE_GUIDE = fs.readFileSync(path.join(PACKAGE, "modules", "core", "files", WORKFLOW));
const SECTION = fs.readFileSync(path.join(PACKAGE, "modules", "worktree", "workflow.md"), "utf8");
const ROWS = fs.readFileSync(path.join(PACKAGE, "modules", "worktree", "rules.md"), "utf8").trimEnd().split("\n");

/** @param {{ defaultBranch?: string, installCommand?: string | null }} [repo] */
const withWorktree = (repo = { defaultBranch: "main", installCommand: "bun install --frozen-lockfile" }) =>
  answers({
    modules: ["worktree"],
    repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, ...repo },
  });

/** The guide with the worktree section where core's marker is. */
const guideWithWorktree = () =>
  guideFor(Buffer.from(CORE_GUIDE.toString().replace("{{metastack:sections}}\n\n", SECTION.trimEnd() + "\n\n")), CHOICES);

test("turning the worktree module on writes its scripts and adds its section to the guide", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withWorktree());
  assert.equal(r.status, 0, r.output);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core", "worktree"]);
  for (const p of WORKTREE_FILES) {
    assert.deepEqual(sb.read(p), fs.readFileSync(path.join(PACKAGE, "modules", "worktree", "files", p)), p);
    assert.deepEqual(m.files[p], { kind: "managed", module: "worktree", fingerprint: fingerprint(sb.read(p)) });
  }
  assert.deepEqual(sb.read(WORKFLOW), guideWithWorktree());
  assert.match(sb.read(WORKFLOW).toString(), /^## Work in a worktree$/m);
  assert.match(r.stdout, /^Modules turned on: worktree\. Set each one up with its guide\.md/m);
});

test("with the module off, there are no worktree scripts and no worktree section", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  assert.deepEqual(sb.manifest().modules, ["core"]);
  for (const p of WORKTREE_FILES) assert.equal(sb.exists(p), false, p);
  assert.doesNotMatch(sb.read(WORKFLOW).toString(), /worktree|metastack:sections/i);
});

test("the worktree scripts are the same bytes in every repository", (t) => {
  const a = sandbox(t);
  const b = sandbox(t);
  assert.equal(a.bootstrap(withWorktree({ defaultBranch: "main", installCommand: "bun install --frozen-lockfile" })).status, 0);
  assert.equal(b.bootstrap(withWorktree({ defaultBranch: "trunk", installCommand: null })).status, 0);
  for (const p of WORKTREE_FILES) assert.deepEqual(a.read(p), b.read(p), p);
  assert.equal(b.manifest().traits.repository.defaultBranch, "trunk");
  assert.equal(b.manifest().traits.repository.installCommand, null);
});

test("the worktree module refuses answers with no defaultBranch, and writes nothing", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withWorktree({ installCommand: "npm ci" }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /worktree.*defaultBranch/);
  assert.equal(sb.exists(MANIFEST), false);
  assert.equal(sb.exists(CREATE), false);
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
  assert.ok(sb.exists(CREATE));
  assert.deepEqual(sb.read(WORKFLOW), guideWithWorktree());
  assert.match(r.output, /docs\/agents\/workflow\.md: replaced/);
});

test("an Update with no answers keeps the module on", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withWorktree()).status, 0);
  sb.commitAll();
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.doesNotMatch(r.stdout, /turned on/);
  assert.deepEqual(sb.manifest().modules, ["core", "worktree"]);
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("turning the worktree module off removes its files and section, and says existing worktrees stay", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withWorktree({ defaultBranch: "main", installCommand: null })).status, 0);
  sb.commitAll();
  const create = spawnSync(process.execPath, [CREATE, "feat"], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  assert.equal(create.status, 0, create.stdout + create.stderr);

  const r = sb.bootstrap({ ...withWorktree(), modules: [] });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core"]);
  for (const p of WORKTREE_FILES) {
    assert.equal(sb.exists(p), false, p);
    assert.equal(sb.manifest().files[p], undefined, p);
  }
  assert.deepEqual(sb.read(WORKFLOW), guideFor(CORE_GUIDE, CHOICES));
  assert.match(r.stdout, /^Leftovers of modules turned off/m);
  assert.match(r.stdout, /^ {2}\.worktrees\/: existing worktrees stay/m);
  const leftovers = r.stdout.split("Leftovers of modules turned off")[1].split("\n\n")[0];
  const managed = Object.entries(sb.manifest().files).filter(([, e]) => e.kind === "managed").map(([p]) => p);
  assert.ok(managed.includes(WORKFLOW));
  for (const p of managed) assert.ok(!leftovers.includes(`  ${p}:`), `Leftovers name the Managed File ${p}:\n${leftovers}`);
  assert.equal(sb.git("-C", ".worktrees/feat", "branch", "--show-current").trim(), "feat");
});
