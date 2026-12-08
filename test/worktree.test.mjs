// The worktree module's create and teardown commands, run as an agent runs them:
// real git repositories in temp folders, with a bare "origin" and a second clone
// standing in for the forge where branches get merged.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { answers, sandbox } from "./helpers.mjs";

const CREATE = ".metastack/worktree-create.mjs";
const TEARDOWN = ".metastack/worktree-teardown.mjs";
// Stands in for a locked install: it leaves a marker in the folder it runs in.
const INSTALL = `node -e "const fs = require('fs'); fs.mkdirSync('node_modules', { recursive: true }); fs.appendFileSync('node_modules/.installed', 'ran\\n')"`;
const SECRET = "sk-live-0123456789abcdefSENTINEL";

/**
 * A bootstrapped repository with the worktree module on, pushed to a bare origin,
 * plus `other`, a second clone to merge branches in as a forge would.
 * @param {import("node:test").TestContext} t
 * @param {{ installCommand?: string | null, rebuildable?: string[] }} [opts]
 */
function setup(t, { installCommand = INSTALL, rebuildable } = {}) {
  const sb = sandbox(t);
  const origin = path.join(sb.root, "origin.git");
  const other = path.join(sb.root, "other");
  sb.write(".gitignore", ["node_modules/", ".env", ".env.local", "*.log", ".agents/", ".claude/", "skills-lock.json", ""].join("\n"));
  sb.write(".env.example", "API_KEY=\n");
  sb.write("apps/web/index.js", "export {};\n");
  sb.commitAll("ignore and example");
  const r = sb.bootstrap(
    answers({
      modules: ["worktree"],
      repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, defaultBranch: "main", installCommand, ...(rebuildable && { rebuildable }) },
    }),
  );
  assert.equal(r.status, 0, r.output);
  sb.commitAll("apply Metastack");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin], { env: sb.env });
  sb.git("remote", "add", "origin", origin);
  sb.git("push", "-q", "-u", "origin", "main");
  execFileSync("git", ["clone", "-q", origin, other], { env: sb.env });

  /** @param {string} dir @param {string[]} args */
  const gitIn = (dir, ...args) => execFileSync("git", args, { cwd: dir, env: sb.env, encoding: "utf8" }).trim();
  const wt = (/** @type {string} */ name) => path.join(sb.repo, ".worktrees", name);
  return {
    sb,
    other,
    wt,
    gitIn,
    /** @param {string} script @param {string[]} args @param {string} [cwd] @param {NodeJS.ProcessEnv} [env] */
    run: (script, args, cwd = sb.repo, env = sb.env) => {
      const p = spawnSync(process.execPath, [path.join(sb.repo, script), ...args], { cwd, env, encoding: "utf8" });
      return { status: p.status, output: p.stdout + p.stderr };
    },
    /** Commits a file in a folder. @param {string} dir @param {string} file */
    commitIn: (dir, file, content = `${file}\n`) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), content);
      gitIn(dir, "add", file);
      gitIn(dir, "commit", "-q", "-m", `add ${file}`);
    },
    /** Merges origin/<branch> into main in the second clone and pushes, as a forge's merge button does. */
    mergeOnForge: (/** @type {string} */ branch, /** @type {"merge" | "squash"} */ how) => {
      gitIn(other, "pull", "-q", "--ff-only", "origin", "main");
      gitIn(other, "fetch", "-q", "origin", branch);
      if (how === "merge") gitIn(other, "merge", "-q", "--no-ff", "-m", `Merge ${branch}`, `origin/${branch}`);
      else {
        gitIn(other, "merge", "-q", "--squash", `origin/${branch}`);
        gitIn(other, "commit", "-q", "-m", `${branch} (squashed)`);
      }
      gitIn(other, "push", "-q", "origin", "main");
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

test("create cuts a new branch from the up-to-date default branch and installs in it", (t) => {
  const f = setup(t);
  f.commitIn(f.other, "upstream.txt");
  f.gitIn(f.other, "push", "-q", "origin", "main");
  const upstream = f.gitIn(f.other, "rev-parse", "HEAD");
  assert.notEqual(f.sb.git("rev-parse", "main").trim(), upstream, "the local main is behind origin");

  const r = f.run(CREATE, ["feat"]);
  assert.equal(r.status, 0, r.output);
  const wt = f.wt("feat");
  assert.match(r.output, /\.worktrees\/feat/);
  assert.equal(f.gitIn(wt, "branch", "--show-current"), "feat");
  assert.equal(f.gitIn(wt, "rev-parse", "HEAD"), upstream);
  assert.equal(fs.readFileSync(path.join(wt, "node_modules", ".installed"), "utf8"), "ran\n");

  fs.writeFileSync(path.join(wt, "scratch.txt"), "work in progress\n");
  assert.equal(f.sb.git("status", "--porcelain", "--untracked-files=all"), "", "the main checkout sees nothing of the worktree");
  assert.equal(f.sb.git("ls-files", ".worktrees"), ".worktrees/.gitignore\n");
});

test("create again for the same name succeeds and keeps the work", (t) => {
  const f = setup(t);
  assert.equal(f.run(CREATE, ["feat"]).status, 0);
  const wt = f.wt("feat");
  f.commitIn(wt, "work.txt");
  const head = f.gitIn(wt, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(wt, "uncommitted.txt"), "not yet\n");
  f.commitIn(f.other, "upstream.txt");
  f.gitIn(f.other, "push", "-q", "origin", "main");

  const again = f.run(CREATE, ["feat"]);
  assert.equal(again.status, 0, again.output);
  assert.equal(f.gitIn(wt, "rev-parse", "HEAD"), head);
  assert.equal(f.gitIn(wt, "branch", "--show-current"), "feat");
  assert.equal(fs.readFileSync(path.join(wt, "uncommitted.txt"), "utf8"), "not yet\n");

  // The folder is gone but the branch remains: create brings the branch back as it was.
  fs.rmSync(path.join(wt, "uncommitted.txt"));
  f.sb.git("worktree", "remove", wt);
  const back = f.run(CREATE, ["feat"]);
  assert.equal(back.status, 0, back.output);
  assert.equal(f.gitIn(wt, "rev-parse", "HEAD"), head);
});

test("create refuses a name that isn't a branch name", (t) => {
  const f = setup(t);
  for (const name of ["../escape", "-x", "", "a..b", "feat/", "has space", "@{-1}"]) {
    const r = f.run(CREATE, [name]);
    assert.equal(r.status, 1, `${name}: ${r.output}`);
  }
  assert.equal(fs.existsSync(path.join(f.sb.root, "escape")), false);
  assert.deepEqual(fs.readdirSync(path.join(f.sb.repo, ".worktrees")), [".gitignore"]);
});

test("create puts feat/x in .worktrees/feat-x, and refuses feat-x once that folder holds feat/x", (t) => {
  const f = setup(t);
  const r = f.run(CREATE, ["feat/x"]);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /\.worktrees\/feat-x on branch feat\/x/);
  assert.equal(f.gitIn(f.wt("feat-x"), "branch", "--show-current"), "feat/x");
  const clash = f.run(CREATE, ["feat-x"]);
  assert.equal(clash.status, 1, clash.output);
  assert.match(clash.output, /feat\/x/);
  assert.equal(f.gitIn(f.wt("feat-x"), "branch", "--show-current"), "feat/x");
});

