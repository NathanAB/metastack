// The Hook Dispatcher as git starts it: real repositories and worktrees in temp
// folders, a Hook Folder the machine-wide git config names, and real commits,
// pushes and `git worktree add`. A check or hook leaves its trace in a log
// outside the repository, so the order things ran in can be read back.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { MANIFEST, PACKAGE, sandbox, wireMachine } from "./helpers.mjs";
import { dispatch } from "../skills/metastack/scripts/hook.mjs";
import { HAND_OVER, writeHookFolder } from "../skills/metastack/scripts/layout.mjs";

const HOOK = path.join(PACKAGE, "scripts", "hook.mjs");

/**
 * A repository with one commit on a machine whose git runs the Hook Folder.
 * @param {import("node:test").TestContext} t
 */
function setup(t) {
  const sb = sandbox(t, { install: false });
  const hooks = wireMachine(sb);
  const log = path.join(sb.root, "log");
  sb.env.LOG = log;
  let n = 0;
  /** @param {string} cwd @param {string[]} args @param {{ env?: Record<string, string | undefined>, input?: string }} [o] */
  const git = (cwd, args, { env = sb.env, input } = {}) => {
    // The timeout turns a hook that starts itself without end into a failure instead of a hung run.
    const r = spawnSync("git", args, { cwd, env, input, encoding: "utf8", timeout: 60_000 });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return {
    ...sb,
    hooks,
    git,
    /** Runs the dispatcher as a Hook Folder script would. @param {string} cwd @param {string[]} args */
    hook: (cwd, args) => {
      const r = spawnSync(process.execPath, [HOOK, ...args], { cwd, env: sb.env, encoding: "utf8", timeout: 60_000 });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    /** Writes an executable shell script. @param {string} file @param {string} body */
    script: (file, body) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    },
    /** Writes a schema 2 Manifest. @param {Record<string, object[]>} checks @param {string[]} [modules] */
    manifest: (checks, modules = ["core"]) => sb.write(MANIFEST, JSON.stringify({ schema: 2, modules, checks }, null, 2) + "\n"),
    /** Changes a file and commits it. @param {string} [cwd] @param {Record<string, string | undefined>} [env] */
    commit: (cwd = sb.repo, env = sb.env) => {
      n += 1;
      fs.writeFileSync(path.join(cwd, `change-${n}.txt`), "x\n");
      git(cwd, ["add", "-A"]);
      return git(cwd, ["commit", "-q", "-m", `change ${n}`], { env });
    },
    log: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : ""),
    clear: () => fs.rmSync(log, { force: true }),
    commits: (cwd = sb.repo) => Number(git(cwd, ["rev-list", "--count", "HEAD"]).stdout),
  };
}

/** @param {string} stderr the lines Metastack itself printed */
const said = (stderr) => stderr.split("\n").filter((l) => l.startsWith("metastack: "));

test("a repository Metastack never set up commits as before, and its own hook still runs", (t) => {
  const s = setup(t);
  s.script(path.join(s.repo, ".git", "hooks", "pre-commit"), 'echo own >> "$LOG"');

  const r = s.commit();

  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "own\n");
  assert.equal(r.stderr, "");
});

test("a hooks folder the repository's own git settings name is the one passed through to", (t) => {
  const s = setup(t);
  s.git(s.repo, ["config", "core.hooksPath", ".husky/_"]);
  s.script(path.join(s.repo, ".husky", "_", "pre-commit"), 'echo husky >> "$LOG"; exit 7');
  s.script(path.join(s.repo, ".git", "hooks", "pre-commit"), 'echo dot-git >> "$LOG"');

  const r = s.hook(s.repo, ["pre-commit"]);

  assert.equal(r.status, 7);
  assert.equal(s.log(), "husky\n");
});

test("the checks of a commit run in order from the repository's root, and the first to fail refuses it with its fix", (t) => {
  const s = setup(t);
  s.script(path.join(s.repo, ".git", "hooks", "pre-commit"), 'echo own >> "$LOG"');
  const one = { name: "format", run: 'echo "one $METASTACK_HOOK $(pwd)" >> "$LOG"' };
  const three = { name: "types", run: 'echo three >> "$LOG"' };
  s.manifest({ "pre-commit": [one, { name: "lint", run: 'echo two >> "$LOG"; echo "src/a.js: unused variable" >&2; exit 1', fix: "Run npm run lint:fix, stage the result, and commit again." }, three] });

  let r = s.commit();
  assert.notEqual(r.status, 0);
  assert.equal(s.log(), `one pre-commit ${s.repo}\ntwo\n`);
  assert.match(r.stderr, /src\/a\.js: unused variable\nmetastack: commit refused by the lint check\. Run npm run lint:fix, stage the result, and commit again\.\n/);
  assert.equal(s.commits(), 1);

  s.manifest({ "pre-commit": [one, { name: "lint", run: "exit 1" }, three] });
  r = s.commit();
  assert.deepEqual(said(r.stderr), ["metastack: commit refused by the lint check. Fix what it names above, stage the fix, and commit again."]);

  s.clear();
  s.manifest({ "pre-commit": [one, three] });
  r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), `one pre-commit ${s.repo}\nthree\nown\n`);
  assert.equal(s.commits(), 2);
});

