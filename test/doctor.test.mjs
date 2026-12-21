// `metastack doctor` over real git repositories in a sandbox: what it calls
// wrong, what it only notes, and the one thing --fix changes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkRepository, doctor, findRepositories } from "../skills/metastack/scripts/doctor.mjs";
import { MANIFEST, SCHEMA, writeMachineRecord } from "../skills/metastack/scripts/layout.mjs";
import { sandboxRoot, wireMachine } from "./helpers.mjs";

/**
 * A sandbox with a Hook Folder and one repository holding a first commit.
 * @param {import("node:test").TestContext} t
 */
function setup(t) {
  const sb = sandboxRoot(t);
  wireMachine(sb);
  const env = /** @type {NodeJS.ProcessEnv} */ (sb.env);
  const repo = path.join(sb.root, "code", "app");
  fs.mkdirSync(repo, { recursive: true });
  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
  const write = (/** @type {string} */ rel, /** @type {string} */ text, dir = repo) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const commit = (/** @type {string} */ msg) => (git("add", "-A"), git("commit", "-q", "--no-verify", "-m", msg));
  git("init", "-q", "-b", "main");
  write("README.md", "# app\n");
  commit("initial");
  const manifest = (schema = SCHEMA) => write(MANIFEST, JSON.stringify({ schema, revision: "0.2.0", modules: ["core"] }) + "\n");
  const texts = (/** @type {{ fix?: boolean }} */ { fix = false } = {}) => checkRepository(repo, { env, fix });
  return { ...sb, env, repo, git, write, commit, manifest, texts };
}

const wrongs = (/** @type {{ level: string, text: string }[]} */ findings) => findings.filter((f) => f.level === "wrong").map((f) => f.text);

test("a repository that was never set up is noted, not wrong", (t) => {
  const s = setup(t);
  const found = s.texts();
  assert.deepEqual(wrongs(found), []);
  assert.match(found[0].text, /not set up with Metastack/);
});

test("a repository set up in the current layout has nothing to report", (t) => {
  const s = setup(t);
  s.manifest();
  s.commit("set up");
  assert.deepEqual(s.texts(), []);
});

test("the layout of 0.1.0 is wrong, and names the fix", (t) => {
  const s = setup(t);
  s.manifest(1);
  s.commit("old layout");
  assert.match(wrongs(s.texts())[0], /layout of Metastack 0\.1\.0.*set up Metastack here again/s);
});

test("files the old layout left behind are named", (t) => {
  const s = setup(t);
  s.manifest();
  s.write("docs/agents/workflow.md", "# Workflow guide\n\nMetastack manages this file.\n");
  s.write(".metastack/worktree-create.mjs", "// old\n");
  s.write(".agents/skills/metastack/SKILL.md", "# old copy\n");
  s.commit("leftovers");
  const text = wrongs(s.texts()).join("\n");
  assert.match(text, /docs\/agents\/workflow\.md, \.metastack\/worktree-create\.mjs, \.agents\/skills\/metastack\/SKILL\.md/);
});

test("a workflow guide the repository wrote itself is not taken for a leftover", (t) => {
  const s = setup(t);
  s.manifest();
  s.write("docs/agents/workflow.md", "# How we work\n");
  s.commit("own guide");
  assert.deepEqual(wrongs(s.texts()), []);
});

test("a repository's own copy of a skill the machine has is wrong", (t) => {
  const s = setup(t);
  writeMachineRecord({ skills: { installed: ["poteto-mode", "ask-matt"] } }, s.env);
  s.manifest();
  s.write(".agents/skills/poteto-mode/SKILL.md", "# poteto\n");
  s.write(".agents/skills/our-own/SKILL.md", "# ours\n");
  s.commit("skills");
  const found = wrongs(s.texts());
  assert.equal(found.length, 1);
  assert.match(found[0], /\.agents\/skills\/ holds its own copy of 1 skill this machine already has \(poteto-mode\)/);
});

test("a hooks folder no checkout has is wrong, and --fix removes the setting", (t) => {
  const s = setup(t);
  s.git("config", "core.hooksPath", ".githooks");
  assert.match(wrongs(s.texts())[0], /run hooks from \.githooks, a folder no checkout of this repository has.*doctor --fix/s);

  const fixed = s.texts({ fix: true });
  assert.deepEqual(wrongs(fixed), []);
  assert.match(fixed.map((f) => f.text).join("\n"), /fixed: removed the git setting/);
  assert.throws(() => s.git("config", "--local", "--get", "core.hooksPath"));
});

