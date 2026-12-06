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
 * @param {{ installCommand?: string | null }} [opts]
 */
function setup(t, { installCommand = INSTALL } = {}) {
  const sb = sandbox(t);
  const origin = path.join(sb.root, "origin.git");
  const other = path.join(sb.root, "other");
  sb.write(".gitignore", ["node_modules/", ".env", ".env.local", ".agents/", ".claude/", "skills-lock.json", ""].join("\n"));
  sb.write(".env.example", "API_KEY=\n");
  sb.write("apps/web/index.js", "export {};\n");
  sb.commitAll("ignore and example");
  const r = sb.bootstrap(
    answers({
      modules: ["worktree"],
      repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, defaultBranch: "main", installCommand },
    }),
  );
  assert.equal(r.status, 0, r.output);
  sb.commitAll("apply metastack");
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
    /** @param {string} script @param {string[]} args @param {string} [cwd] */
    run: (script, args, cwd = sb.repo) => {
      const p = spawnSync(process.execPath, [path.join(sb.repo, script), ...args], { cwd, env: sb.env, encoding: "utf8" });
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

test("create refuses a name that isn't a plain folder name", (t) => {
  const f = setup(t);
  for (const name of ["../escape", "a/b", "-x", ""]) {
    const r = f.run(CREATE, [name]);
    assert.equal(r.status, 1, `${name}: ${r.output}`);
  }
  assert.equal(fs.existsSync(path.join(f.sb.root, "escape")), false);
  assert.deepEqual(fs.readdirSync(path.join(f.sb.repo, ".worktrees")), [".gitignore"]);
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
 * Five worktrees, each the case its name says, with origin/main moved on past every merge.
 * @param {import("node:test").TestContext} t
 */
function fleet(t) {
  const f = setup(t);
  for (const name of ["merged", "squash", "dirty", "unmerged", "inuse"]) {
    const r = f.run(CREATE, [name]);
    assert.equal(r.status, 0, r.output);
    f.commitIn(f.wt(name), `${name}.txt`);
  }
  f.commitIn(f.wt("squash"), "squash-2.txt");
  for (const name of ["merged", "squash", "dirty", "unmerged", "inuse"]) f.gitIn(f.wt(name), "push", "-q", "origin", name);
  f.mergeOnForge("merged", "merge");
  f.mergeOnForge("squash", "squash");
  f.mergeOnForge("dirty", "merge");
  f.mergeOnForge("inuse", "merge");
  f.commitIn(f.other, "later.txt");
  f.gitIn(f.other, "push", "-q", "origin", "main");

  fs.appendFileSync(path.join(f.wt("dirty"), "dirty.txt"), "an edit nobody committed\n");
  const sitter = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: f.wt("inuse"), stdio: "ignore" });
  t.after(() => sitter.kill());
  return f;
}

const KEPT = ["dirty", "unmerged", "inuse"];
const REMOVED = ["merged", "squash"];

test("teardown without --apply removes nothing and says what it would do and why", (t) => {
  const f = fleet(t);
  const before = f.sb.git("worktree", "list", "--porcelain");
  const r = f.run(TEARDOWN, []);
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /^remove\s+\.worktrees\/merged\s.*merged into origin\/main/m);
  assert.match(r.output, /^remove\s+\.worktrees\/squash\s.*squash-merged into origin\/main/m);
  assert.match(r.output, /^keep\s+\.worktrees\/dirty\s.*uncommitted changes/m);
  assert.match(r.output, /^keep\s+\.worktrees\/unmerged\s.*not merged into origin\/main/m);
  assert.match(r.output, /^keep\s+\.worktrees\/inuse\s.*in use/m);
  assert.match(r.output, /--apply/);
  assert.equal(f.sb.git("worktree", "list", "--porcelain"), before);
  for (const name of [...KEPT, ...REMOVED]) {
    assert.ok(fs.existsSync(f.wt(name)), name);
    assert.notEqual(f.sb.git("branch", "--list", name), "", name);
  }
});

test("teardown --apply removes clean merged and squash-merged worktrees and their branches", (t) => {
  const f = fleet(t);
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  const list = f.sb.git("worktree", "list", "--porcelain");
  for (const name of REMOVED) {
    assert.equal(fs.existsSync(f.wt(name)), false, name);
    assert.doesNotMatch(list, new RegExp(`/\\.worktrees/${name}\\n`), name);
    assert.equal(f.sb.git("branch", "--list", name), "", name);
  }
});

test("teardown --apply keeps a dirty, an unmerged and an in-use worktree", (t) => {
  const f = fleet(t);
  const r = f.run(TEARDOWN, ["--apply"]);
  assert.equal(r.status, 0, r.output);
  for (const name of KEPT) {
    assert.ok(fs.existsSync(path.join(f.wt(name), `${name}.txt`)), name);
    assert.notEqual(f.sb.git("branch", "--list", name), "", name);
  }
  assert.match(fs.readFileSync(path.join(f.wt("dirty"), "dirty.txt"), "utf8"), /an edit nobody committed/);
});
