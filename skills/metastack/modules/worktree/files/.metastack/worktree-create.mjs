#!/usr/bin/env node
// Creates the worktree .worktrees/<folder> on the branch <name>, cut from the
// up-to-date default branch, links the main checkout's local env files into it
// and runs the repository's install command there. Running it again for the
// same name keeps the work: an existing worktree is left as it is, and a branch
// whose folder is gone is checked out again unchanged. Works from anywhere in
// the repository, including another worktree. The default branch and install
// command come from the Manifest, .metastack/manifest.json. The folder is the
// branch name with each "/" made "-": feat/login lives in .worktrees/feat-login.
//
//   node .metastack/worktree-create.mjs <name>
//
// Exit codes: 0 done, 1 error.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MANIFEST = ".metastack/manifest.json";
const WORKTREES = ".worktrees";

class Exit extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Runs git and returns its result; throws only when git can't start. @param {string[]} args @param {string} cwd */
function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.error) throw new Exit(1, `could not run git: ${r.error.message}`);
  return r;
}

/** Runs git and returns its trimmed stdout, or exits 1 with git's own error. @param {string[]} args @param {string} cwd */
function gitOk(args, cwd) {
  const r = git(args, cwd);
  if (r.status !== 0) throw new Exit(1, `git ${args.join(" ")} failed:\n${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** The main checkout's folder, found from wherever this runs. */
function mainCheckout() {
  const r = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], process.cwd());
  if (r.status !== 0) throw new Exit(1, "run this inside the repository.");
  return path.dirname(r.stdout.trim());
}

/**
 * The Manifest of the checkout this runs in, or else the main checkout's. A worktree whose branch set
 * Metastack up holds the Manifest before the main checkout does, until that branch merges.
 * @param {string} main
 */
function manifestFile(main) {
  const r = git(["rev-parse", "--show-toplevel"], process.cwd());
  const here = r.status === 0 ? path.join(r.stdout.trim(), MANIFEST) : null;
  return here && fs.existsSync(here) ? here : path.join(main, MANIFEST);
}

/** @param {string} main @returns {{ defaultBranch: string, installCommand: string | null }} */
function readTraits(main) {
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile(main), "utf8"));
  } catch (e) {
    throw new Exit(1, `could not read ${MANIFEST}: ${/** @type {Error} */ (e).message}`);
  }
  const repo = manifest?.traits?.repository ?? {};
  const ok = typeof repo.defaultBranch === "string" && (repo.installCommand === null || typeof repo.installCommand === "string");
  if (!ok) {
    throw new Exit(1, `${MANIFEST} lacks traits.repository.defaultBranch or installCommand; re-run the Metastack skill to record them.`);
  }
  if (!isBranchName(repo.defaultBranch, main)) {
    throw new Exit(1, `${MANIFEST} records ${JSON.stringify(repo.defaultBranch)} as the default branch, which isn't a branch name.`);
  }
  return { defaultBranch: repo.defaultBranch, installCommand: repo.installCommand };
}

/** A branch name git accepts that can't be read as an option. @param {string} name @param {string} cwd */
function isBranchName(name, cwd) {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) && git(["check-ref-format", "--branch", name], cwd).status === 0;
}

/** The branch checked out in each registered worktree, by real path. @param {string} main */
function registeredWorktrees(main) {
  /** @type {Map<string, string | null>} */
  const out = new Map();
  for (const block of gitOk(["worktree", "list", "--porcelain"], main).split(/\n\n+/)) {
    const lines = block.split("\n");
    const wt = lines.find((l) => l.startsWith("worktree "));
    const ref = lines.find((l) => l.startsWith("branch refs/heads/"));
    if (wt) out.set(realpath(wt.slice("worktree ".length)), ref ? ref.slice("branch refs/heads/".length) : null);
  }
  return out;
}

/** @param {string} p */
function realpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Fast-forwards local refs/heads/<defaultBranch> to origin/<defaultBranch> when it isn't
 * checked out in any worktree and has no local-only commits, so tools that cut branches
 * from the local default branch don't start from a stale commit.
 * @param {string} main @param {string} defaultBranch @param {Iterable<string | null>} checkedOutBranches
 */
