// The worktree commands, run as an agent or a git hook runs them: real git
// repositories in temp folders, with a bare "origin" and a second clone
// standing in for the forge where branches get merged. The script runs from
// this checkout, as it does from the one copy on a machine; a repository holds
// only its Manifest.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { MANIFEST, PACKAGE, sandbox, wireMachine } from "./helpers.mjs";
import { SETUP_LOG, SETUP_STATUS } from "../skills/metastack/scripts/worktree.mjs";

const execFileAsync = promisify(execFile);
const CONCURRENCY = Math.max(2, Math.min(4, os.availableParallelism()));

const SCRIPT = path.join(PACKAGE, "scripts", "worktree.mjs");
// Stands in for a locked install: it leaves a marker in the folder it runs in.
const INSTALL = "mkdir -p node_modules && printf 'ran\\n' >> node_modules/.installed";
const SECRET = "sk-live-0123456789abcdefSENTINEL";
// git refuses to clone a submodule from a local path unless told to: https://git-scm.com/docs/git-config#Documentation/git-config.txt-protocolallow
const LOCAL_SUBMODULES = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "protocol.file.allow", GIT_CONFIG_VALUE_0: "always" };

/**
 * Runs a command and resolves with its exit status and output, so tests in a concurrent block run side by side.
 * @param {string} cmd @param {string[]} args @param {{ cwd: string, env: NodeJS.ProcessEnv }} opts
 * @returns {Promise<{ status: number | null, output: string }>}
 */
function runAsync(cmd, args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (output += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (output += d));
    child.on("error", (err) => resolve({ status: null, output: output + err.message }));
    child.on("close", (status) => resolve({ status, output }));
  });
}

/**
 * A bootstrapped repository with the worktree module on, pushed to a bare origin,
 * plus `other`, a second clone to merge branches in as a forge would.
 * @param {import("node:test").TestContext} t
 * @param {{ installCommand?: string | null, rebuildable?: string[], remote?: boolean, modules?: string[], files?: Record<string, string>, env?: Record<string, string> }} [opts]
 */
async function setup(t, { installCommand = INSTALL, rebuildable, remote = true, modules = ["core", "worktree"], files = {}, env = {} } = {}) {
  const sb = sandbox(t, { install: false });
  Object.assign(sb.env, env);
  const origin = path.join(sb.root, "origin.git");
  const other = path.join(sb.root, "other");
  /** @param {string} dir @param {string[]} args */
  const gitIn = async (dir, ...args) => (await execFileAsync("git", args, { cwd: dir, env: sb.env, encoding: "utf8" })).stdout.trim();
  const commitIn = async (/** @type {string} */ dir, /** @type {string} */ file, content = `${file}\n`) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content);
    await gitIn(dir, "add", file);
    await gitIn(dir, "commit", "-q", "-m", `add ${file}`);
  };

  sb.write(".gitignore", ["node_modules/", ".env", ".env.local", "*.log", ".claude/", ""].join("\n"));
  sb.write(".env.example", "API_KEY=\n");
  sb.write("apps/web/index.js", "export {};\n");
  for (const [rel, text] of Object.entries(files)) sb.write(rel, text);
  const repository = { defaultBranch: "main", installCommand, ...(rebuildable && { rebuildable }) };
  sb.write(MANIFEST, JSON.stringify({ schema: 2, revision: "test", modules, traits: { repository, packages: {} } }, null, 2) + "\n");
  await gitIn(sb.repo, "add", "-A");
  await gitIn(sb.repo, "commit", "-q", "-m", "set Metastack up");
  if (remote) {
    await execFileAsync("git", ["init", "-q", "--bare", "-b", "main", origin], { env: sb.env });
    await gitIn(sb.repo, "remote", "add", "origin", origin);
    await gitIn(sb.repo, "push", "-q", "-u", "origin", "main");
    await execFileAsync("git", ["clone", "-q", origin, other], { env: sb.env });
  }

  const wt = (/** @type {string} */ name) => path.join(sb.repo, ".worktrees", name);
  return {
    sb,
    other,
    wt,
    gitIn,
    /** @param {string[]} args @param {string} [cwd] @param {NodeJS.ProcessEnv} [env] */
    run: (args, cwd = sb.repo, env = sb.env) => runAsync(process.execPath, [SCRIPT, ...args], { cwd, env }),
    commitIn,
    /** Pushes a new commit to origin's main from the second clone, and returns it. */
    upstream: async (/** @type {string} */ file) => {
      await commitIn(other, file);
      await gitIn(other, "push", "-q", "origin", "main");
      return gitIn(other, "rev-parse", "HEAD");
    },
    /** A worktree made the way a coding agent makes one: plain `git worktree add`, with no setup. */
    agentWorktree: async (/** @type {string} */ dir, /** @type {string} */ branch, base = "main") => {
      await gitIn(sb.repo, "worktree", "add", "-q", "-b", branch, dir, base);
      return dir;
    },
    /** How the background install of the worktree at `dir` stands, or null before it starts. */
    status: (/** @type {string} */ dir) => {
      const file = path.join(execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: dir, env: sb.env, encoding: "utf8" }).trim(), SETUP_STATUS);
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        return null;
      }
    },
    /** Merges origin/<branch> into main in the second clone and pushes, as a forge's merge button does. */
    mergeOnForge: async (/** @type {string} */ branch, /** @type {"merge" | "squash"} */ how) => {
      await gitIn(other, "pull", "-q", "--ff-only", "origin", "main");
      await gitIn(other, "fetch", "-q", "origin", branch);
      if (how === "merge") await gitIn(other, "merge", "-q", "--no-ff", "-m", `Merge ${branch}`, `origin/${branch}`);
      else {
        await gitIn(other, "merge", "-q", "--squash", `origin/${branch}`);
        await gitIn(other, "commit", "-q", "-m", `${branch} (squashed)`);
      }
      await gitIn(other, "push", "-q", "origin", "main");
    },
  };
}

/** Waits until `read` returns something, and returns it. @template T @param {() => T} read @param {number} [ms] @returns {Promise<NonNullable<T>>} */
async function until(read, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(50);
  }
}

/** Every path under `dir` (skipping .git), split into symlinks and regular files. @param {string} dir */
function walk(dir) {
  /** @type {{ links: string[], files: string[] }} */
  const out = { links: [], files: [] };
  for (const rel of fs.readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (rel === ".git" || rel.startsWith(".git" + path.sep)) continue;
    const st = fs.lstatSync(path.join(dir, rel));
    if (st.isSymbolicLink()) out.links.push(rel.split(path.sep).join("/"));
    else if (st.isFile()) out.files.push(rel.split(path.sep).join("/"));
  }
  return out;
}

/**
 * One worktree per case its name says, with origin/main moved on past every merge. Those made by
 * create are in .worktrees/ with the install's node_modules and a link to the main checkout's .env;
 * "agent" and "elsewhere" are made by plain git, as coding agents make theirs, inside and outside the repository.
 * @param {import("node:test").TestContext} t
 */
