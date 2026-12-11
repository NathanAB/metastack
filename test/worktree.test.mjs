// The worktree module's create and teardown commands, run as an agent runs them:
// real git repositories in temp folders, with a bare "origin" and a second clone
// standing in for the forge where branches get merged.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";
import { answers, sandbox } from "./helpers.mjs";
import { runAsync } from "./tested-setup.mjs";

const execFileAsync = promisify(execFile);
const CONCURRENCY = Math.max(2, Math.min(4, os.availableParallelism()));

const CREATE = ".metastack/worktree-create.mjs";
const FRESH = ".metastack/worktree-fresh.mjs";
const TEARDOWN = ".metastack/worktree-teardown.mjs";
// Stands in for a locked install: it leaves a marker in the folder it runs in.
const INSTALL = "mkdir -p node_modules && printf 'ran\\n' >> node_modules/.installed";
const SECRET = "sk-live-0123456789abcdefSENTINEL";

/**
 * A bootstrapped repository with the worktree module on, pushed to a bare origin,
 * plus `other`, a second clone to merge branches in as a forge would.
 * @param {import("node:test").TestContext} t
 * @param {{ installCommand?: string | null, rebuildable?: string[] }} [opts]
 */
async function setup(t, { installCommand = INSTALL, rebuildable } = {}) {
  const sb = sandbox(t);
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

  sb.write(".gitignore", ["node_modules/", ".env", ".env.local", "*.log", ".agents/", ".claude/", "skills-lock.json", ""].join("\n"));
  sb.write(".env.example", "API_KEY=\n");
  sb.write("apps/web/index.js", "export {};\n");
  await gitIn(sb.repo, "add", "-A");
  await gitIn(sb.repo, "commit", "-q", "-m", "ignore and example");

  const ans = answers({
    modules: ["worktree"],
    repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, defaultBranch: "main", installCommand, ...(rebuildable && { rebuildable }) },
  });
  const r = await runAsync(process.execPath, [path.join(sb.pkg, "scripts", "install.mjs"), "--answers", "-"], {
    cwd: sb.repo,
    env: sb.env,
    input: JSON.stringify(ans),
  });
  assert.equal(r.status, 0, r.output);
  await gitIn(sb.repo, "add", "-A");
  await gitIn(sb.repo, "commit", "-q", "-m", "apply Metastack");
  await execFileAsync("git", ["init", "-q", "--bare", "-b", "main", origin], { env: sb.env });
  await gitIn(sb.repo, "remote", "add", "origin", origin);
  await gitIn(sb.repo, "push", "-q", "-u", "origin", "main");
  await execFileAsync("git", ["clone", "-q", origin, other], { env: sb.env });

  const wt = (/** @type {string} */ name) => path.join(sb.repo, ".worktrees", name);
  return {
    sb,
    other,
    wt,
    gitIn,
    /** @param {string} script @param {string[]} args @param {string} [cwd] @param {NodeJS.ProcessEnv} [env] */
    run: (script, args, cwd = sb.repo, env = sb.env) =>
      runAsync(process.execPath, [path.join(sb.repo, script), ...args], { cwd, env }),
    commitIn,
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
 * One worktree per case its name says, with origin/main moved on past every merge.
 * Every merged one has the install's node_modules and a link to the main checkout's .env.
 * @param {import("node:test").TestContext} t
 */
async function fleet(t) {
  const f = await setup(t);
  f.sb.write(".env", `API_KEY=${SECRET}\n`);
  const merged = ["merged", "squash", "dirty", "untracked", "ignored", "inuse", "inuse-deep", "locked"];
  for (const name of [...merged, "unmerged"]) {
    const r = await f.run(CREATE, [name]);
    assert.equal(r.status, 0, r.output);
    await f.commitIn(f.wt(name), `deep/${name}.txt`);
    await f.gitIn(f.wt(name), "push", "-q", "origin", name);
  }
  await f.commitIn(f.wt("squash"), "squash-2.txt");
  await f.gitIn(f.wt("squash"), "push", "-q", "origin", "squash");
  for (const name of merged) await f.mergeOnForge(name, name === "squash" ? "squash" : "merge");
  await f.commitIn(f.other, "later.txt");
  await f.gitIn(f.other, "push", "-q", "origin", "main");

  fs.appendFileSync(path.join(f.wt("dirty"), "deep", "dirty.txt"), "an edit nobody committed\n");
  fs.mkdirSync(path.join(f.wt("untracked"), "src"));
  fs.writeFileSync(path.join(f.wt("untracked"), "src", "feature.ts"), "export const feature = 1;\n");
  fs.writeFileSync(path.join(f.wt("ignored"), ".env.local"), "LOCAL_ONLY=1\n");
  fs.writeFileSync(path.join(f.wt("ignored"), "debug.log"), "trace\n");
  await f.gitIn(f.sb.repo, "worktree", "lock", f.wt("locked"));
  /** @type {import("node:child_process").ChildProcess[]} */
  const sitters = [];
  for (const [name, dir] of [["inuse", "."], ["inuse-deep", "deep"]]) {
    const sitter = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: path.join(f.wt(name), dir), stdio: "ignore" });
    sitters.push(sitter);
    t.after(() => sitter.kill());
  }
  return { ...f, sitters };
}