test("create brings back a worktree whose folder was deleted", (t) => {
  const f = setup(t);
  assert.equal(f.run(CREATE, ["feat"]).status, 0);
  f.commitIn(f.wt("feat"), "work.txt");
  const head = f.gitIn(f.wt("feat"), "rev-parse", "HEAD");
  fs.rmSync(f.wt("feat"), { recursive: true, force: true });
  const r = f.run(CREATE, ["feat"]);
  assert.equal(r.status, 0, r.output);
  assert.equal(f.gitIn(f.wt("feat"), "rev-parse", "HEAD"), head);
});

test("a default branch in the Manifest that isn't a branch name is refused, and git runs nothing it carries", (t) => {
  const f = setup(t);
  const pwned = path.join(f.sb.root, "pwned");
  const m = f.sb.manifest();
  m.traits.repository.defaultBranch = `--upload-pack=touch ${pwned};git-upload-pack`;
  f.sb.write(".metastack/manifest.json", JSON.stringify(m, null, 2) + "\n");
  for (const [script, args] of [[CREATE, ["feat"]], [TEARDOWN, []]]) {
    const r = f.run(/** @type {string} */ (script), /** @type {string[]} */ (args));
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /isn't a branch name/);
  }
  assert.equal(fs.existsSync(pwned), false);
  assert.equal(fs.existsSync(f.wt("feat")), false);
});

