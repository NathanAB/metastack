// Switching an opt-in metastack Module on through the interview's answers, and
// the section a module adds to the workflow guide. Driven through the real Installer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, WORKFLOW, answers, fingerprint, guideFor, sandbox } from "./helpers.mjs";

const CREATE = ".metastack/worktree-create.mjs";
const TEARDOWN = ".metastack/worktree-teardown.mjs";
const IGNORE = ".worktrees/.gitignore";
const WORKTREE_FILES = [CREATE, TEARDOWN, IGNORE];
const CHOICES = { "commit-approval": "maintainer", "merge-approval": "maintainer" };
const CORE_GUIDE = fs.readFileSync(path.join(PACKAGE, "modules", "core", "files", WORKFLOW));
const SECTION = fs.readFileSync(path.join(PACKAGE, "modules", "worktree", "workflow.md"), "utf8");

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

for (const missing of ["defaultBranch", "installCommand"]) {
  test(`the worktree module refuses answers with no ${missing}, and writes nothing`, (t) => {
    const sb = sandbox(t);
    const repo = { defaultBranch: "main", installCommand: "npm ci" };
    delete (/** @type {Record<string, unknown>} */ (repo))[missing];
    const r = sb.bootstrap(withWorktree(repo));
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, new RegExp(`worktree.*${missing}`));
    assert.equal(sb.exists(MANIFEST), false);
    assert.equal(sb.exists(CREATE), false);
  });
}

test("a default branch that isn't a plain branch name is refused", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withWorktree({ defaultBranch: "main; rm -rf ~", installCommand: null }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /defaultBranch/);
});

test("a module this revision doesn't ship is refused", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap({ ...answers(), modules: ["teleport"] });
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /^metastack: there is no metastack Module "teleport"/m);
  assert.equal(sb.exists(MANIFEST), false);
});

test("a later run with answers turns the module on and replaces the guide", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();
  const r = sb.bootstrap(withWorktree());
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core", "worktree"]);
  assert.ok(sb.exists(CREATE));
  assert.deepEqual(sb.read(WORKFLOW), guideWithWorktree());
  assert.match(r.output, /docs\/agents\/WORKFLOW\.md: replaced/);
});

test("an Update with no answers keeps the module on", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withWorktree()).status, 0);
  sb.commitAll();
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core", "worktree"]);
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("turning a module off is refused, and nothing changes", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withWorktree()).status, 0);
  sb.commitAll();
  const r = sb.bootstrap({ ...withWorktree(), modules: [] });
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /worktree/);
  assert.equal(sb.git("status", "--porcelain"), "");
});