test("a hooks folder only some checkouts have is noted with the count, and --fix leaves it", (t) => {
  const s = setup(t);
  s.git("branch", "old");
  s.write(".githooks/pre-commit", "#!/bin/sh\n");
  s.commit("hooks");
  s.git("config", "core.hooksPath", ".githooks");
  s.git("worktree", "add", "-q", path.join(s.root, "wt-old"), "old");

  const found = s.texts({ fix: true });
  assert.deepEqual(wrongs(found), []);
  assert.match(found.map((f) => f.text).join("\n"), /1 of 2 checkouts lack \.githooks/);
  assert.equal(s.git("config", "--local", "--get", "core.hooksPath").trim(), ".githooks");
});

test("worktrees on branches older than the setup are counted", (t) => {
  const s = setup(t);
  s.git("branch", "old");
  s.manifest();
  s.commit("set up");
  s.git("worktree", "add", "-q", path.join(s.root, "wt-old"), "old");
  s.git("worktree", "add", "-q", "-b", "new", path.join(s.root, "wt-new"), "main");
  assert.match(s.texts().map((f) => f.text).join("\n"), /1 of 3 checkouts are on branches older than this repository's Metastack setup/);
});

test("findRepositories takes a repository, searches a plain folder, and reports a worktree under its main checkout", (t) => {
  const s = setup(t);
  const other = path.join(s.root, "code", "nested", "lib");
  fs.mkdirSync(other, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: other, env: s.env });
  const wt = path.join(s.root, "elsewhere", "wt");
  s.git("worktree", "add", "-q", "-b", "side", wt);

  assert.deepEqual(findRepositories([path.join(s.root, "code")], s.env), [s.repo, other].sort());
  assert.deepEqual(findRepositories([wt], s.env).map((p) => fs.realpathSync(p)), [fs.realpathSync(s.repo)]);
  assert.throws(() => findRepositories([path.join(s.root, "nope")], s.env), /doesn't exist/);
});

test("doctor prints the machine, then each repository, and exits 1 when something is wrong", (t) => {
  const s = setup(t);
  s.manifest(1);
  s.commit("old layout");
  /** @type {string[]} */ const lines = [];
  const code = doctor({ folders: [path.join(s.root, "code")], fix: false, env: s.env, cwd: s.root, log: (l) => lines.push(l) });
  const text = lines.join("\n");
  assert.equal(code, 1);
  assert.match(text, /^This machine:/);
  assert.match(text, new RegExp(`\\n${s.repo.replaceAll("/", "\\/")}:\\n  wrong  `));
  assert.match(text, /things are wrong\. Each line above marked "wrong" ends with its fix\./);
});

test("run from a worktree, doctor judges that worktree's files, so a branch that fixes the layout checks clean", (t) => {
  const s = setup(t);
  s.manifest(1);
  s.commit("old layout");
  const wt = path.join(s.root, "wt-fix");
  s.git("worktree", "add", "-q", "-b", "fix", wt);
  s.write(MANIFEST, JSON.stringify({ schema: SCHEMA, revision: "0.2.0", modules: ["core"] }) + "\n", wt);

  /** @type {string[]} */ const lines = [];
  doctor({ folders: [], fix: false, env: s.env, cwd: wt, log: (l) => lines.push(l) });
  const text = lines.join("\n");
  assert.match(text, /, as the worktree .*wt-fix has it:/);
  assert.doesNotMatch(text, /layout of Metastack 0\.1\.0/);
  // From the main checkout, the same repository still shows the old layout.
  assert.match(wrongs(checkRepository(s.repo, { env: s.env, fix: false })).join("\n"), /layout of Metastack 0\.1\.0/);
});

test("a set-up checkout whose own git settings name a hooks folder is wrong, and --fix moves the setting aside so git runs the machine's hooks", (t) => {
  const s = setup(t);
  s.manifest();
  s.write(".githooks/pre-commit", "#!/bin/sh\n");
  s.commit("set up");
  s.git("config", "core.hooksPath", ".githooks");
  assert.match(wrongs(s.texts())[0], /this repository's own git settings point 1 of its 1 checkout at the hooks in \.githooks, so git doesn't run Metastack's hooks there.*doctor --fix.*keeps the hooks in \.githooks running after Metastack's/s);

  const fixed = s.texts({ fix: true });
  assert.deepEqual(wrongs(fixed), []);
  assert.match(fixed.map((f) => f.text).join("\n"), /fixed: git now runs Metastack's hooks in the checkout this repository's own settings pointed at \.githooks\. The hooks in \.githooks still run, after Metastack's: the setting is kept as metastack\.hooksPath\./);
  assert.throws(() => s.git("config", "--local", "--get", "core.hooksPath"));
  assert.equal(s.git("config", "--local", "--get", "metastack.hooksPath").trim(), ".githooks");
  assert.deepEqual(s.texts(), []);
});

test("--fix changes nothing on a machine where git isn't using Metastack's hooks: the setting is all that runs the checks there", (t) => {
  const s = setup(t);
  s.manifest();
  s.write(".githooks/pre-commit", "#!/bin/sh\n");
  s.commit("set up");
  s.git("config", "core.hooksPath", ".githooks");
  s.git("config", "--global", "--unset", "core.hooksPath");

  const fixed = wrongs(s.texts({ fix: true }));
  assert.match(fixed[0], /Nothing was changed, since git on this machine isn't using Metastack's hooks\. Fix: metastack setup, then metastack doctor --fix/);
  assert.equal(s.git("config", "--local", "--get", "core.hooksPath").trim(), ".githooks");
});

test("a set-up worktree pointed at a hooks folder it doesn't have is fixed too, and each setting is kept in the scope it was in", (t) => {
  const s = setup(t);
  // The main checkout, never set up, keeps its own hooks in a folder its branch has.
  s.write("hooks/pre-commit", "#!/bin/sh\n");
  s.commit("own hooks");
  s.git("config", "core.hooksPath", "hooks");
  s.git("config", "extensions.worktreeConfig", "true");
  const wt = path.join(s.root, "wt");
  s.git("worktree", "add", "-q", "-b", "setup", wt);
  const inWt = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: wt, env: s.env, encoding: "utf8" });
  s.write(MANIFEST, JSON.stringify({ schema: SCHEMA, revision: "0.2.0", modules: ["core"] }) + "\n", wt);
  inWt("config", "--worktree", "core.hooksPath", ".husky/_");

  assert.match(wrongs(s.texts())[0], /point 1 of its 2 checkouts at the hooks in \.husky\/_/);
  assert.doesNotMatch(wrongs(s.texts())[0], /shared by all/, "this setting is the worktree's alone");
  assert.deepEqual(wrongs(s.texts({ fix: true })), []);
  assert.equal(inWt("config", "--worktree", "--get", "metastack.hooksPath").trim(), ".husky/_");
  // With its own setting moved, the worktree fell through to the shared one, which keeps git off the machine's hooks
  // just the same. That one moves too, and the main checkout's hooks go on running from the folder it names.
  assert.equal(s.git("config", "--local", "--get", "metastack.hooksPath").trim(), "hooks");
  assert.throws(() => s.git("config", "--get", "--local", "core.hooksPath"));
  assert.throws(() => inWt("config", "--get", "--worktree", "core.hooksPath"));
  assert.deepEqual(wrongs(s.texts()), []);
});