test("create links the local env files and never copies or prints a secret", (t) => {
  const f = setup(t);
  f.sb.write(".env", `API_KEY=${SECRET}\n`);
  f.sb.write("apps/web/.env.local", `TOKEN=${SECRET}\n`);
  const r = f.run(CREATE, ["feat"]);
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
  assert.equal(f.gitIn(wt, "status", "--porcelain"), "", "the links are ignored in the worktree too");
});

test("with no local env files (a secret provider), create links nothing", (t) => {
  const f = setup(t);
  const r = f.run(CREATE, ["feat"]);
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(walk(f.wt("feat")).links, []);
});

test("create with no install command still makes the worktree", (t) => {
  const f = setup(t, { installCommand: null });
  const r = f.run(CREATE, ["feat"]);
  assert.equal(r.status, 0, r.output);
  assert.equal(f.gitIn(f.wt("feat"), "branch", "--show-current"), "feat");
  assert.equal(fs.existsSync(path.join(f.wt("feat"), "node_modules")), false);
});

/**
 * One worktree per case its name says, with origin/main moved on past every merge.
 * Every merged one has the install's node_modules and a link to the main checkout's .env.
 * @param {import("node:test").TestContext} t
 */
function fleet(t) {
  const f = setup(t);
  f.sb.write(".env", `API_KEY=${SECRET}\n`);
  const merged = ["merged", "squash", "dirty", "untracked", "ignored", "inuse", "inuse-deep", "locked"];
  for (const name of [...merged, "unmerged"]) {
    const r = f.run(CREATE, [name]);
    assert.equal(r.status, 0, r.output);
    f.commitIn(f.wt(name), `deep/${name}.txt`);
    f.gitIn(f.wt(name), "push", "-q", "origin", name);
  }
  f.commitIn(f.wt("squash"), "squash-2.txt");
  f.gitIn(f.wt("squash"), "push", "-q", "origin", "squash");
  for (const name of merged) f.mergeOnForge(name, name === "squash" ? "squash" : "merge");
  f.commitIn(f.other, "later.txt");
  f.gitIn(f.other, "push", "-q", "origin", "main");

  fs.appendFileSync(path.join(f.wt("dirty"), "deep", "dirty.txt"), "an edit nobody committed\n");
  fs.mkdirSync(path.join(f.wt("untracked"), "src"));
  fs.writeFileSync(path.join(f.wt("untracked"), "src", "feature.ts"), "export const feature = 1;\n");
  fs.writeFileSync(path.join(f.wt("ignored"), ".env.local"), "LOCAL_ONLY=1\n");
  fs.writeFileSync(path.join(f.wt("ignored"), "debug.log"), "trace\n");
  f.sb.git("worktree", "lock", f.wt("locked"));
  for (const [name, dir] of [["inuse", "."], ["inuse-deep", "deep"]]) {
    const sitter = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: path.join(f.wt(name), dir), stdio: "ignore" });
    t.after(() => sitter.kill());
  }
  return f;
}

const KEPT = ["dirty", "untracked", "ignored", "unmerged", "inuse", "inuse-deep", "locked"];
const REMOVED = ["merged", "squash"];