function fastForwardDefaultBranch(main, defaultBranch, checkedOutBranches) {
  for (const b of checkedOutBranches) {
    if (b === defaultBranch) return false;
  }
  const localRef = `refs/heads/${defaultBranch}`;
  const remoteRef = `refs/remotes/origin/${defaultBranch}`;
  const local = git(["rev-parse", "--verify", "-q", localRef], main);
  const remote = git(["rev-parse", "--verify", "-q", remoteRef], main);
  if (local.status !== 0 || remote.status !== 0) return false;
  const localSha = local.stdout.trim();
  const remoteSha = remote.stdout.trim();
  if (localSha === remoteSha) return false;
  if (git(["merge-base", "--is-ancestor", localSha, remoteSha], main).status !== 0) return false;
  return git(["update-ref", "-m", `fast-forward to origin/${defaultBranch}`, localRef, remoteSha, localSha], main).status === 0;
}

/**
 * Makes the worktree, or leaves it as it is when it already exists.
 * @param {string} main @param {string} name @param {string} dir @param {string} defaultBranch
 */
function addWorktree(main, name, dir, defaultBranch) {
  gitOk(["worktree", "prune"], main);
  const shown = path.relative(main, dir);
  const registered = registeredWorktrees(main);
  if (registered.has(realpath(dir))) {
    const branch = registered.get(realpath(dir));
    if (branch !== name) throw new Exit(1, `${shown} already holds ${branch ? `the branch ${branch}` : "a detached HEAD"}, not ${name}.`);
    console.log(`${shown} already exists; left as it is.`);
    return;
  }
  if (fs.existsSync(dir)) throw new Exit(1, `${shown} exists but isn't a git worktree; move it away first.`);
  if (git(["show-ref", "--verify", "--quiet", `refs/heads/${name}`], main).status === 0) {
    gitOk(["worktree", "add", "-q", "--", dir, name], main);
    console.log(`Checked out the existing branch ${name} again.`);
    return;
  }
  let base = defaultBranch;
  if (git(["remote", "get-url", "origin"], main).status === 0) {
    const fetched = git(["fetch", "-q", "--", "origin", defaultBranch], main);
    if (fetched.status !== 0) console.warn(`warning: could not fetch ${defaultBranch} from origin:\n${fetched.stderr.trim()}`);
    if (git(["rev-parse", "--verify", "-q", `refs/remotes/origin/${defaultBranch}`], main).status === 0) {
      base = `origin/${defaultBranch}`;
      if (fastForwardDefaultBranch(main, defaultBranch, registered.values())) {
        console.log(`Fast-forwarded local ${defaultBranch} to origin/${defaultBranch}.`);
      }
    }
  }
  gitOk(["worktree", "add", "-q", "--no-track", "-b", name, "--", dir, base], main);
  console.log(`Cut the branch ${name} from ${base}.`);
}

/**
 * Links each gitignored .env* file of the main checkout into the worktree at the
 * same path. Never reads or prints their contents.
 * @param {string} main @param {string} dir
 */
function linkEnvFiles(main, dir) {
  const listed = gitOk(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], main);
  for (const rel of listed.split("\0")) {
    if (!rel || rel.endsWith("/") || rel.startsWith(`${WORKTREES}/`)) continue;
    if (!path.posix.basename(rel).startsWith(".env")) continue;
    const source = path.join(main, rel);
    if (!fs.statSync(source, { throwIfNoEntry: false })?.isFile()) continue;
    const link = path.join(dir, rel);
    const target = path.relative(path.dirname(link), source);
    const existing = fs.lstatSync(link, { throwIfNoEntry: false });
    if (existing) {
      if (!(existing.isSymbolicLink() && realpath(link) === realpath(source))) console.log(`left ${rel}: something is already there`);
      continue;
    }
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link);
    console.log(`linked ${rel}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const name = args[0] ?? "";
  const root = mainCheckout();
  if (args.length !== 1 || !isBranchName(name, root)) {
    throw new Exit(1, `usage: worktree-create.mjs <name>, where <name> is a branch name such as fix-login or feat/login (got ${JSON.stringify(args.join(" "))})`);
  }
  const { defaultBranch, installCommand } = readTraits(root);
  const dir = path.join(root, WORKTREES, name.replaceAll("/", "-"));

  addWorktree(root, name, dir, defaultBranch);
  linkEnvFiles(root, dir);
  if (installCommand !== null) {
    console.log(`Running ${installCommand}`);
    const r = spawnSync(installCommand, { shell: true, stdio: "inherit", cwd: dir });
    if (r.status !== 0) throw new Exit(1, `the install command \`${installCommand}\` failed (exit ${r.status ?? r.signal}).`);
  }
  console.log(`Worktree ready: ${path.relative(root, dir)} on branch ${name}`);
  return 0;
}

try {
  process.exitCode = main();
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`worktree-create: ${e.message}`);
  process.exitCode = e.code;
}