test("a repository never set up keeps its own hooks folder setting, with or without --fix", (t) => {
  const s = setup(t);
  s.write(".husky/_/pre-commit", "#!/bin/sh\n");
  s.commit("husky");
  s.git("config", "core.hooksPath", ".husky/_");
  assert.deepEqual(wrongs(s.texts({ fix: true })), []);
  assert.equal(s.git("config", "--local", "--get", "core.hooksPath").trim(), ".husky/_");
});

test("a setting every checkout shares says so before the fix: it changes more checkouts than the ones it names", (t) => {
  const s = setup(t);
  s.write(".husky/_/pre-commit", "#!/bin/sh\n");
  s.commit("husky");
  s.git("config", "core.hooksPath", ".husky/_");
  const wt = path.join(s.root, "wt");
  s.git("worktree", "add", "-q", "-b", "setup", wt);
  s.write(MANIFEST, JSON.stringify({ schema: SCHEMA, revision: "0.2.0", modules: ["core"] }) + "\n", wt);
  assert.match(wrongs(s.texts())[0], /point 1 of its 2 checkouts at the hooks in \.husky\/_.*The setting is shared by all 2 checkouts, so the fix changes it for all of them: each then runs Metastack's hooks first and the hooks in \.husky\/_ after, as before\./s);
});