test("a check gets git's own arguments, and a hook with no checks named runs none", (t) => {
  const s = setup(t);
  s.manifest({ "commit-msg": [{ name: "message", run: 'echo "$0: $(cat "$1")" >> "$LOG"' }] });

  const r = s.commit();

  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "commit-msg: change 1\n");
});

test("a passing check then the repository's own failing hook refuses the commit with that hook's status", (t) => {
  const s = setup(t);
  s.manifest({ "pre-commit": [{ name: "lint", run: 'echo check >> "$LOG"' }] });
  s.script(path.join(s.repo, ".git", "hooks", "pre-commit"), 'echo own >> "$LOG"; echo "own hook says no" >&2; exit 3');

  const r = s.commit();

  assert.notEqual(r.status, 0);
  assert.equal(s.log(), "check\nown\n");
  assert.match(r.stderr, /own hook says no/);
  assert.deepEqual(said(r.stderr), []);
  assert.equal(s.commits(), 1);
  assert.equal(s.hook(s.repo, ["pre-commit"]).status, 3);
});

test("a linked worktree on a branch that has the settings file runs its checks with no step taken in it", (t) => {
  const s = setup(t);
  s.manifest({ "pre-commit": [{ name: "lint", run: 'echo "check $(pwd)" >> "$LOG"; test ! -e forbidden.txt' }] });
  s.commit();
  const wt = path.join(s.root, "wt");
  assert.equal(s.git(s.repo, ["worktree", "add", "-q", wt, "-b", "feature"]).status, 0);
  s.clear();

  let r = s.commit(wt);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), `check ${wt}\n`);

  fs.writeFileSync(path.join(wt, "forbidden.txt"), "x\n");
  r = s.commit(wt);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /metastack: commit refused by the lint check\./);
});

test("a worktree on a branch older than the settings file commits, and says once that its checks aren't running", (t) => {
  const s = setup(t);
  s.git(s.repo, ["branch", "old"]);
  s.manifest({ "pre-commit": [{ name: "lint", run: 'echo check >> "$LOG"; exit 1' }] });
  s.git(s.repo, ["add", "-A"]);
  s.git(s.repo, ["commit", "-q", "--no-verify", "-m", "set up"]);
  const wt = path.join(s.root, "wt");
  s.git(s.repo, ["worktree", "add", "-q", wt, "old"]);

  const r = s.commit(wt);

  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "");
  assert.deepEqual(said(r.stderr), ["metastack: this branch is older than this repository's Metastack setup, so its commit checks aren't running. Rebase onto main to get them."]);
  assert.equal(s.commits(wt), 2);
});

test("a branch still on the 0.1.0 layout runs the commit hook it carries, once", (t) => {
  const s = setup(t);
  s.write(MANIFEST, JSON.stringify({ schema: 1, revision: "0.1.0", modules: ["core", "commit-gate"], files: {} }));
  s.script(path.join(s.repo, ".githooks", "pre-commit"), 'echo carried >> "$LOG"; test ! -e forbidden.txt');

  let r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "carried\n");

  // 0.1.0 pointed the repository's own git settings at the same folder: still one run.
  s.clear();
  s.git(s.repo, ["config", "core.hooksPath", ".githooks"]);
  r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "carried\n");
  s.git(s.repo, ["config", "--unset", "core.hooksPath"]);

  s.write("forbidden.txt", "x\n");
  r = s.commit();
  assert.notEqual(r.status, 0);
  assert.equal(s.commits(), 3);
});