test("teardown without --apply removes nothing and says what it would do and why", (t) => {
  const f = fleet(t);
  const before = f.sb.git("worktree", "list", "--porcelain");
  const r = f.run(TEARDOWN, []);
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

test("teardown --apply removes clean merged and squash-merged worktrees and their branches", (t) => {
  const f = fleet(t);
  assert.ok(fs.lstatSync(path.join(f.wt("merged"), ".env")).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(f.wt("merged"), "node_modules", ".installed")));
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  const list = f.sb.git("worktree", "list", "--porcelain");
  for (const name of REMOVED) {
    assert.equal(fs.existsSync(f.wt(name)), false, name);
    assert.doesNotMatch(list, new RegExp(`/\\.worktrees/${name}\\n`), name);
    assert.equal(f.sb.git("branch", "--list", name), "", name);
  }
  assert.equal(fs.readFileSync(path.join(f.sb.repo, ".env"), "utf8"), `API_KEY=${SECRET}\n`, "the main checkout's .env survives");
});

test("teardown --apply keeps every worktree that holds work or is in use", (t) => {
  const f = fleet(t);
  const r = f.run(TEARDOWN, ["--apply"]);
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

test("teardown keeps a new untracked file even when status.showUntrackedFiles is no", (t) => {
  const f = setup(t);
  f.sb.git("config", "status.showUntrackedFiles", "no");
  assert.equal(f.run(CREATE, ["newwork"]).status, 0);
  fs.mkdirSync(path.join(f.wt("newwork"), "src"));
  fs.writeFileSync(path.join(f.wt("newwork"), "src", "feature.ts"), "export const feature = 1;\n");
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^keep\s+\.worktrees\/newwork\s.*uncommitted changes/m);
  assert.ok(fs.existsSync(path.join(f.wt("newwork"), "src", "feature.ts")));
});

test("teardown leaves worktrees outside .worktrees/ and the default branch alone", (t) => {
  const f = setup(t);
  f.sb.git("switch", "-q", "-c", "feature-x");
  const outside = path.join(f.sb.root, "outside-main");
  const sibling = path.join(f.sb.root, "sibling");
  f.sb.git("worktree", "add", "-q", outside, "main");
  f.sb.git("worktree", "add", "-q", "-b", "sibling", sibling, "origin/main");
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  assert.ok(fs.existsSync(outside) && fs.existsSync(sibling), r.output);
  assert.notEqual(f.sb.git("branch", "--list", "main"), "");
  assert.notEqual(f.sb.git("branch", "--list", "sibling"), "");
  assert.match(r.output, /^keep\s+.*sibling\s.*outside \.worktrees/m);
});

test("teardown without --apply keeps git's record of a worktree whose folder is away", (t) => {
  const f = setup(t);
  assert.equal(f.run(CREATE, ["feat"]).status, 0);
  const away = path.join(f.sb.root, "away");
  fs.renameSync(f.wt("feat"), away);
  const r = f.run(TEARDOWN, []);
  fs.renameSync(away, f.wt("feat"));
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^remove\s+\.worktrees\/feat\s.*folder is gone/m);
  assert.match(f.sb.git("worktree", "list", "--porcelain"), /\/\.worktrees\/feat\n/);
  assert.equal(f.gitIn(f.wt("feat"), "branch", "--show-current"), "feat");
});

test("when running processes can't be listed, teardown keeps every worktree", {
  skip: fs.existsSync("/proc/self/cwd") && "Linux reads /proc, so there is no lsof to take away",
}, (t) => {
  const f = setup(t);
  assert.equal(f.run(CREATE, ["feat"]).status, 0);
  const bin = path.join(f.sb.root, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim() + "/git", path.join(bin, "git"));
  const r = f.run(TEARDOWN, ["--apply"], f.sb.repo, { ...f.sb.env, PATH: bin });
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^keep\s+\.worktrees\/feat\s.*could not be checked/m);
  assert.ok(fs.existsSync(f.wt("feat")));
});

/**
 * A worktree "built" merged on the forge, holding the given ignored files (by default a note a person wrote in build/).
 * @param {import("node:test").TestContext} t @param {string[]} [rebuildable]
 * @param {Record<string, string>} [files] @param {string[]} [ignore] the ignore patterns, in .git/info/exclude
 */