async function fleet(t) {
  const f = await setup(t);
  f.sb.write(".env", `API_KEY=${SECRET}\n`);
  const agent = path.join(f.sb.repo, ".claude", "worktrees", "agent");
  const elsewhere = path.join(f.sb.root, "agents", "repo", "elsewhere");
  const merged = ["merged", "squash", "squash-edited", "dirty", "untracked", "ignored", "inuse", "inuse-deep", "locked"];
  for (const name of [...merged, "unmerged"]) {
    const r = await f.run(["create", name]);
    assert.equal(r.status, 0, r.output);
  }
  await f.agentWorktree(agent, "agent");
  assert.equal((await f.run(["setup"], agent)).status, 0);
  assert.ok(fs.lstatSync(path.join(agent, ".env")).isSymbolicLink(), "setup linked the env file into it");
  assert.ok(fs.existsSync(path.join(agent, "node_modules", ".installed")));
  await f.agentWorktree(elsewhere, "elsewhere");
  /** @type {Record<string, string>} */
  const dirs = { agent, elsewhere };
  for (const name of [...merged, "unmerged", "agent", "elsewhere"]) {
    const dir = dirs[name] ?? f.wt(name);
    await f.commitIn(dir, `deep/${name}.txt`);
    await f.gitIn(dir, "push", "-q", "origin", name);
  }
  await f.commitIn(f.wt("squash"), "squash-2.txt");
  await f.gitIn(f.wt("squash"), "push", "-q", "origin", "squash");
  for (const name of [...merged, "agent", "elsewhere"]) await f.mergeOnForge(name, name.startsWith("squash") ? "squash" : "merge");
  // The default branch edits the squashed file again: merging the branch into it would now conflict.
  await f.commitIn(f.other, "deep/squash-edited.txt", "rewritten on the default branch\n");
  await f.commitIn(f.other, "later.txt");
  await f.gitIn(f.other, "push", "-q", "origin", "main");

  fs.appendFileSync(path.join(f.wt("dirty"), "deep", "dirty.txt"), "an edit nobody committed\n");
  fs.mkdirSync(path.join(f.wt("untracked"), "src"));
  fs.writeFileSync(path.join(f.wt("untracked"), "src", "feature.ts"), "export const feature = 1;\n");
  fs.writeFileSync(path.join(f.wt("ignored"), ".env.local"), "LOCAL_ONLY=1\n");
  fs.writeFileSync(path.join(f.wt("ignored"), "debug.log"), "trace\n");
  await f.gitIn(f.sb.repo, "worktree", "lock", f.wt("locked"));
  for (const [name, dir] of [["inuse", "."], ["inuse-deep", "deep"]]) {
    const sitter = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: path.join(f.wt(name), dir), stdio: "ignore" });
    t.after(() => sitter.kill());
  }
  return { ...f, agent, elsewhere };
}

const KEPT = ["dirty", "untracked", "ignored", "unmerged", "inuse", "inuse-deep", "locked"];
const REMOVED = ["merged", "squash", "squash-edited"];

/**
 * A worktree "built" merged on the forge, holding the given ignored files (by default a note a person wrote in build/).
 * @param {import("node:test").TestContext} t @param {string[]} [rebuildable]
 * @param {Record<string, string>} [files] @param {string[]} [ignore] the ignore patterns, in .git/info/exclude
 * @param {Record<string, string>} [tracked] files committed to the default branch
 */
async function builtWorktree(t, rebuildable, files = { "build/NOTES.md": "notes a person wrote\n" }, ignore = ["build/"], tracked = {}) {
  const f = await setup(t, { rebuildable, files: tracked });
  fs.appendFileSync(path.join(f.sb.repo, ".git", "info", "exclude"), ignore.map((p) => `${p}\n`).join(""));
  assert.equal((await f.run(["create", "built"])).status, 0);
  await f.commitIn(f.wt("built"), "src/built.txt");
  await f.gitIn(f.wt("built"), "push", "-q", "origin", "built");
  await f.mergeOnForge("built", "merge");
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(f.wt("built"), rel)), { recursive: true });
    fs.writeFileSync(path.join(f.wt("built"), rel), text);
  }
  return f;
}