const KEPT = ["dirty", "untracked", "ignored", "unmerged", "inuse", "inuse-deep", "locked"];
const REMOVED = ["merged", "squash"];

/**
 * A worktree "built" merged on the forge, holding the given ignored files (by default a note a person wrote in build/).
 * @param {import("node:test").TestContext} t @param {string[]} [rebuildable]
 * @param {Record<string, string>} [files] @param {string[]} [ignore] the ignore patterns, in .git/info/exclude
 */
async function builtWorktree(t, rebuildable, files = { "build/NOTES.md": "notes a person wrote\n" }, ignore = ["build/"]) {
  const f = await setup(t, { rebuildable });
  fs.appendFileSync(path.join(f.sb.repo, ".git", "info", "exclude"), ignore.map((p) => `${p}\n`).join(""));
  assert.equal((await f.run(CREATE, ["built"])).status, 0);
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
  describe("teardown on a mixed fleet", { concurrency: 1 }, () => {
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
      if (!applied) applied = await f.run(TEARDOWN, ["--apply"]);
      return applied;
    };

    test("teardown without --apply removes nothing and says what it would do and why", async () => {
      const before = f.sb.git("worktree", "list", "--porcelain");
      const r = await f.run(TEARDOWN, []);
      assert.equal(r.status, 0, r.output);
      assert.match(r.output, /^remove\s+\.worktrees\/merged\s.*merged into origin\/main/m);
      assert.match(r.output, /^remove\s+\.worktrees\/squash\s.*squash-merged into origin\/main/m);
      assert.match(r.output, /^keep\s+\.worktrees\/dirty\s.*uncommitted changes/m);
      assert.match(r.output, /^keep\s+\.worktrees\/untracked\s.*uncommitted changes/m);
      assert.match(r.output, /^keep\s+\.worktrees\/ignored\s.*won't make again: .*\.env\.local/m);
      assert.match(r.output, /^keep\s+\.worktrees\/ignored\s.*debug\.log/m);
      assert.match(r.output, /^keep\s+\.worktrees\/unmerged\s.*not merged into origin\/main/m);
      assert.match(r.output, /^keep\s+\.worktrees\/inuse\s.*in use/m);
      assert.match(r.output, /^keep\s+\.worktrees\/inuse-deep\s.*in use/m);
      assert.match(r.output, /^keep\s+\.worktrees\/locked\s.*locked/m);
      assert.match(r.output, /--apply/);
      assert.equal(f.sb.git("worktree", "list", "--porcelain"), before);
      for (const name of [...KEPT, ...REMOVED]) {
        assert.ok(fs.existsSync(f.wt(name)), name);
        assert.notEqual(f.sb.git("branch", "--list", name), "", name);
      }
    });

    test("teardown --apply removes clean merged and squash-merged worktrees and their branches", async () => {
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
      assert.equal(fs.readFileSync(path.join(f.sb.repo, ".env"), "utf8"), `API_KEY=${SECRET}\n`, "the main checkout's .env survives");
    });

    test("teardown --apply keeps every worktree that holds work or is in use", async () => {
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
    await f.commitIn(f.other, "upstream.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");
    const upstream = await f.gitIn(f.other, "rev-parse", "HEAD");
    assert.notEqual(f.sb.git("rev-parse", "main").trim(), upstream, "the local main is behind origin");

    const r = await f.run(CREATE, ["feat"]);
    assert.equal(r.status, 0, r.output);
    const wt = f.wt("feat");
    assert.match(r.output, /\.worktrees\/feat/);
    assert.equal(await f.gitIn(wt, "branch", "--show-current"), "feat");
    assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), upstream);
    assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n");

    fs.writeFileSync(path.join(wt, "scratch.txt"), "work in progress\n");
    assert.equal(f.sb.git("status", "--porcelain", "--untracked-files=all"), "", "the main checkout sees nothing of the worktree");
    assert.equal(f.sb.git("ls-files", ".worktrees"), ".worktrees/.gitignore\n");
  });

  test("run from a worktree whose branch holds the Manifest, both scripts read it there when the main checkout has none", async (t) => {
    // A bootstrap that itself ran in a worktree couldn't try the scripts: the main checkout gets the Manifest only at the merge.
    const f = await setup(t);
    assert.equal((await f.run(CREATE, ["setup"])).status, 0);
    const wt = f.wt("setup");
    fs.rmSync(path.join(f.sb.repo, ".metastack", "manifest.json"));
    const from = (/** @type {string} */ script, /** @type {string[]} */ args) =>
      runAsync(process.execPath, [path.join(wt, script), ...args], { cwd: wt, env: f.sb.env });

    const made = await from(CREATE, ["second"]);
    assert.equal(made.status, 0, made.output);
    assert.equal(await f.gitIn(f.wt("second"), "branch", "--show-current"), "second");
    const torn = await from(TEARDOWN, []);
    assert.equal(torn.status, 0, torn.output);
    assert.doesNotMatch(torn.output, /could not read/);
  });

  test("create again for the same name succeeds and keeps the work", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(CREATE, ["feat"])).status, 0);
    const wt = f.wt("feat");
    await f.commitIn(wt, "work.txt");
    const head = await f.gitIn(wt, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(wt, "uncommitted.txt"), "not yet\n");
    await f.commitIn(f.other, "upstream.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");

    const again = await f.run(CREATE, ["feat"]);
    assert.equal(again.status, 0, again.output);
    assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), head);
    assert.equal(await f.gitIn(wt, "branch", "--show-current"), "feat");
    assert.equal(fs.readFileSync(path.join(wt, "uncommitted.txt"), "utf8"), "not yet\n");

    // The folder is gone but the branch remains: create brings the branch back as it was.
    fs.rmSync(path.join(wt, "uncommitted.txt"));
    await f.gitIn(f.sb.repo, "worktree", "remove", wt);
    const back = await f.run(CREATE, ["feat"]);
    assert.equal(back.status, 0, back.output);
    assert.equal(await f.gitIn(wt, "rev-parse", "HEAD"), head);
  });

  test("create refuses a name that isn't a branch name", async (t) => {
    const f = await setup(t);
    for (const name of ["../escape", "-x", "", "a..b", "feat/", "has space", "@{-1}"]) {
      const r = await f.run(CREATE, [name]);
      assert.equal(r.status, 1, `${name}: ${r.output}`);
    }
    assert.equal(fs.existsSync(path.join(f.sb.root, "escape")), false);
    assert.deepEqual(fs.readdirSync(path.join(f.sb.repo, ".worktrees")), [".gitignore"]);
  });

  test("create puts feat/x in .worktrees/feat-x, and refuses feat-x once that folder holds feat/x", async (t) => {
    const f = await setup(t);
    const r = await f.run(CREATE, ["feat/x"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /\.worktrees\/feat-x on branch feat\/x/);
    assert.equal(await f.gitIn(f.wt("feat-x"), "branch", "--show-current"), "feat/x");
    const clash = await f.run(CREATE, ["feat-x"]);
    assert.equal(clash.status, 1, clash.output);
    assert.match(clash.output, /feat\/x/);
    assert.equal(await f.gitIn(f.wt("feat-x"), "branch", "--show-current"), "feat/x");
  });

  test("create brings back a worktree whose folder was deleted", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(CREATE, ["feat"])).status, 0);
    await f.commitIn(f.wt("feat"), "work.txt");
    const head = await f.gitIn(f.wt("feat"), "rev-parse", "HEAD");
    fs.rmSync(f.wt("feat"), { recursive: true, force: true });
    const r = await f.run(CREATE, ["feat"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(await f.gitIn(f.wt("feat"), "rev-parse", "HEAD"), head);
  });

  test("a default branch in the Manifest that isn't a branch name is refused, and git runs nothing it carries", async (t) => {
    const f = await setup(t);
    const pwned = path.join(f.sb.root, "pwned");
    const m = f.sb.manifest();
    m.traits.repository.defaultBranch = `--upload-pack=touch ${pwned};git-upload-pack`;
    f.sb.write(".metastack/manifest.json", JSON.stringify(m, null, 2) + "\n");
    for (const [script, args] of [[CREATE, ["feat"]], [FRESH, []], [TEARDOWN, []]]) {
      const r = await f.run(/** @type {string} */ (script), /** @type {string[]} */ (args));
      assert.equal(r.status, 1, r.output);
      assert.match(r.output, /isn't a branch name/);
    }
    assert.equal(fs.existsSync(pwned), false);
    assert.equal(fs.existsSync(f.wt("feat")), false);
  });

  test("create links the local env files and never copies or prints a secret", async (t) => {
    const f = await setup(t);
    f.sb.write(".env", `API_KEY=${SECRET}\n`);
    f.sb.write("apps/web/.env.local", `TOKEN=${SECRET}\n`);
    const r = await f.run(CREATE, ["feat"]);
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
  });

  test("with no local env files (a secret provider), create links nothing", async (t) => {
    const f = await setup(t);
    const r = await f.run(CREATE, ["feat"]);
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(walk(f.wt("feat")).links, []);
  });

  test("create with no install command still makes the worktree", async (t) => {
    const f = await setup(t, { installCommand: null });
    const r = await f.run(CREATE, ["feat"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(await f.gitIn(f.wt("feat"), "branch", "--show-current"), "feat");
    assert.equal(fs.existsSync(path.join(f.wt("feat"), "node_modules")), false);
  });

  test("teardown keeps a new untracked file even when status.showUntrackedFiles is no", async (t) => {
    const f = await setup(t);
    await f.gitIn(f.sb.repo, "config", "status.showUntrackedFiles", "no");
    assert.equal((await f.run(CREATE, ["newwork"])).status, 0);
    fs.mkdirSync(path.join(f.wt("newwork"), "src"));
    fs.writeFileSync(path.join(f.wt("newwork"), "src", "feature.ts"), "export const feature = 1;\n");
    const r = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/newwork\s.*uncommitted changes/m);
    assert.ok(fs.existsSync(path.join(f.wt("newwork"), "src", "feature.ts")));
  });

  test("teardown leaves worktrees outside .worktrees/ and the default branch alone", async (t) => {
    const f = await setup(t);
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "feature-x");
    const outside = path.join(f.sb.root, "outside-main");
    const sibling = path.join(f.sb.root, "sibling");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", outside, "main");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", "-b", "sibling", sibling, "origin/main");
    const r = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.ok(fs.existsSync(outside) && fs.existsSync(sibling), r.output);
    assert.notEqual(f.sb.git("branch", "--list", "main"), "");
    assert.notEqual(f.sb.git("branch", "--list", "sibling"), "");
    assert.match(r.output, /^keep\s+.*sibling\s.*outside \.worktrees/m);
  });

  test("teardown without --apply keeps git's record of a worktree whose folder is away", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(CREATE, ["feat"])).status, 0);
    const away = path.join(f.sb.root, "away");
    fs.renameSync(f.wt("feat"), away);
    const r = await f.run(TEARDOWN, []);
    fs.renameSync(away, f.wt("feat"));
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^remove\s+\.worktrees\/feat\s.*folder is gone/m);
    assert.match(f.sb.git("worktree", "list", "--porcelain"), /\/\.worktrees\/feat\n/);
    assert.equal(await f.gitIn(f.wt("feat"), "branch", "--show-current"), "feat");
  });

  test("when running processes can't be listed, teardown keeps every worktree", {
    skip: fs.existsSync("/proc/self/cwd") && "Linux reads /proc, so there is no lsof to take away",
  }, async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(CREATE, ["feat"])).status, 0);
    const bin = path.join(f.sb.root, "bin");
    fs.mkdirSync(bin);
    fs.symlinkSync(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim() + "/git", path.join(bin, "git"));
    const r = await f.run(TEARDOWN, ["--apply"], f.sb.repo, { ...f.sb.env, PATH: bin });
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/feat\s.*could not be checked/m);
    assert.ok(fs.existsSync(f.wt("feat")));
  });

  test("teardown --apply keeps a worktree whose ignored build/ folder the repository doesn't call rebuildable", async (t) => {
    const f = await builtWorktree(t);
    const r = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/built\s.*won't make again: build/m);
    assert.equal(fs.readFileSync(path.join(f.wt("built"), "build", "NOTES.md"), "utf8"), "notes a person wrote\n");
  });

  test("teardown --apply removes a worktree whose ignored folders the Manifest lists as rebuildable", async (t) => {
    const f = await builtWorktree(t, ["build"]);
    const r = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^remove\s+\.worktrees\/built\s/m);
    assert.equal(fs.existsSync(f.wt("built")), false);
  });

  test("teardown --apply keeps git's record of a worktree outside .worktrees/ whose folder is away", async (t) => {
    const f = await setup(t);
    const outside = path.join(f.sb.root, "outside");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", "-b", "outside", outside, "main");
    const away = path.join(f.sb.root, "away");
    fs.renameSync(outside, away);
    const r = await f.run(TEARDOWN, ["--apply"]);
    fs.renameSync(away, outside);
    assert.equal(r.status, 0, r.output);
    assert.doesNotMatch(r.output, /pruned.*outside/);
    assert.match(f.sb.git("worktree", "list", "--porcelain"), /\/outside\n/);
    assert.equal((await execFileAsync("git", ["branch", "--show-current"], { cwd: outside, env: f.sb.env, encoding: "utf8" })).stdout.trim(), "outside");
  });

  test("teardown --apply drops git's record of a worktree in .worktrees/ whose folder is gone", async (t) => {
    const f = await setup(t);
    assert.equal((await f.run(CREATE, ["gone"])).status, 0);
    fs.rmSync(f.wt("gone"), { recursive: true, force: true });
    const r = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^pruned\s+.*\.worktrees\/gone/m);
    assert.doesNotMatch(f.sb.git("worktree", "list", "--porcelain"), /\/\.worktrees\/gone\n/);
    assert.notEqual(f.sb.git("branch", "--list", "gone"), "", "the branch stays");
  });

  test("teardown --apply removes a merged worktree that holds a submodule, and keeps one whose submodule has changes", async (t) => {
    // git refuses to remove a worktree with submodules unless forced: a trial worktree in a Foundry repository had to be removed by hand.
    const f = await setup(t, { installCommand: "git -c protocol.file.allow=always submodule update -q --init" });
    const lib = path.join(f.sb.root, "lib.git");
    await execFileAsync("git", ["init", "-q", "-b", "main", lib], { env: f.sb.env });
    await f.commitIn(lib, "lib.txt");
    await f.gitIn(f.sb.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", lib, "lib/dep");
    await f.gitIn(f.sb.repo, "commit", "-q", "-m", "add a submodule");
    await f.gitIn(f.sb.repo, "push", "-q", "origin", "main");
    for (const name of ["clean", "touched"]) assert.equal((await f.run(CREATE, [name])).status, 0, name);
    assert.ok(fs.existsSync(path.join(f.wt("clean"), "lib", "dep", "lib.txt")));
    fs.writeFileSync(path.join(f.wt("touched"), "lib", "dep", "scratch.txt"), "work inside the submodule\n");

    const r = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(fs.existsSync(f.wt("clean")), false, r.output);
    assert.ok(fs.existsSync(path.join(f.wt("touched"), "lib", "dep", "scratch.txt")), r.output);
    assert.match(r.output, /keep\s+\.worktrees\/touched\s+\(uncommitted changes/);
  });

  test("teardown --apply accepts a rebuildable path written with a trailing slash", async (t) => {
    const f = await builtWorktree(t, ["build/"]);
    const r = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(r.status, 0, r.output);
    assert.equal(fs.existsSync(f.wt("built")), false, r.output);
  });

  test("teardown --apply keeps a folder named venv that no tool made, and removes a real one", async (t) => {
    const [kept, made] = await Promise.all([
      builtWorktree(t, undefined, { "docs/venv/plan.md": "a plan a person wrote\n" }, ["venv/"]),
      builtWorktree(
        t,
        undefined,
        { "venv/pyvenv.cfg": "home = /usr/bin\n", "venv/bin/python": "", ".ruff_cache/CACHEDIR.TAG": "Signature: 8a477f597d28d172789f06886806bc55\n", "src/__pycache__/m.cpython-312.pyc": "" },
        ["venv/", ".ruff_cache/", "__pycache__/"],
      ),
    ]);
    const [r, m] = await Promise.all([kept.run(TEARDOWN, ["--apply"]), made.run(TEARDOWN, ["--apply"])]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /^keep\s+\.worktrees\/built\s.*won't make again: docs\/venv/m);
    assert.ok(fs.existsSync(path.join(kept.wt("built"), "docs", "venv", "plan.md")));

    assert.equal(m.status, 0, m.output);
    assert.equal(fs.existsSync(made.wt("built")), false, m.output);
  });

  test("create and teardown --apply fast-forward local defaultBranch when not checked out anywhere, and leave it alone when checked out or diverged", async (t) => {
    const f = await setup(t, { installCommand: null });
    // Move main checkout onto a feature branch so local main is not checked out anywhere.
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "feature-main-checkout");
    await f.commitIn(f.other, "upstream-1.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");
    const upstream1 = await f.gitIn(f.other, "rev-parse", "HEAD");
    assert.notEqual(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream1);

    // worktree-create fast-forwards local main as well as cutting from origin/main.
    const created = await f.run(CREATE, ["feat-1"]);
    assert.equal(created.status, 0, created.output);
    assert.match(created.output, /Fast-forwarded local main to origin\/main/);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream1);

    // Advance origin/main again; dry-run teardown must not mutate local main, --apply must fast-forward it.
    await f.commitIn(f.other, "upstream-2.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");
    const upstream2 = await f.gitIn(f.other, "rev-parse", "HEAD");

    const dry = await f.run(TEARDOWN, []);
    assert.equal(dry.status, 0, dry.output);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream1, "dry-run teardown leaves local main untouched");

    const applied = await f.run(TEARDOWN, ["--apply"]);
    assert.equal(applied.status, 0, applied.output);
    assert.match(applied.output, /Fast-forwarded local main to origin\/main/);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), upstream2);

    // Local main with local-only commits is never overwritten.
    await f.gitIn(f.sb.repo, "switch", "-q", "main");
    await f.commitIn(f.sb.repo, "local-only.txt");
    const localDiverged = f.sb.git("rev-parse", "refs/heads/main").trim();
    await f.gitIn(f.sb.repo, "switch", "-q", "feature-main-checkout");
    await f.commitIn(f.other, "upstream-3.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");

    const created2 = await f.run(CREATE, ["feat-2"]);
    assert.equal(created2.status, 0, created2.output);
    assert.doesNotMatch(created2.output, /Fast-forwarded local main/);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), localDiverged, "diverged local main stays intact");
  });

  test("worktree-fresh fast-forwards a stale clean worktree and local defaultBranch, and --check reports without mutating", async (t) => {
    const f = await setup(t, { installCommand: null });
    // Main checkout moves to another branch while origin/main advances; an external tool cuts a worktree from stale local main.
    const staleSha = f.sb.git("rev-parse", "refs/heads/main").trim();
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "in-progress");
    await f.commitIn(f.other, "recent-pr.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");
    const latestSha = await f.gitIn(f.other, "rev-parse", "HEAD");

    const externalWt = path.join(f.sb.root, "external-wt");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", "-b", "external-feat", externalWt, "main");
    assert.equal(await f.gitIn(externalWt, "rev-parse", "HEAD"), staleSha);

    // --check fails with fix command and mutates nothing.
    const check = await f.run(FRESH, ["--check"], externalWt);
    assert.equal(check.status, 1, check.output);
    assert.match(check.output, /external-feat is 1 commit behind origin\/main/);
    assert.match(check.output, /node \.metastack\/worktree-fresh\.mjs/);
    assert.equal(await f.gitIn(externalWt, "rev-parse", "HEAD"), staleSha);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), staleSha);

    // Running without --check fast-forwards both local main and the external worktree.
    const fixed = await f.run(FRESH, [], externalWt);
    assert.equal(fixed.status, 0, fixed.output);
    assert.match(fixed.output, /Fast-forwarded local main to origin\/main/);
    assert.match(fixed.output, /Fast-forwarded external-feat to origin\/main \(was 1 commit behind\)/);
    assert.equal(await f.gitIn(externalWt, "rev-parse", "HEAD"), latestSha);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), latestSha);
    assert.ok(fs.existsSync(path.join(externalWt, "recent-pr.txt")));

    // Running again reports up to date.
    const again = await f.run(FRESH, ["--check"], externalWt);
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /Up to date with origin\/main/);

    // A branch ahead of origin/main is also up to date.
    await f.commitIn(externalWt, "my-work.txt");
    const ahead = await f.run(FRESH, ["--check"], externalWt);
    assert.equal(ahead.status, 0, ahead.output);
    assert.match(ahead.output, /Up to date with origin\/main/);
  });

  test("worktree-fresh refuses dirty or diverged stale worktrees with actionable commands", async (t) => {
    const f = await setup(t, { installCommand: null });
    await f.gitIn(f.sb.repo, "switch", "-q", "-c", "in-progress");
    const dirtyWt = path.join(f.sb.root, "dirty-wt");
    const divergedWt = path.join(f.sb.root, "diverged-wt");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", "-b", "dirty-feat", dirtyWt, "main");
    await f.gitIn(f.sb.repo, "worktree", "add", "-q", "-b", "diverged-feat", divergedWt, "main");

    await f.commitIn(f.other, "upstream-change.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");
    const latestSha = await f.gitIn(f.other, "rev-parse", "HEAD");

    // Dirty worktree: refuses to mutate.
    fs.writeFileSync(path.join(dirtyWt, "wip.txt"), "uncommitted\n");
    const dirtyRes = await f.run(FRESH, [], dirtyWt);
    assert.equal(dirtyRes.status, 1, dirtyRes.output);
    assert.match(dirtyRes.output, /uncommitted changes/);
    assert.notEqual(await f.gitIn(dirtyWt, "rev-parse", "HEAD"), latestSha);
    assert.equal(f.sb.git("rev-parse", "refs/heads/main").trim(), latestSha, "local main is still safely fast-forwarded");

    // Diverged worktree (has its own commit on a stale base): refuses and names git rebase.
    await f.commitIn(divergedWt, "branch-work.txt");
    const divergedHead = await f.gitIn(divergedWt, "rev-parse", "HEAD");
    const divRes = await f.run(FRESH, [], divergedWt);
    assert.equal(divRes.status, 1, divRes.output);
    assert.match(divRes.output, /diverged-feat has 1 commit of its own and its base is 1 commit behind origin\/main/);
    assert.match(divRes.output, /git rebase origin\/main/);
    assert.equal(await f.gitIn(divergedWt, "rev-parse", "HEAD"), divergedHead);
  });

  test("worktree-fresh fast-forwards the main checkout when it is clean and behind origin/main", async (t) => {
    const f = await setup(t, { installCommand: null });
    await f.commitIn(f.other, "upstream-main.txt");
    await f.gitIn(f.other, "push", "-q", "origin", "main");
    const latestSha = await f.gitIn(f.other, "rev-parse", "HEAD");

    const r = await f.run(FRESH, [], f.sb.repo);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /Fast-forwarded main to origin\/main/);
    assert.equal(f.sb.git("rev-parse", "HEAD").trim(), latestSha);
    assert.ok(fs.existsSync(path.join(f.sb.repo, "upstream-main.txt")));
  });
});