test("a 0.1.0 repository with a hook runner leaves the carried hook to the runner, which already calls it", (t) => {
  const s = setup(t);
  s.write(MANIFEST, JSON.stringify({ schema: 1, revision: "0.1.0", modules: ["core", "commit-gate"], traits: { repository: { hookRunner: "husky" } }, files: {} }));
  s.script(path.join(s.repo, ".githooks", "pre-commit"), 'echo carried >> "$LOG"');
  s.script(path.join(s.repo, ".husky", "_", "pre-commit"), 'echo runner >> "$LOG"; .githooks/pre-commit');
  s.git(s.repo, ["config", "core.hooksPath", ".husky/_"]);

  let r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "runner\ncarried\n");

  // A checkout where the runner's install step never ran, so git has no setting for it: the carried hook still runs, once.
  s.clear();
  fs.rmSync(path.join(s.repo, ".husky"), { recursive: true });
  s.git(s.repo, ["config", "--unset", "core.hooksPath"]);
  r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "carried\n");
});

test("a checkout whose git settings still point at the old hooks folder gets its checks through the file that hands over, once", (t) => {
  const s = setup(t);
  s.manifest({ "pre-commit": [{ name: "lint", run: 'echo check >> "$LOG"; test ! -e forbidden.txt' }] });
  s.script(path.join(s.repo, ".githooks", "pre-commit"), HAND_OVER.replace(/^#!\/bin\/sh\n/, ""));
  s.git(s.repo, ["config", "core.hooksPath", ".githooks"]);

  let r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "check\n");

  s.clear();
  s.write("forbidden.txt", "x\n");
  r = s.commit();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /commit refused by the lint check/);

  // With the setting gone git runs the Hook Folder itself, and the file is never reached: still one run.
  fs.rmSync(path.join(s.repo, "forbidden.txt"));
  s.clear();
  s.git(s.repo, ["config", "--unset", "core.hooksPath"]);
  r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "check\n");
});

