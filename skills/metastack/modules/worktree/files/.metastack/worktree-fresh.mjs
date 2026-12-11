#!/usr/bin/env node
// Checks that the current checkout or worktree is based on the up-to-date
// default branch from origin. When run without --check, it fast-forwards a
// clean branch with no commits of its own to origin/<defaultBranch>, and
// fast-forwards local <defaultBranch> too when it isn't checked out in any
// worktree and has no local-only commits. When the branch already has commits
// on a stale base, or the working tree is dirty, it leaves it alone and exits
// 1 with the rebase command.
//
//   node .metastack/worktree-fresh.mjs [--check]
//
// With --check it changes nothing and exits 1 when behind. Exit codes: 0 up to
// date (or fast-forwarded), 1 behind or error.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MANIFEST = ".metastack/manifest.json";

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
 * The Manifest of the checkout this runs in, or else the main checkout's.
 * @param {string} main @param {string} here
 */
function manifestFile(main, here) {
  const local = path.join(here, MANIFEST);
  return fs.existsSync(local) ? local : path.join(main, MANIFEST);
}

/** A branch name git accepts that can't be read as an option. @param {string} name @param {string} cwd */
function isBranchName(name, cwd) {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) && git(["check-ref-format", "--branch", name], cwd).status === 0;
}

/** @param {string} main @param {string} here */
function readDefaultBranch(main, here) {
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile(main, here), "utf8"));
  } catch (e) {
    throw new Exit(1, `could not read ${MANIFEST}: ${/** @type {Error} */ (e).message}`);
  }
  const branch = manifest?.traits?.repository?.defaultBranch;
  if (typeof branch !== "string") {
    throw new Exit(1, `${MANIFEST} lacks traits.repository.defaultBranch; re-run the Metastack skill to record it.`);
  }
  if (!isBranchName(branch, main)) {
    throw new Exit(1, `${MANIFEST} records ${JSON.stringify(branch)} as the default branch, which isn't a branch name.`);
  }
  return branch;
}

/** The branches checked out across all registered worktrees. @param {string} main */
function checkedOutBranches(main) {
  /** @type {(string | null)[]} */
  const out = [];
  for (const block of gitOk(["worktree", "list", "--porcelain"], main).split(/\n\n+/)) {
    const lines = block.split("\n");
    if (!lines.some((l) => l.startsWith("worktree "))) continue;
    const ref = lines.find((l) => l.startsWith("branch refs/heads/"));
    out.push(ref ? ref.slice("branch refs/heads/".length) : null);
  }
  return out;
}

/**
 * Fast-forwards local refs/heads/<defaultBranch> to origin/<defaultBranch> when it isn't
 * checked out in any worktree and has no local-only commits.
 * @param {string} main @param {string} defaultBranch @param {Iterable<string | null>} branches
 */
function fastForwardDefaultBranch(main, defaultBranch, branches) {
  for (const b of branches) {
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

/** @param {number} n */
const commits = (n) => (n === 1 ? "1 commit" : `${n} commits`);

function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.length === 1 && args[0] === "--check";
  if (args.length > 0 && !checkOnly) {
    throw new Exit(1, `usage: worktree-fresh.mjs [--check]  (got ${JSON.stringify(args.join(" "))})`);
  }

  const root = mainCheckout();
  const here = gitOk(["rev-parse", "--show-toplevel"], process.cwd());
  const defaultBranch = readDefaultBranch(root, here);

  if (git(["remote", "get-url", "origin"], root).status !== 0) {
    console.log("No origin remote; nothing to check.");
    return 0;
  }

  const fetched = git(["fetch", "-q", "--", "origin", defaultBranch], root);
  if (fetched.status !== 0) {
    console.warn(`warning: could not fetch ${defaultBranch} from origin; checking against the local tracking ref.\n${fetched.stderr.trim()}`);
  }

  const remoteRef = `refs/remotes/origin/${defaultBranch}`;
  const remote = git(["rev-parse", "--verify", "-q", remoteRef], root);
  if (remote.status !== 0) {
    console.log(`No origin/${defaultBranch} ref; nothing to check.`);
    return 0;
  }
  const remoteSha = remote.stdout.trim();

  if (!checkOnly && fastForwardDefaultBranch(root, defaultBranch, checkedOutBranches(root))) {
    console.log(`Fast-forwarded local ${defaultBranch} to origin/${defaultBranch}.`);
  }

  const headSha = gitOk(["rev-parse", "HEAD"], here);
  const sym = git(["symbolic-ref", "--short", "-q", "HEAD"], here);
  const branch = sym.status === 0 ? sym.stdout.trim() : "HEAD";

  if (headSha === remoteSha || git(["merge-base", "--is-ancestor", remoteSha, headSha], here).status === 0) {
    console.log(`Up to date with origin/${defaultBranch}.`);
    return 0;
  }

  const behind = Number(gitOk(["rev-list", "--count", `${headSha}..${remoteSha}`], here));

  if (git(["merge-base", "--is-ancestor", headSha, remoteSha], here).status === 0) {
    if (checkOnly) {
      throw new Exit(1, `${branch} is ${commits(behind)} behind origin/${defaultBranch}. Run \`node .metastack/worktree-fresh.mjs\` to fast-forward before starting work.`);
    }
    const dirty = gitOk(["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"], here);
    if (dirty !== "") {
      throw new Exit(1, `${branch} is ${commits(behind)} behind origin/${defaultBranch}, and the working tree has uncommitted changes. Stash or commit them, then run \`node .metastack/worktree-fresh.mjs\` or \`git rebase origin/${defaultBranch}\`.`);
    }
    gitOk(["merge", "--ff-only", "-q", remoteSha], here);
    console.log(`Fast-forwarded ${branch} to origin/${defaultBranch} (was ${commits(behind)} behind).`);
    return 0;
  }

  const ahead = Number(gitOk(["rev-list", "--count", `${remoteSha}..${headSha}`], here));
  throw new Exit(1, `${branch} has ${commits(ahead)} of its own and its base is ${commits(behind)} behind origin/${defaultBranch}. Run \`git rebase origin/${defaultBranch}\` before continuing or opening a pull request.`);
}

try {
  process.exitCode = main();
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`worktree-fresh: ${e.message}`);
  process.exitCode = e.code;
}