function builtWorktree(t, rebuildable, files = { "build/NOTES.md": "notes a person wrote\n" }, ignore = ["build/"]) {
  const f = setup(t, { rebuildable });
  fs.appendFileSync(path.join(f.sb.repo, ".git", "info", "exclude"), ignore.map((p) => `${p}\n`).join(""));
  assert.equal(f.run(CREATE, ["built"]).status, 0);
  f.commitIn(f.wt("built"), "src/built.txt");
  f.gitIn(f.wt("built"), "push", "-q", "origin", "built");
  f.mergeOnForge("built", "merge");
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(f.wt("built"), rel)), { recursive: true });
    fs.writeFileSync(path.join(f.wt("built"), rel), text);
  }
  return f;
}

test("teardown --apply keeps a worktree whose ignored build/ folder the repository doesn't call rebuildable", (t) => {
  const f = builtWorktree(t);
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^keep\s+\.worktrees\/built\s.*won't make again: build/m);
  assert.equal(fs.readFileSync(path.join(f.wt("built"), "build", "NOTES.md"), "utf8"), "notes a person wrote\n");
});

test("teardown --apply removes a worktree whose ignored folders the Manifest lists as rebuildable", (t) => {
  const f = builtWorktree(t, ["build"]);
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^remove\s+\.worktrees\/built\s/m);
  assert.equal(fs.existsSync(f.wt("built")), false);
});

test("teardown --apply keeps git's record of a worktree outside .worktrees/ whose folder is away", (t) => {
  const f = setup(t);
  const outside = path.join(f.sb.root, "outside");
  f.sb.git("worktree", "add", "-q", "-b", "outside", outside, "main");
  const away = path.join(f.sb.root, "away");
  fs.renameSync(outside, away);
  const r = f.run(TEARDOWN, ["--apply"]);
  fs.renameSync(away, outside);
  assert.equal(r.status, 0, r.output);
  assert.doesNotMatch(r.output, /pruned.*outside/);
  assert.match(f.sb.git("worktree", "list", "--porcelain"), /\/outside\n/);
  assert.equal(execFileSync("git", ["branch", "--show-current"], { cwd: outside, env: f.sb.env, encoding: "utf8" }).trim(), "outside");
});

test("teardown --apply drops git's record of a worktree in .worktrees/ whose folder is gone", (t) => {
  const f = setup(t);
  assert.equal(f.run(CREATE, ["gone"]).status, 0);
  fs.rmSync(f.wt("gone"), { recursive: true, force: true });
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^pruned\s+.*\.worktrees\/gone/m);
  assert.doesNotMatch(f.sb.git("worktree", "list", "--porcelain"), /\/\.worktrees\/gone\n/);
  assert.notEqual(f.sb.git("branch", "--list", "gone"), "", "the branch stays");
});

test("teardown --apply accepts a rebuildable path written with a trailing slash", (t) => {
  const f = builtWorktree(t, ["build/"]);
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  assert.equal(fs.existsSync(f.wt("built")), false, r.output);
});

test("teardown --apply keeps a folder named venv that no tool made, and removes a real one", (t) => {
  const kept = builtWorktree(t, undefined, { "docs/venv/plan.md": "a plan a person wrote\n" }, ["venv/"]);
  const r = kept.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^keep\s+\.worktrees\/built\s.*won't make again: docs\/venv/m);
  assert.ok(fs.existsSync(path.join(kept.wt("built"), "docs", "venv", "plan.md")));

  const made = builtWorktree(t, undefined, { "venv/pyvenv.cfg": "home = /usr/bin\n", "venv/bin/python": "", ".ruff_cache/CACHEDIR.TAG": "Signature: 8a477f597d28d172789f06886806bc55\n", "src/__pycache__/m.cpython-312.pyc": "" }, ["venv/", ".ruff_cache/", "__pycache__/"]);
  const m = made.run(TEARDOWN, ["--apply"]);
  assert.equal(m.status, 0, m.output);
  assert.equal(fs.existsSync(made.wt("built")), false, m.output);
});