test("on a machine without Metastack, the file that hands over runs the checks its folder still holds, and says so when there are none", (t) => {
  const s = setup(t);
  s.manifest({ "pre-commit": [{ name: "lint", run: ".githooks/pre-commit.d/lint" }] });
  s.script(path.join(s.repo, ".githooks", "pre-commit"), HAND_OVER.replace(/^#!\/bin\/sh\n/, ""));
  s.script(path.join(s.repo, ".githooks", "pre-commit.d", "lint"), 'echo check >> "$LOG"; test ! -e forbidden.txt');
  s.git(s.repo, ["config", "core.hooksPath", ".githooks"]);
  const without = { ...s.env, METASTACK_HOME: path.join(s.repo, "..", "no-metastack") };

  let r = s.commit(s.repo, without);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "check\n", "the folder's own check ran");
  assert.doesNotMatch(r.stderr, /isn't set up/);

  s.clear();
  s.write("forbidden.txt", "x\n");
  r = s.commit(s.repo, without);
  assert.notEqual(r.status, 0, "and it still refuses");

  fs.rmSync(path.join(s.repo, "forbidden.txt"));
  fs.rmSync(path.join(s.repo, ".githooks", "pre-commit.d"), { recursive: true });
  r = s.commit(s.repo, without);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Metastack isn't set up on this machine, so this repository's checks didn't run\. Install it: npx skills add NathanAB\/metastack -g/);
});

test("a hooks folder doctor moved out of git's setting still runs, after the checks, and a hand-over in it doesn't run them twice", (t) => {
  const s = setup(t);
  s.manifest({ "pre-commit": [{ name: "lint", run: 'echo check >> "$LOG"' }] });
  s.script(path.join(s.repo, ".githooks", "pre-commit"), HAND_OVER.replace(/^#!\/bin\/sh\n/, ""));
  s.script(path.join(s.repo, ".githooks", "commit-msg"), 'echo own-commit-msg >> "$LOG"');
  s.git(s.repo, ["config", "metastack.hooksPath", ".githooks"]);

  const r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "check\nown-commit-msg\n");
});

test("a commit that a repository's own hook makes in another repository still gets that repository's checks", (t) => {
  const s = setup(t);
  // The other repository: its git settings still point at the old folder, where the hand-over is, and its check refuses.
  const other = path.join(s.root, "other");
  fs.mkdirSync(other);
  s.git(other, ["init", "-q", "-b", "main"]);
  fs.mkdirSync(path.join(other, ".metastack"));
  fs.writeFileSync(path.join(other, MANIFEST), JSON.stringify({ schema: 2, modules: ["core"], checks: { "pre-commit": [{ name: "never", run: 'echo other-check >> "$LOG"; exit 1' }] } }));
  s.script(path.join(other, ".githooks", "pre-commit"), HAND_OVER.replace(/^#!\/bin\/sh\n/, ""));
  s.git(other, ["config", "core.hooksPath", ".githooks"]);
  s.script(path.join(s.repo, ".git", "hooks", "post-commit"), `cd ${JSON.stringify(other)} && unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE GIT_PREFIX && git add -A && git commit -q -m nested; echo "nested=$?" >> "$LOG"`);

  const r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "other-check\nnested=1\n");
});

test("a push hands the repository's own hook git's arguments and its list of refs, after any check that read them too", (t) => {
  const s = setup(t);
  const origin = path.join(s.root, "origin.git");
  s.git(s.root, ["init", "-q", "--bare", origin]);
  s.git(s.repo, ["remote", "add", "origin", origin]);
  s.script(path.join(s.repo, ".git", "hooks", "pre-push"), 'echo "own $1 $2" >> "$LOG"; cat >> "$LOG"');
  const refs = /^refs\/heads\/main [0-9a-f]{40} refs\/heads\/main [0-9a-f]{40}\n$/;

  let r = s.git(s.repo, ["push", "-q", "origin", "main"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(s.log(), new RegExp(`^own origin ${origin}\n`));
  assert.match(s.log().split("\n").slice(1).join("\n"), refs);

  s.manifest({ "pre-push": [{ name: "branch", run: 'echo "check $1" >> "$LOG"; cat >> "$LOG"' }] });
  s.commit();
  s.clear();
  r = s.git(s.repo, ["push", "-q", "origin", "main"]);
  assert.equal(r.status, 0, r.stderr);
  const lines = s.log().split("\n");
  assert.deepEqual([lines[0], lines[2]], ["check origin", `own origin ${origin}`]);
  assert.match(lines[1] + "\n", refs);
  assert.equal(lines[3], lines[1]);

  s.manifest({ "pre-push": [{ name: "branch", run: "exit 1" }] });
  s.commit();
  s.clear();
  r = s.git(s.repo, ["push", "-q", "origin", "main"]);
  assert.notEqual(r.status, 0);
  assert.deepEqual(said(r.stderr), ["metastack: push refused by the branch check. Fix what it names above and try again."]);
  assert.equal(s.log(), "");
});

test("a repository whose own hook is a Hook Folder script doesn't start it again", (t) => {
  const s = setup(t);
  // The check gives up after a few runs, so a dispatcher that did start itself again would stop instead of filling the machine with processes.
  s.manifest({ "pre-commit": [{ name: "lint", run: 'echo check >> "$LOG"; test "$(wc -l < "$LOG")" -lt 6' }] });
  const own = path.join(s.repo, ".git", "hooks", "pre-commit");

  s.git(s.repo, ["config", "core.hooksPath", s.hooks]);
  let r = s.commit();
  assert.equal(r.status, 0, r.stderr);
  s.git(s.repo, ["config", "--unset", "core.hooksPath"]);

  fs.symlinkSync(path.join(s.hooks, "pre-commit"), own);
  r = s.commit();
  assert.equal(r.status, 0, r.stderr);

  fs.rmSync(own);
  fs.copyFileSync(path.join(s.hooks, "pre-commit"), own);
  r = s.commit();
  assert.equal(r.status, 0, r.stderr);

  assert.equal(s.log(), "check\ncheck\ncheck\n");
  assert.equal(s.commits(), 4);
});

test("a hook of the repository's own that runs git still gets its checks on that inner commit", (t) => {
  const s = setup(t);
  s.manifest({ "pre-commit": [{ name: "lint", run: 'echo check >> "$LOG"' }] });
  s.commit();
  s.clear();
  // The inner commit goes to a second repository, as a hook that keeps a changelog or a mirror would.
  const inner = path.join(s.root, "inner");
  s.git(s.root, ["init", "-q", "-b", "main", inner]);
  fs.mkdirSync(path.dirname(path.join(inner, MANIFEST)));
  fs.copyFileSync(path.join(s.repo, MANIFEST), path.join(inner, MANIFEST));
  s.script(path.join(inner, ".git", "hooks", "pre-commit"), 'echo inner-own >> "$LOG"');
  s.script(path.join(s.repo, ".git", "hooks", "pre-commit"), `echo own >> "$LOG"; unset GIT_INDEX_FILE GIT_DIR; cd ${inner} && git add -A && git commit -q -m inner`);

  const r = s.commit();

  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "check\nown\ncheck\ninner-own\n");
});

test("a settings file that can't be read refuses a commit and names the problem, and lets other hooks carry on", (t) => {
  const s = setup(t);
  s.script(path.join(s.repo, ".git", "hooks", "post-checkout"), 'echo own >> "$LOG"');
  const refused = (/** @type {string} */ content) => {
    s.write(MANIFEST, content);
    const r = s.commit();
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
    assert.equal(said(r.stderr).length, 1, r.stderr);
    return said(r.stderr)[0];
  };

  assert.match(refused("{ not json"), /^metastack: commit refused: \.metastack\/manifest\.json is not valid JSON: .+\. This repository's commit checks can't run until that is fixed\.$/);
  assert.match(refused('{ "schema": 2, "checks": { "pre-commit": "npm test" } }'), /commit refused: \.metastack\/manifest\.json has a "checks\.pre-commit" that isn't a list of \{ "name", "run", "fix" \}\./);
  assert.match(refused('{ "schema": 2, "checks": { "pre-push": [{ "name": "branch" }] } }'), /has a "checks\.pre-push" that isn't a list/);
  assert.match(refused('{ "schema": 2, "checks": ["npm test"] }'), /has a "checks" that isn't a list of checks for each hook\./);
  assert.match(refused('{ "schema": 3 }'), /has schema 3, and this copy of Metastack reads schema 1 and 2: ask your agent to update Metastack\./);
  assert.equal(s.commits(), 1);

  s.write(MANIFEST, "{ not json");
  const r = s.hook(s.repo, ["post-checkout", "a", "b", "1"]);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /^metastack: \.metastack\/manifest\.json is not valid JSON: .+, so this repository's checks didn't run for post-checkout\.\n$/);
  assert.equal(s.log(), "own\n");
});

test("a check on a hook that runs after the fact reports its failure and the repository's own hook still runs", (t) => {
  const s = setup(t);
  s.manifest({ "post-merge": [{ name: "install", run: "exit 1", fix: "Run npm ci." }, { name: "never", run: 'echo never >> "$LOG"' }] });
  s.script(path.join(s.repo, ".git", "hooks", "post-merge"), 'echo own >> "$LOG"');

  const r = s.hook(s.repo, ["post-merge", "0"]);

  assert.equal(r.status, 1);
  assert.equal(r.stderr, "metastack: the install check failed in post-merge. Run npm ci.\n");
  assert.equal(s.log(), "own\n");
});

test("a new linked worktree is set up from git's own hook when the repository turned that on", (t) => {
  const s = setup(t);
  // A copy of the scripts with a stand-in for the setup script, which belongs to the worktree module's own tests.
  const pkg = path.join(s.root, "pkg");
  fs.mkdirSync(path.join(pkg, "scripts"), { recursive: true });
  for (const f of ["hook.mjs", "layout.mjs"]) fs.copyFileSync(path.join(PACKAGE, "scripts", f), path.join(pkg, "scripts", f));
  fs.writeFileSync(
    path.join(pkg, "scripts", "worktree.mjs"),
    'import fs from "node:fs";\nfs.appendFileSync(process.env.LOG, `${process.argv.slice(2).join(" ")} in ${process.cwd()}\\n`);\nconsole.log("setting up");\nprocess.exit(9);\n',
  );
  writeHookFolder(s.hooks, { node: process.execPath, pkg });
  s.git(s.repo, ["branch", "old"]);
  s.manifest({}, ["core", "worktree"]);
  s.commit();
  const wt = (/** @type {string} */ name) => path.join(s.root, name);

  let r = s.git(s.repo, ["worktree", "add", "-q", wt("new"), "-b", "feature"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), `setup --from-hook in ${wt("new")}\n`);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /setting up/);

  // A branch cut before the repository was set up reads the default branch's settings.
  s.clear();
  r = s.git(s.repo, ["worktree", "add", "-q", wt("older"), "old"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), `setup --from-hook in ${wt("older")}\n`);

  // Switching branches in a worktree that already exists is no new worktree, and neither is the first checkout.
  s.clear();
  s.git(wt("new"), ["checkout", "-q", "-b", "another"]);
  s.git(s.repo, ["checkout", "-q", "-b", "third"]);
  assert.equal(s.log(), "");

  s.manifest({}, ["core"]);
  s.commit();
  r = s.git(s.repo, ["worktree", "add", "-q", wt("off"), "-b", "off"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(s.log(), "");
});

test("a bare repository's own hook still runs, and a folder outside any repository is left alone", (t) => {
  const s = setup(t);
  const bare = path.join(s.root, "bare.git");
  s.git(s.root, ["init", "-q", "--bare", bare]);
  s.script(path.join(bare, "hooks", "pre-push"), 'echo "own $1" >> "$LOG"; exit 5');

  assert.equal(s.hook(bare, ["pre-push", "origin"]).status, 5);
  assert.equal(s.log(), "own origin\n");

  const outside = s.hook(path.join(s.root, "tmp"), ["pre-commit"]);
  assert.deepEqual([outside.status, outside.stderr], [0, ""]);
  assert.equal(dispatch({ name: "pre-commit", cwd: path.join(s.root, "tmp"), env: s.env }), 0);
});