describe("worktree", { concurrency: CONCURRENCY }, () => {
  describe("clean on a mixed fleet", { concurrency: 1 }, () => {
    /** @type {Awaited<ReturnType<typeof fleet>>} */ let f;
    /** @type {(() => void)[]} */ const cleanups = [];
    /** @type {Awaited<ReturnType<typeof runAsync>> | null} */ let applied = null;

    before(async () => {
      const ctx = /** @type {any} */ ({ after: (/** @type {() => void} */ fn) => cleanups.push(fn) });
      f = await fleet(ctx);
    });

    after(() => {
      for (const fn of cleanups.reverse()) fn();
    });

    const ensureApplied = async () => {
      if (!applied) applied = await f.run(["clean", "--apply"]);
      return applied;
    };
    const esc = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    test("clean without --apply removes nothing and says what it would do and why", async () => {
      const before = f.sb.git("worktree", "list", "--porcelain");
      const r = await f.run(["clean"]);
      assert.equal(r.status, 0, r.output);
      assert.match(r.output, /^remove\s+\.worktrees\/merged\s.*merged into origin\/main/m);
      assert.match(r.output, /^remove\s+\.worktrees\/squash\s.*squash-merged into origin\/main/m);
      assert.match(r.output, /^remove\s+\.worktrees\/squash-edited\s.*squash-merged into origin\/main/m);
      assert.match(r.output, /^remove\s+\.claude\/worktrees\/agent\s.*merged into origin\/main/m);
      assert.match(r.output, new RegExp(`^remove\\s+${esc(f.elsewhere)}\\s.*merged into origin/main`, "m"));
      assert.match(r.output, /^keep\s+\.worktrees\/dirty\s.*uncommitted changes/m);
      assert.match(r.output, /^keep\s+\.worktrees\/untracked\s.*uncommitted changes/m);
      assert.match(r.output, /^keep\s+\.worktrees\/ignored\s.*won't make again: .*\.env\.local/m);
      assert.match(r.output, /^keep\s+\.worktrees\/ignored\s.*debug\.log/m);
      assert.match(r.output, /^keep\s+\.worktrees\/unmerged\s.*not merged into origin\/main/m);
      assert.match(r.output, /^keep\s+\.worktrees\/inuse\s.*in use/m);
      assert.match(r.output, /^keep\s+\.worktrees\/inuse-deep\s.*in use/m);
      assert.match(r.output, /^keep\s+\.worktrees\/locked\s.*locked/m);
      assert.match(r.output, /^Would remove 5 and keep 7\..*metastack worktree clean --apply/m);
      assert.equal(f.sb.git("worktree", "list", "--porcelain"), before);
      for (const name of [...KEPT, ...REMOVED]) {
        assert.ok(fs.existsSync(f.wt(name)), name);
        assert.notEqual(f.sb.git("branch", "--list", name), "", name);
      }
    });

    test("clean --apply removes clean merged and squash-merged worktrees and their branches", async () => {
      assert.ok(fs.lstatSync(path.join(f.wt("merged"), ".env")).isSymbolicLink());
      assert.ok(fs.existsSync(path.join(f.wt("merged"), "node_modules", ".installed")));
      const r = await ensureApplied();
      assert.equal(r.status, 0, r.output);
      const list = f.sb.git("worktree", "list", "--porcelain");
      for (const name of REMOVED) {
        assert.equal(fs.existsSync(f.wt(name)), false, name);
        assert.doesNotMatch(list, new RegExp(`/\\.worktrees/${name}\\n`), name);
        assert.equal(f.sb.git("branch", "--list", name), "", name);
      }
      assert.match(r.output, /^Removed 5, kept 7\.$/m);
      assert.equal(fs.readFileSync(path.join(f.sb.repo, ".env"), "utf8"), `API_KEY=${SECRET}\n`, "the main checkout's .env survives");
    });

    test("clean --apply removes a finished worktree a coding agent made, inside the repository or outside it", async () => {
      // Of 96 worktrees in one repository, 95 were in folders the agents chose, and a clean-up that looked only in .worktrees/ removed none.
      const r = await ensureApplied();
      assert.equal(r.status, 0, r.output);
      for (const [dir, branch] of [[f.agent, "agent"], [f.elsewhere, "elsewhere"]]) {
        assert.equal(fs.existsSync(dir), false, r.output);
        assert.equal(f.sb.git("branch", "--list", branch), "", branch);
      }
      assert.ok(fs.existsSync(path.join(f.sb.repo, ".git")), "the main checkout stays");
    });

    test("clean --apply keeps every worktree that holds work or is in use", async () => {
      const r = await ensureApplied();
      assert.equal(r.status, 0, r.output);
      for (const name of KEPT) {
        assert.ok(fs.existsSync(path.join(f.wt(name), "deep", `${name}.txt`)), name);
        assert.notEqual(f.sb.git("branch", "--list", name), "", name);
      }
      assert.match(fs.readFileSync(path.join(f.wt("dirty"), "deep", "dirty.txt"), "utf8"), /an edit nobody committed/);
      assert.ok(fs.existsSync(path.join(f.wt("untracked"), "src", "feature.ts")));
      assert.ok(fs.existsSync(path.join(f.wt("ignored"), ".env.local")));
      assert.ok(fs.existsSync(path.join(f.wt("ignored"), "debug.log")));
    });
  });

  test("create cuts a new branch from the up-to-date default branch and installs in it", async (t) => {
    const f = await setup(t);
    const upstream = await f.upstream("upstream.txt");
    assert.notEqual(f.sb.git("rev-parse", "main").trim(), upstream, "the local main is behind origin");

    const r = await f.run(["create", "feat"]);
    assert.equal(r.status, 0, r.output);
    const wt = f.wt("feat");
    assert.match(r.output, /\.worktrees\/feat/);
    assert.equal(await f.gitIn(wt, "branch", "--show-current"), "feat");
    assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), upstream);
    assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n");
    assert.equal(f.status(wt).state, "done");

    fs.writeFileSync(path.join(wt, "scratch.txt"), "work in progress\n");
    assert.equal(f.sb.git("status", "--porcelain", "--untracked-files=all"), "", "the main checkout sees nothing of the worktree");
    assert.equal(f.sb.git("ls-files", ".worktrees"), "", "and nothing was committed to hide it");
    assert.match(fs.readFileSync(path.join(f.sb.repo, ".git", "info", "exclude"), "utf8"), /^\.worktrees\/$/m);

    assert.equal((await f.run(["create", "second"])).status, 0);
    assert.equal(fs.readFileSync(path.join(f.sb.repo, ".git", "info", "exclude"), "utf8").match(/^\.worktrees\/$/gm)?.length, 1, "the line is added once");
  });

  test("create leaves git's exclude list alone when the repository already ignores .worktrees/", async (t) => {
    const f = await setup(t, { files: { ".worktrees/.gitignore": "*\n!.gitignore\n" } });
    const before = fs.readFileSync(path.join(f.sb.repo, ".git", "info", "exclude"), "utf8");
    assert.equal((await f.run(["create", "feat"])).status, 0);
    assert.equal(fs.readFileSync(path.join(f.sb.repo, ".git", "info", "exclude"), "utf8"), before);
    assert.equal(f.sb.git("status", "--porcelain", "--untracked-files=all"), "");
  });

  test("run from a worktree whose branch holds the settings, create and clean read them there when the main checkout has none", async (t) => {
    // A bootstrap that itself ran in a worktree: the main checkout gets .metastack/manifest.json only at the merge.
    const f = await setup(t);
    assert.equal((await f.run(["create", "setup"])).status, 0);
    const wt = f.wt("setup");
    fs.rmSync(path.join(f.sb.repo, ".metastack", "manifest.json"));

    const made = await f.run(["create", "second"], wt);
    assert.equal(made.status, 0, made.output);
    assert.equal(await f.gitIn(f.wt("second"), "branch", "--show-current"), "second");
    const cleaned = await f.run(["clean"], wt);
    assert.equal(cleaned.status, 0, cleaned.output);
    assert.match(cleaned.output, /^keep\s+\.worktrees\/setup\s.*you are running this from it/m);
  });

  test("a branch cut before the repository was set up gets its settings from the default branch", async (t) => {
    // The fix for a branch that lacks a file can't be a file on that branch: 55 of 92 worktrees in one repository predated the setup.
    const f = await setup(t);
    const first = f.sb.git("rev-list", "--max-parents=0", "HEAD").trim();
    const old = await f.agentWorktree(path.join(f.sb.root, "old"), "old", first);
    await f.commitIn(old, "old-work.txt");
    assert.equal(fs.existsSync(path.join(old, MANIFEST)), false);

    const r = await f.run(["setup"], old);
    assert.equal(r.status, 0, r.output);
    assert.equal(fs.readFileSync(path.join(old, "node_modules", ".installed"), "utf8"), "ran\n", "the install command came from the default branch");
    assert.match(r.output, /git rebase origin\/main/);
    const fresh = await f.run(["fresh", "--check"], old);
    assert.equal(fresh.status, 1, fresh.output);
    assert.equal((await f.run(["clean"], old)).status, 0);
  });

  test("a repository Metastack was never set up in is refused in plain words", async (t) => {
    const sb = sandbox(t, { install: false });
    for (const args of [["setup"], ["fresh"], ["create", "feat"], ["clean"]]) {
      const r = await runAsync(process.execPath, [SCRIPT, ...args], { cwd: sb.repo, env: sb.env });
      assert.equal(r.status, 1, r.output);
      assert.match(r.output, /^metastack: this repository has no \.metastack\/manifest\.json/);
    }
    const outside = await runAsync(process.execPath, [SCRIPT, "clean"], { cwd: sb.root, env: sb.env });
    assert.equal(outside.status, 1);
    assert.match(outside.output, /^metastack: run this inside a git repository/);
    const unknown = await runAsync(process.execPath, [SCRIPT, "teardown"], { cwd: sb.repo, env: sb.env });
    assert.equal(unknown.status, 1);
    assert.match(unknown.output, /^metastack: usage: metastack worktree/);
  });

  test("create again for the same name succeeds and keeps the work", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(["create", "feat"])).status, 0);
    const wt = f.wt("feat");
    await f.commitIn(wt, "work.txt");
    const head = await f.gitIn(wt, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(wt, "uncommitted.txt"), "not yet\n");
    await f.upstream("upstream.txt");

    const again = await f.run(["create", "feat"]);
    assert.equal(again.status, 0, again.output);
    assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), head);
    assert.equal(await f.gitIn(wt, "branch", "--show-current"), "feat");
    assert.equal(fs.readFileSync(path.join(wt, "uncommitted.txt"), "utf8"), "not yet\n");

    // The folder is gone but the branch remains: create brings the branch back as it was.
    fs.rmSync(path.join(wt, "uncommitted.txt"));
    await f.gitIn(f.sb.repo, "worktree", "remove", wt);
    const back = await f.run(["create", "feat"]);
    assert.equal(back.status, 0, back.output);
    assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), head);
  });

  test("create refuses a name that isn't a branch name", async (t) => {
    const f = await setup(t);
    for (const name of ["../escape", "-x", "", "a..b", "feat/", "has space", "@{-1}"]) {
      const r = await f.run(["create", name]);
      assert.equal(r.status, 1, `${name}: ${r.output}`);
    }
    assert.equal(fs.existsSync(path.join(f.sb.root, "escape")), false);
    assert.equal(fs.existsSync(path.join(f.sb.repo, ".worktrees")), false);
  });

  test("create puts feat/x in .worktrees/feat-x, and refuses feat-x once that folder holds feat/x", async (t) => {
    const f = await setup(t);
    const r = await f.run(["create", "feat/x"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /\.worktrees\/feat-x on branch feat\/x/);
    assert.equal(await f.gitIn(f.wt("feat-x"), "branch", "--show-current"), "feat/x");
    const clash = await f.run(["create", "feat-x"]);
    assert.equal(clash.status, 1, clash.output);
    assert.match(clash.output, /feat\/x/);
    assert.equal(await f.gitIn(f.wt("feat-x"), "branch", "--show-current"), "feat/x");
  });

  test("create brings back a worktree whose folder was deleted", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(["create", "feat"])).status, 0);
    await f.commitIn(f.wt("feat"), "work.txt");
    const head = await f.gitIn(f.wt("feat"), "rev-parse", "HEAD");
    fs.rmSync(f.wt("feat"), { recursive: true, force: true });
    const r = await f.run(["create", "feat"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(await f.gitIn(f.wt("feat"), "rev-parse", "HEAD"), head);
  });

  test("a recorded default branch that isn't a branch name is refused, and git runs nothing it carries", async (t) => {
    const f = await setup(t);
    const pwned = path.join(f.sb.root, "pwned");
    const m = f.sb.manifest();
    m.traits.repository.defaultBranch = `--upload-pack=touch ${pwned};git-upload-pack`;
    f.sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
    for (const args of [["create", "feat"], ["fresh"], ["clean"], ["setup"]]) {
      const r = await f.run(args);
      assert.equal(r.status, 1, r.output);
      assert.match(r.output, /isn't a branch name/);
    }
    const hooked = await f.run(["setup", "--from-hook"]);
    assert.equal(hooked.status, 0, "a hook never fails");
    assert.match(hooked.output, /^metastack: this worktree wasn't fully set up: .*isn't a branch name/);
    assert.equal(fs.existsSync(pwned), false);
    assert.equal(fs.existsSync(f.wt("feat")), false);
  });

  test("create links the local env files and never copies or prints a secret", async (t) => {
    const f = await setup(t);
    f.sb.write(".env", `API_KEY=${SECRET}\n`);
    f.sb.write("apps/web/.env.local", `TOKEN=${SECRET}\n`);
    const r = await f.run(["create", "feat"]);
    assert.equal(r.status, 0, r.output);
    assert.doesNotMatch(r.output, /SENTINEL/);

    const wt = f.wt("feat");
    const { links, files } = walk(wt);
    assert.deepEqual(links.sort(), [".env", "apps/web/.env.local"]);
    for (const link of links) {
      assert.equal(fs.realpathSync(path.join(wt, link)), fs.realpathSync(path.join(f.sb.repo, link)), link);
    }
    for (const file of files) {
      assert.doesNotMatch(fs.readFileSync(path.join(wt, file), "utf8"), /SENTINEL/, file);
    }
    assert.ok(files.includes(".env.example"), "a committed example stays a file of the branch");
    assert.equal(await f.gitIn(wt, "status", "--porcelain"), "", "the links are ignored in the worktree too");

    // A second worktree links to the main checkout's files, never to the first worktree's own.
    fs.rmSync(path.join(wt, ".env"));
    fs.writeFileSync(path.join(wt, ".env"), "API_KEY=only-in-this-worktree\n");
    assert.equal((await f.run(["create", "second"], wt)).status, 0);
    assert.equal(fs.realpathSync(path.join(f.wt("second"), ".env")), fs.realpathSync(path.join(f.sb.repo, ".env")));
  });

  test("with no local env files (a secret provider), create links nothing", async (t) => {
    const f = await setup(t);
    const r = await f.run(["create", "feat"]);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(walk(f.wt("feat")).links, []);
  });

  test("create with no install command still makes the worktree", async (t) => {
    const f = await setup(t, { installCommand: null });
    const r = await f.run(["create", "feat"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(await f.gitIn(f.wt("feat"), "branch", "--show-current"), "feat");
    assert.equal(fs.existsSync(path.join(f.wt("feat"), "node_modules")), false);
  });

  test("create says so and exits 1 when the install command fails", async (t) => {
    const f = await setup(t, { installCommand: "echo no lockfile >&2; exit 3" });
    const r = await f.run(["create", "feat"]);
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /^metastack: the install command `echo no lockfile >&2; exit 3` failed \(exit 3\)/m);
    assert.deepEqual({ state: f.status(f.wt("feat")).state, exitCode: f.status(f.wt("feat")).exitCode }, { state: "failed", exitCode: 3 });
  });

  describe("setup of a worktree a coding agent made", { concurrency: CONCURRENCY }, () => {
    test("from the hook, it fast-forwards a brand-new worktree cut from a stale local default branch, links env files and installs", async (t) => {
      // Of 158 worktrees on one machine, 156 were made by a coding agent from whatever the local default branch held.
      const f = await setup(t);
      f.sb.write(".env", `API_KEY=${SECRET}\n`);
      const upstream = await f.upstream("recent-pr.txt");
      const stale = f.sb.git("rev-parse", "main").trim();
      const wt = await f.agentWorktree(path.join(f.sb.repo, ".claude", "worktrees", "agent"), "agent");
      assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), stale);

      const r = await f.run(["setup", "--from-hook"], wt);
      assert.equal(r.status, 0, r.output);
      assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), upstream);
      assert.ok(fs.existsSync(path.join(wt, "recent-pr.txt")));
      assert.match(r.output, /^metastack: Fast-forwarded agent to origin\/main \(was 1 commit behind\)\.$/m);
      assert.match(r.output, /^metastack: linked 1 local env file/m);
      assert.doesNotMatch(r.output, /SENTINEL/);
      assert.ok(r.output.trim().split("\n").length <= 4, r.output);
      assert.equal(fs.realpathSync(path.join(wt, ".env")), fs.realpathSync(path.join(f.sb.repo, ".env")));
      assert.equal(f.sb.git("rev-parse", "main").trim(), stale, "the main checkout's own branch is never moved under it");

      const status = await until(() => (f.status(wt)?.state === "done" ? f.status(wt) : null));
      assert.deepEqual({ command: status.command, exitCode: status.exitCode }, { command: INSTALL, exitCode: 0 });
      assert.ok(Date.parse(status.finishedAt) >= Date.parse(status.startedAt));
      assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n");
      assert.equal(await f.gitIn(wt, "status", "--porcelain"), "", "setup leaves the new worktree clean");
    });

    test("from the hook, it returns before the install finishes, and the status file ends in done", async (t) => {
      const f = await setup(t, { installCommand: `sleep 2 && ${INSTALL}` });
      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      const r = await f.run(["setup", "--from-hook"], wt);
      assert.equal(r.status, 0, r.output);
      assert.equal(fs.existsSync(path.join(wt, "node_modules", ".installed")), false, "the hook returned while the install was still running");
      assert.equal(f.status(wt).state, "running");
      const log = path.join(await f.gitIn(wt, "rev-parse", "--absolute-git-dir"), SETUP_LOG);
      assert.ok(r.output.includes(`installing dependencies in the background (sleep 2 && ${INSTALL}). Progress is in ${log}`), r.output);

      await until(() => f.status(wt)?.state === "done");
      assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n");
      assert.match(fs.readFileSync(log, "utf8"), /^Running sleep 2/m);
    });

    test("run by hand while the hook's install is still going, setup waits for it and installs once", async (t) => {
      const f = await setup(t, { installCommand: `sleep 1 && ${INSTALL}` });
      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      assert.equal((await f.run(["setup", "--from-hook"], wt)).status, 0);
      const r = await f.run(["setup"], wt);
      assert.equal(r.status, 0, r.output);
      assert.match(r.output, /already installing in the background; waiting/);
      assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n", "one install, not two in the same folder");
    });

    test("with the machine's git hooks in place, `git worktree add` alone sets the worktree up, and create still installs once", async (t) => {
      const f = await setup(t);
      wireMachine(f.sb);
      f.sb.write(".env", `API_KEY=${SECRET}\n`);
      const upstream = await f.upstream("recent-pr.txt");

      const wt = path.join(f.sb.repo, ".claude", "worktrees", "agent");
      const added = await runAsync("git", ["worktree", "add", "-b", "agent", wt, "main"], { cwd: f.sb.repo, env: f.sb.env });
      assert.equal(added.status, 0, added.output);
      assert.match(added.output, /^metastack: Fast-forwarded agent to origin\/main/m);
      assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), upstream);
      assert.ok(fs.lstatSync(path.join(wt, ".env")).isSymbolicLink());
      await until(() => f.status(wt)?.state === "done");
      assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n");

      // create runs `git worktree add` too, and sets the worktree up itself: the hook must stand aside.
      const made = await f.run(["create", "feat"]);
      assert.equal(made.status, 0, made.output);
      assert.doesNotMatch(made.output, /in the background/);
      assert.equal(f.status(f.wt("feat")).state, "done");
      assert.equal(fs.readFileSync(path.join(f.wt("feat"), "node_modules", ".installed"), "utf8"), "ran\n");
    });

    test("a status file left saying an install is running doesn't hold setup up once that install is gone", async (t) => {
      const f = await setup(t);
      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      const gitDir = await f.gitIn(wt, "rev-parse", "--absolute-git-dir");
      // After a restart the pid belongs to some other process: here, this test run, which outlives the command.
      fs.writeFileSync(path.join(gitDir, SETUP_STATUS), JSON.stringify({ state: "running", command: INSTALL, startedAt: new Date().toISOString(), pid: process.pid }));
      const r = await f.run(["setup"], wt);
      assert.equal(r.status, 0, r.output);
      assert.doesNotMatch(r.output, /waiting/);
      assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n");
      assert.equal(f.status(wt).state, "done");
    });

    test("from the hook, a failing install is recorded and the hook still exits 0", async (t) => {
      const f = await setup(t, { installCommand: "echo no lockfile >&2; exit 3" });
      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      const r = await f.run(["setup", "--from-hook"], wt);
      assert.equal(r.status, 0, r.output);
      const status = await until(() => (f.status(wt)?.state === "failed" ? f.status(wt) : null));
      assert.equal(status.exitCode, 3);
      assert.match(fs.readFileSync(path.join(await f.gitIn(wt, "rev-parse", "--absolute-git-dir"), SETUP_LOG), "utf8"), /no lockfile/);
    });

    test("it leaves a branch with its own commits alone and prints the rebase command", async (t) => {
      const f = await setup(t);
      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      await f.commitIn(wt, "my-work.txt");
      const head = await f.gitIn(wt, "rev-parse", "HEAD");
      await f.upstream("recent-pr.txt");

      for (const args of [["setup", "--from-hook"], ["setup"]]) {
        const r = await f.run(args, wt);
        assert.equal(r.status, 0, r.output);
        assert.match(r.output, /one has 1 commit of its own and its base is 1 commit behind origin\/main\. Run `git rebase origin\/main`/);
        assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), head);
        await until(() => f.status(wt)?.state === "done");
      }
    });

    test("from the hook, a worktree made on purpose at an older commit stays there", async (t) => {
      // A release tag has no commits of its own either, and fast-forwarding it would hand back the wrong code.
      const f = await setup(t, { installCommand: null });
      await f.commitIn(f.sb.repo, "second.txt");
      await f.gitIn(f.sb.repo, "push", "-q", "origin", "main");
      await f.gitIn(f.sb.repo, "tag", "v1", "HEAD~1");
      const release = await f.gitIn(f.sb.repo, "rev-parse", "v1");
      const wt = await f.agentWorktree(path.join(f.sb.root, "hotfix"), "hotfix", "v1");

      const hooked = await f.run(["setup", "--from-hook"], wt);
      assert.equal(hooked.status, 0, hooked.output);
      assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), release);
      assert.match(hooked.output, /hotfix starts 1 commit behind origin\/main.*`metastack worktree fresh`/);

      const asked = await f.run(["fresh"], wt);
      assert.equal(asked.status, 0, asked.output);
      assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), f.sb.git("rev-parse", "main").trim(), "asked for by name, it does move");
    });

    test("with no remote it still links and installs, and says there is nothing to catch up with", async (t) => {
      const f = await setup(t, { remote: false });
      f.sb.write(".env", `API_KEY=${SECRET}\n`);
      const hooked = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      const r = await f.run(["setup", "--from-hook"], hooked);
      assert.equal(r.status, 0, r.output);
      assert.match(r.output, /^metastack: This repository has no remote named origin/m);
      await until(() => f.status(hooked)?.state === "done");
      assert.ok(fs.lstatSync(path.join(hooked, ".env")).isSymbolicLink());

      const byHand = await f.agentWorktree(path.join(f.sb.root, "agents", "two"), "two");
      const s = await f.run(["setup"], byHand);
      assert.equal(s.status, 0, s.output);
      assert.match(s.output, /no remote named origin/);
      assert.equal(fs.readFileSync(path.join(byHand, "node_modules", ".installed"), "utf8"), "ran\n");
      assert.equal((await f.run(["fresh"], byHand)).status, 0);
      const made = await f.run(["create", "feat"]);
      assert.equal(made.status, 0, made.output);
      assert.match(made.output, /Cut the branch feat from main/);
    });

    test("with origin out of reach it gives up on the fetch after the time limit and carries on", async (t) => {
      const f = await setup(t);
      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      await f.gitIn(f.sb.repo, "remote", "set-url", "origin", "ssh://127.0.0.1/none.git");
      // An ssh that never answers, as on a network that drops packets.
      const env = { ...f.sb.env, GIT_SSH_COMMAND: "sleep 45;:", METASTACK_FETCH_TIMEOUT_MS: "300" };
      const started = Date.now();
      const r = await f.run(["setup", "--from-hook"], wt, env);
      assert.equal(r.status, 0, r.output);
      assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
      assert.match(r.output, /^metastack: Could not fetch main from origin/m);
      await until(() => f.status(wt)?.state === "done");
    });

    test("from the hook it does nothing where the repository hasn't turned worktrees on, or while another setup is running it", async (t) => {
      const off = await setup(t, { modules: ["core"] });
      const wt = await off.agentWorktree(path.join(off.sb.root, "agents", "one"), "one");
      const r = await off.run(["setup", "--from-hook"], wt);
      assert.deepEqual(r, { status: 0, output: "" });
      assert.equal(off.status(wt), null);

      const none = sandbox(t, { install: false });
      assert.deepEqual(await runAsync(process.execPath, [SCRIPT, "setup", "--from-hook"], { cwd: none.repo, env: none.env }), { status: 0, output: "" });

      // create sets its worktree up itself, and the hook git runs for it must not start a second install.
      const on = await setup(t);
      const nested = await on.agentWorktree(path.join(on.sb.root, "agents", "one"), "one");
      const guarded = await on.run(["setup", "--from-hook"], nested, { ...on.sb.env, METASTACK_WORKTREE_SETUP: "1" });
      assert.deepEqual(guarded, { status: 0, output: "" });
      assert.equal(on.status(nested), null);
    });

    test("it works when git's hook variables point at another checkout", async (t) => {
      // A hook inherits GIT_DIR and GIT_INDEX_FILE from the git command that ran it.
      const f = await setup(t);
      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      const env = { ...f.sb.env, GIT_DIR: path.join(f.sb.repo, ".git"), GIT_WORK_TREE: f.sb.repo, GIT_INDEX_FILE: path.join(f.sb.repo, ".git", "index") };
      const r = await f.run(["setup", "--from-hook"], wt, env);
      assert.equal(r.status, 0, r.output);
      await until(() => f.status(wt)?.state === "done");
      assert.ok(fs.existsSync(path.join(wt, "node_modules", ".installed")));
      assert.equal(fs.existsSync(path.join(f.sb.repo, "node_modules")), false, "nothing was installed into the main checkout");
    });

    test("it initialises git submodules in a new worktree, and says so when it can't", async (t) => {
      const f = await setup(t, { installCommand: null, env: LOCAL_SUBMODULES });
      const lib = path.join(f.sb.root, "lib.git");
      await execFileAsync("git", ["init", "-q", "-b", "main", lib], { env: f.sb.env });
      await f.commitIn(lib, "lib.txt");
      await f.gitIn(f.sb.repo, "submodule", "add", "-q", lib, "lib/dep");
      await f.gitIn(f.sb.repo, "commit", "-q", "-m", "add a submodule");
      await f.gitIn(f.sb.repo, "push", "-q", "origin", "main");

      const wt = await f.agentWorktree(path.join(f.sb.root, "agents", "one"), "one");
      assert.equal(fs.existsSync(path.join(wt, "lib", "dep", "lib.txt")), false, "git leaves a new worktree's submodules empty");
      const r = await f.run(["setup", "--from-hook"], wt);
      assert.equal(r.status, 0, r.output);
      assert.match(r.output, /in the background \(git submodule update --init --recursive\)/);
      await until(() => f.status(wt)?.state === "done");
      assert.ok(fs.existsSync(path.join(wt, "lib", "dep", "lib.txt")));

      const broken = await f.agentWorktree(path.join(f.sb.root, "agents", "two"), "two");
      fs.renameSync(lib, `${lib}.away`);
      const s = await f.run(["setup"], broken);
      assert.equal(s.status, 0, s.output);
      assert.match(s.output, /Could not set up the git submodules\. Run `git submodule update --init --recursive` here/);
    });
  });

  test("clean keeps a new untracked file even when status.showUntrackedFiles is no", async (t) => {
    const f = await setup(t);
    await f.gitIn(f.sb.repo, "config", "status.showUntrackedFiles", "no");
    assert.equal((await f.run(["create", "newwork"])).status, 0);
    fs.mkdirSync(path.join(f.wt("newwork"), "src"));
    fs.writeFileSync(path.join(f.wt("newwork"), "src", "feature.ts"), "export const feature = 1;\n");
    const r = await f.run(["clean", "--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/newwork\s.*uncommitted changes/m);
    assert.ok(fs.existsSync(path.join(f.wt("newwork"), "src", "feature.ts")));
  });

  test("clean never removes the main checkout, a worktree holding the default branch, or the one it is run from", async (t) => {
    const f = await setup(t, { installCommand: null });
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "feature-x");
    const outside = path.join(f.sb.root, "outside-main");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", outside, "main");
    assert.equal((await f.run(["create", "finished"])).status, 0);
    const here = f.wt("finished");

    const r = await f.run(["clean", "--apply"], path.join(here, "apps", "web"));
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+.*outside-main\s.*has the default branch checked out/m);
    assert.match(r.output, /^keep\s+\.worktrees\/finished\s.*you are running this from it/m);
    assert.match(r.output, /^Removed 0, kept 2\.$/m);
    assert.ok(fs.existsSync(outside) && fs.existsSync(here) && fs.existsSync(path.join(f.sb.repo, "README.md")), r.output);
    assert.notEqual(f.sb.git("branch", "--list", "main"), "");
    assert.equal(f.sb.git("branch", "--show-current").trim(), "feature-x");
  });

  test("clean without --apply keeps git's record of a worktree whose folder is away", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(["create", "feat"])).status, 0);
    const away = path.join(f.sb.root, "away");
    fs.renameSync(f.wt("feat"), away);
    const r = await f.run(["clean"]);
    fs.renameSync(away, f.wt("feat"));
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^remove\s+\.worktrees\/feat\s.*folder is gone/m);
    assert.match(f.sb.git("worktree", "list", "--porcelain"), /\/\.worktrees\/feat\n/);
    assert.equal(await f.gitIn(f.wt("feat"), "branch", "--show-current"), "feat");
  });

  test("when running processes can't be listed, clean keeps every worktree", {
    skip: fs.existsSync("/proc/self/cwd") && "Linux reads /proc, so there is no lsof to take away",
  }, async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(["create", "feat"])).status, 0);
    const bin = path.join(f.sb.root, "bin");
    fs.mkdirSync(bin);
    fs.symlinkSync(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim() + "/git", path.join(bin, "git"));
    const r = await f.run(["clean", "--apply"], f.sb.repo, { ...f.sb.env, PATH: bin });
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/feat\s.*could not be checked/m);
    assert.ok(fs.existsSync(f.wt("feat")));
  });

  test("clean --apply keeps a worktree whose ignored build/ folder the repository doesn't call rebuildable", async (t) => {
    const f = await builtWorktree(t);
    const r = await f.run(["clean", "--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/built\s.*won't make again: build/m);
    assert.equal(fs.readFileSync(path.join(f.wt("built"), "build", "NOTES.md"), "utf8"), "notes a person wrote\n");
  });

  test("clean --apply removes a worktree whose ignored folders the settings list as rebuildable", async (t) => {
    const f = await builtWorktree(t, ["build"]);
    const r = await f.run(["clean", "--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^remove\s+\.worktrees\/built\s/m);
    assert.equal(fs.existsSync(f.wt("built")), false);
  });

  test("clean --apply accepts a rebuildable path written with a trailing slash", async (t) => {
    const f = await builtWorktree(t, ["build/"]);
    const r = await f.run(["clean", "--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(fs.existsSync(f.wt("built")), false, r.output);
  });

  test("clean --apply removes a worktree holding Foundry's out/ and cache/, and keeps a folder of that name with no foundry.toml beside it", async (t) => {
    // In one Foundry repository 50 of 87 finished worktrees were kept for contracts/*/out and contracts/*/cache alone.
    const ignore = ["out/", "cache/"];
    const [foundry, plain] = await Promise.all([
      builtWorktree(
        t,
        undefined,
        { "contracts/vault/out/Vault.sol/Vault.json": "{}\n", "contracts/vault/cache/solidity-files-cache.json": "{}\n", "out/Root.json": "{}\n" },
        ignore,
        { "contracts/vault/foundry.toml": "[profile.default]\n", "foundry.toml": "[profile.default]\n" },
      ),
      builtWorktree(t, undefined, { "docs/out/talk.md": "an outline a person wrote\n" }, ignore),
    ]);
    const [r, p] = await Promise.all([foundry.run(["clean", "--apply"]), plain.run(["clean", "--apply"])]);
    assert.equal(r.status, 0, r.output);
    assert.equal(fs.existsSync(foundry.wt("built")), false, r.output);

    assert.equal(p.status, 0, p.output);
    assert.match(p.output, /^keep\s+\.worktrees\/built\s.*won't make again: docs\/out/m);
    assert.ok(fs.existsSync(path.join(plain.wt("built"), "docs", "out", "talk.md")));
  });

  test("clean --apply keeps a folder named venv that no tool made, and removes a real one", async (t) => {
    const [kept, made] = await Promise.all([
      builtWorktree(t, undefined, { "docs/venv/plan.md": "a plan a person wrote\n" }, ["venv/"]),
      builtWorktree(
        t,
        undefined,
        { "venv/pyvenv.cfg": "home = /usr/bin\n", "venv/bin/python": "", ".ruff_cache/CACHEDIR.TAG": "Signature: 8a477f597d28d172789f06886806bc55\n", "src/__pycache__/m.cpython-312.pyc": "" },
        ["venv/", ".ruff_cache/", "__pycache__/"],
      ),
    ]);
    const [r, m] = await Promise.all([kept.run(["clean", "--apply"]), made.run(["clean", "--apply"])]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/built\s.*won't make again: docs\/venv/m);
    assert.ok(fs.existsSync(path.join(kept.wt("built"), "docs", "venv", "plan.md")));

    assert.equal(m.status, 0, m.output);
    assert.equal(fs.existsSync(made.wt("built")), false, m.output);
  });

  test("clean --apply drops git's record of a worktree whose folder was deleted, in .worktrees/ or outside the repository", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(["create", "gone"])).status, 0);
    const outside = await f.agentWorktree(path.join(f.sb.root, "agents", "repo", "outside"), "outside");
    await f.agentWorktree(path.join(f.sb.root, "agents", "repo", "stays"), "stays");
    await f.commitIn(path.join(f.sb.root, "agents", "repo", "stays"), "work.txt");
    fs.rmSync(f.wt("gone"), { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });

    const r = await f.run(["clean", "--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^pruned\s+\.worktrees\/gone\s/m);
    assert.match(r.output, /^pruned\s+.*agents\/repo\/outside\s/m);
    const list = f.sb.git("worktree", "list", "--porcelain");
    assert.doesNotMatch(list, /\/\.worktrees\/gone\n/);
    assert.doesNotMatch(list, /\/outside\n/);
    assert.notEqual(f.sb.git("branch", "--list", "gone"), "", "the branch stays");
    assert.notEqual(f.sb.git("branch", "--list", "outside"), "", "the branch stays");
    assert.match(r.output, /^Removed 2, kept 1\.$/m);
  });

  test("clean --apply keeps git's record of a missing worktree that is on a disk taken away, locked, or holds commits on no branch", async (t) => {
    const f = await setup(t);
    const drive = path.join(f.sb.root, "drive");
    const onDrive = await f.agentWorktree(path.join(drive, "outside"), "outside");
    const locked = await f.agentWorktree(path.join(f.sb.root, "agents", "locked"), "locked");
    await f.gitIn(f.sb.repo, "worktree", "lock", locked);
    const detached = path.join(f.sb.root, "agents", "detached");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", "--detach", detached, "main");
    await f.commitIn(detached, "on-no-branch.txt");
    const loose = await f.gitIn(detached, "rev-parse", "HEAD");

    fs.renameSync(drive, `${drive}-unplugged`);
    fs.rmSync(locked, { recursive: true, force: true });
    fs.rmSync(detached, { recursive: true, force: true });
    const r = await f.run(["clean", "--apply"]);
    fs.renameSync(`${drive}-unplugged`, drive);
    assert.equal(r.status, 0, r.output);
    assert.doesNotMatch(r.output, /^pruned/m);
    assert.match(r.output, /^keep\s+.*drive\/outside\s.*a disk that isn't connected/m);
    assert.match(r.output, /^keep\s+.*agents\/locked\s.*locked/m);
    assert.match(r.output, /^keep\s+.*agents\/detached\s.*commits are on no branch/m);
    const list = f.sb.git("worktree", "list", "--porcelain");
    assert.match(list, /\/drive\/outside\n/);
    assert.match(list, new RegExp(`HEAD ${loose}\\n`));
    assert.equal(await f.gitIn(onDrive, "branch", "--show-current"), "outside");
  });

  test("clean --apply removes a merged worktree whose git submodules are clean and pushed, and keeps one whose submodule holds work", async (t) => {
    // git refuses to remove a worktree with submodules unless forced: a trial worktree in a Foundry repository had to be removed by hand.
    const f = await setup(t, { installCommand: null, env: LOCAL_SUBMODULES });
    const lib = path.join(f.sb.root, "lib.git");
    await execFileAsync("git", ["init", "-q", "-b", "main", lib], { env: f.sb.env });
    await f.commitIn(lib, "lib.txt");
    await f.gitIn(f.sb.repo, "submodule", "add", "-q", lib, "lib/dep");
    await f.gitIn(f.sb.repo, "commit", "-q", "-m", "add a submodule");
    await f.gitIn(f.sb.repo, "push", "-q", "origin", "main");
    for (const name of ["clean", "touched", "committed", "stashed", "local-file"]) assert.equal((await f.run(["create", name])).status, 0, name);
    const dep = (/** @type {string} */ name) => path.join(f.wt(name), "lib", "dep");
    assert.ok(fs.existsSync(path.join(dep("clean"), "lib.txt")), "create initialised the submodule");

    fs.writeFileSync(path.join(dep("touched"), "scratch.txt"), "work inside the submodule\n");
    // A commit on a local branch of the submodule, with HEAD back where the repository records it: the worktree's own status is clean.
    const recorded = await f.gitIn(dep("committed"), "rev-parse", "HEAD");
    await f.gitIn(dep("committed"), "switch", "-q", "-c", "idea");
    await f.commitIn(dep("committed"), "idea.txt");
    await f.gitIn(dep("committed"), "switch", "-q", "--detach", recorded);
    fs.appendFileSync(path.join(dep("stashed"), "lib.txt"), "half an idea\n");
    await f.gitIn(dep("stashed"), "stash", "-q");
    fs.writeFileSync(path.join(dep("local-file"), ".env"), "LIB_KEY=1\n");
    fs.appendFileSync(path.join(await f.gitIn(dep("local-file"), "rev-parse", "--absolute-git-dir"), "info", "exclude"), ".env\n");

    const r = await f.run(["clean", "--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(fs.existsSync(f.wt("clean")), false, r.output);
    assert.equal(f.sb.git("branch", "--list", "clean"), "");
    assert.match(r.output, /^keep\s+\.worktrees\/touched\s+\(uncommitted changes/m);
    assert.match(r.output, /^keep\s+\.worktrees\/committed\s.*commits in the submodule lib\/dep that are on no remote/m);
    assert.match(r.output, /^keep\s+\.worktrees\/stashed\s.*a stash in the submodule lib\/dep/m);
    assert.match(r.output, /^keep\s+\.worktrees\/local-file\s.*ignored files in the submodule lib\/dep: \.env/m);
    assert.ok(fs.existsSync(path.join(dep("touched"), "scratch.txt")), r.output);
    assert.equal(await f.gitIn(dep("committed"), "rev-parse", "--verify", "idea^{commit}") !== "", true);
    assert.ok(fs.existsSync(path.join(dep("local-file"), ".env")));
    assert.match(r.output, /^Removed 1, kept 4\.$/m);
  });

  test("clean sees a squash merge the default branch has since built on, and still keeps a branch that only looks alike", async (t) => {
    // Issue 32: merging the branch into the default branch no longer gives the default branch's tree once the same lines change again.
    const f = await setup(t, { installCommand: null, files: { "src/config.js": "export const limit = 1;\nexport const name = 'a';\n" } });
    for (const name of ["squashed", "half", "different"]) assert.equal((await f.run(["create", name])).status, 0, name);
    await f.commitIn(f.wt("squashed"), "src/config.js", "export const limit = 2;\nexport const name = 'a';\n");
    await f.commitIn(f.wt("squashed"), "src/extra.js", "export const extra = true;\n");
    await f.gitIn(f.wt("squashed"), "push", "-q", "origin", "squashed");
    await f.mergeOnForge("squashed", "squash");
    await f.commitIn(f.other, "src/config.js", "export const limit = 3;\nexport const name = 'a';\n");
    await f.gitIn(f.other, "push", "-q", "origin", "main");
    // Part of the squashed change, and a different edit to the same line: neither is in the default branch as it stands.
    await f.commitIn(f.wt("half"), "src/extra.js", "export const extra = true;\n");
    await f.commitIn(f.wt("half"), "src/half.js", "export const half = true;\n");
    await f.commitIn(f.wt("different"), "src/config.js", "export const limit = 9;\nexport const name = 'a';\n");

    const r = await f.run(["clean", "--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^remove\s+\.worktrees\/squashed\s+\(squash-merged into origin\/main\)/m);
    assert.equal(fs.existsSync(f.wt("squashed")), false);
    assert.match(r.output, /^keep\s+\.worktrees\/half\s+\(not merged into origin\/main\)/m);
    assert.match(r.output, /^keep\s+\.worktrees\/different\s+\(not merged into origin\/main\)/m);
    assert.ok(fs.existsSync(path.join(f.wt("half"), "src", "half.js")));
  });

  test("create and clean --apply fast-forward the local default branch when it isn't checked out anywhere, and leave it alone when checked out or diverged", async (t) => {
    const f = await setup(t, { installCommand: null });
    // Move main checkout onto a feature branch so local main is not checked out anywhere.
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "feature-main-checkout");
    const upstream1 = await f.upstream("upstream-1.txt");
    assert.notEqual(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream1);

    // create fast-forwards local main as well as cutting from origin/main.
    const created = await f.run(["create", "feat-1"]);
    assert.equal(created.status, 0, created.output);
    assert.match(created.output, /Fast-forwarded local main to origin\/main/);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream1);

    // Advance origin/main again; a dry run must not move local main, --apply must fast-forward it.
    const upstream2 = await f.upstream("upstream-2.txt");
    const dry = await f.run(["clean"]);
    assert.equal(dry.status, 0, dry.output);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream1, "a dry run leaves local main untouched");

    const applied = await f.run(["clean", "--apply"]);
    assert.equal(applied.status, 0, applied.output);
    assert.match(applied.output, /Fast-forwarded local main to origin\/main/);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream2);

    // Local main with local-only commits is never overwritten.
    await f.gitIn(f.sb.repo, "switch", "-q", "main");
    await f.commitIn(f.sb.repo, "local-only.txt");
    const localDiverged = f.sb.git("rev-parse", "refs/heads/main").trim();
    await f.gitIn(f.sb.repo, "switch", "-q", "feature-main-checkout");
    await f.upstream("upstream-3.txt");

    const created2 = await f.run(["create", "feat-2"]);
    assert.equal(created2.status, 0, created2.output);
    assert.doesNotMatch(created2.output, /Fast-forwarded local main/);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), localDiverged, "diverged local main stays intact");
  });

  test("fresh fast-forwards a stale clean worktree and the local default branch, and --check reports without changing anything", async (t) => {
    const f = await setup(t, { installCommand: null });
    // Main checkout moves to another branch while origin/main advances; an external tool cuts a worktree from stale local main.
    const staleSha = f.sb.git("rev-parse", "refs/heads/main").trim();
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "in-progress");
    const latestSha = await f.upstream("recent-pr.txt");

    const externalWt = await f.agentWorktree(path.join(f.sb.root, "external-wt"), "external-feat");
    assert.equal(await f.gitIn(externalWt, "rev-parse", "HEAD"), staleSha);

    // --check fails with the command that fixes it and changes nothing.
    const check = await f.run(["fresh", "--check"], externalWt);
    assert.equal(check.status, 1, check.output);
    assert.match(check.output, /^metastack: external-feat is 1 commit behind origin\/main/m);
    assert.match(check.output, /`metastack worktree fresh`/);
    assert.equal(await f.gitIn(externalWt, "rev-parse", "HEAD"), staleSha);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), staleSha);

    // Running without --check fast-forwards both local main and the external worktree.
    const fixed = await f.run(["fresh"], externalWt);
    assert.equal(fixed.status, 0, fixed.output);
    assert.match(fixed.output, /Fast-forwarded local main to origin\/main/);
    assert.match(fixed.output, /Fast-forwarded external-feat to origin\/main \(was 1 commit behind\)/);
    assert.equal(await f.gitIn(externalWt, "rev-parse", "HEAD"), latestSha);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), latestSha);
    assert.ok(fs.existsSync(path.join(externalWt, "recent-pr.txt")));

    // Running again reports up to date.
    const again = await f.run(["fresh", "--check"], externalWt);
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /Up to date with origin\/main/);

    // A branch ahead of origin/main is also up to date.
    await f.commitIn(externalWt, "my-work.txt");
    const ahead = await f.run(["fresh", "--check"], externalWt);
    assert.equal(ahead.status, 0, ahead.output);
    assert.match(ahead.output, /Up to date with origin\/main/);
  });

  test("fresh refuses dirty or diverged stale worktrees with the command to run", async (t) => {
    const f = await setup(t, { installCommand: null });
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "in-progress");
    const dirtyWt = await f.agentWorktree(path.join(f.sb.root, "dirty-wt"), "dirty-feat");
    const divergedWt = await f.agentWorktree(path.join(f.sb.root, "diverged-wt"), "diverged-feat");
    const latestSha = await f.upstream("upstream-change.txt");

    // Dirty worktree: left as it is.
    fs.writeFileSync(path.join(dirtyWt, "wip.txt"), "uncommitted\n");
    const dirtyRes = await f.run(["fresh"], dirtyWt);
    assert.equal(dirtyRes.status, 1, dirtyRes.output);
    assert.match(dirtyRes.output, /uncommitted changes/);
    assert.notEqual(await f.gitIn(dirtyWt, "rev-parse", "HEAD"), latestSha);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), latestSha, "local main is still safely fast-forwarded");

    // Diverged worktree (has its own commit on a stale base): left as it is, with the rebase command.
    await f.commitIn(divergedWt, "branch-work.txt");
    const divergedHead = await f.gitIn(divergedWt, "rev-parse", "HEAD");
    const divRes = await f.run(["fresh"], divergedWt);
    assert.equal(divRes.status, 1, divRes.output);
    assert.match(divRes.output, /diverged-feat has 1 commit of its own and its base is 1 commit behind origin\/main/);
    assert.match(divRes.output, /git rebase origin\/main/);
    assert.equal(await f.gitIn(divergedWt, "rev-parse", "HEAD"), divergedHead);
  });

  test("fresh fast-forwards the main checkout when it is clean and behind origin/main", async (t) => {
    const f = await setup(t, { installCommand: null });
    const latestSha = await f.upstream("upstream-main.txt");

    const r = await f.run(["fresh"], f.sb.repo);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /Fast-forwarded main to origin\/main/);
    assert.equal(f.sb.git("rev-parse", "HEAD").trim(), latestSha);
    assert.ok(fs.existsSync(path.join(f.sb.repo, "upstream-main.txt")));
  });
});
