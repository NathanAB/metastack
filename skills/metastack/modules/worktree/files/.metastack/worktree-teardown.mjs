#!/usr/bin/env node
// Lists the repository's linked worktrees and which ones are finished: clean,
// merged (or squash-merged) into the default branch, and with no running process
// inside. With --apply it removes those worktrees and their branches. It keeps
// everything else, including a branch that is pushed but not merged. The default
// branch comes from the Manifest, .metastack/manifest.json.
//
//   node .metastack/worktree-teardown.mjs [--apply]
//
// Without --apply it only reports. Exit codes: 0 done, 1 error.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MANIFEST = ".metastack/manifest.json";

/** @typedef {{ path: string, head: string, branch: string | null, locked: boolean }} Worktree */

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

/** @param {string} p */
function realpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** @param {string} main */
function readDefaultBranch(main) {
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(main, MANIFEST), "utf8"));
  } catch (e) {
    throw new Exit(1, `could not read ${MANIFEST}: ${/** @type {Error} */ (e).message}`);
  }
  const branch = manifest?.traits?.repository?.defaultBranch;
  if (typeof branch !== "string") {
    throw new Exit(1, `${MANIFEST} lacks traits.repository.defaultBranch; re-run the metastack skill to record it.`);
  }
  return branch;
}

/** Every worktree git knows, main checkout first. @param {string} main @returns {Worktree[]} */
function listWorktrees(main) {
  /** @type {Worktree[]} */
  const list = [];
  for (const block of gitOk(["worktree", "list", "--porcelain"], main).split(/\n\n+/)) {
    const lines = block.split("\n");
    const field = (/** @type {string} */ key) => lines.find((l) => l === key || l.startsWith(`${key} `))?.slice(key.length + 1);
    const wt = field("worktree");
    if (!wt || lines.includes("bare")) continue;
    const ref = field("branch");
    list.push({
      path: wt,
      head: field("HEAD") ?? "",
      branch: ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null,
      locked: lines.some((l) => l === "locked" || l.startsWith("locked ")),
    });
  }
  return list;
}

/** The working folders of all running processes, or null when they can't be read. @returns {string[] | null} */
function processCwds() {
  if (fs.existsSync("/proc/self/cwd")) {
    /** @type {string[]} */
    const cwds = [];
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        cwds.push(fs.readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        // another user's process, or one that just ended
      }
    }
    return cwds;
  }
  const r = spawnSync("lsof", ["-d", "cwd", "-Fn"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error || (r.status !== 0 && !r.stdout)) return null;
  return r.stdout
    .split("\n")
    .filter((l) => l.startsWith("n"))
    .map((l) => l.slice(1));
}

/** Why the worktree's HEAD counts as merged into def, or null. @param {string} main @param {string} head @param {string} def @param {string} defTree */
function mergedReason(main, head, def, defTree) {
  if (git(["merge-base", "--is-ancestor", head, def], main).status === 0) return `merged into ${def}`;
  const r = git(["merge-tree", "--write-tree", def, head], main);
  if (r.status === 0 && r.stdout.split("\n")[0] === defTree) return `squash-merged into ${def}`;
  return null;
}

function main() {
  const args = process.argv.slice(2);
  const apply = args.length === 1 && args[0] === "--apply";
  if (args.length > 0 && !apply) throw new Exit(1, `usage: worktree-teardown.mjs [--apply]  (got ${JSON.stringify(args.join(" "))})`);

  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], process.cwd());
  if (common.status !== 0) throw new Exit(1, "run this inside the repository.");
  const root = path.dirname(common.stdout.trim());
  const realRoot = realpath(root);
  const defaultBranch = readDefaultBranch(root);

  if (git(["remote", "get-url", "origin"], root).status === 0) {
    const fetched = git(["fetch", "-q", "origin"], root);
    if (fetched.status !== 0) console.warn(`warning: could not fetch from origin; judging by what is already here.\n${fetched.stderr.trim()}`);
  }
  gitOk(["worktree", "prune"], root);
  const remoteDef = `origin/${defaultBranch}`;
  const def = git(["rev-parse", "--verify", "-q", `refs/remotes/${remoteDef}`], root).status === 0 ? remoteDef : defaultBranch;
  const defTree = gitOk(["rev-parse", `${def}^{tree}`], root);

  const cwds = processCwds();
  if (cwds === null) console.warn("warning: could not see which processes are running, so every worktree counts as in use.");
  const realCwds = (cwds ?? []).map(realpath);

  let failed = false;
  for (const wt of listWorktrees(root)) {
    const real = realpath(wt.path);
    if (real === realRoot) continue;
    const rel = path.relative(realRoot, real);
    const shown = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : wt.path;

    /** @type {string[]} */
    const reasons = [];
    if (wt.locked) reasons.push("locked");
    const status = git(["status", "--porcelain"], wt.path);
    if (status.status !== 0) reasons.push("could not read its status");
    else if (status.stdout.trim() !== "") reasons.push("uncommitted changes");
    const merged = mergedReason(root, wt.head, def, defTree);
    if (!merged) reasons.push(`not merged into ${def}`);
    if (cwds === null) reasons.push("in use, perhaps: running processes could not be checked");
    else if (realCwds.some((c) => c === real || c.startsWith(real + path.sep))) reasons.push("in use by a running process");

    if (reasons.length > 0) {
      console.log(`keep    ${shown}  (${reasons.join("; ")})`);
      continue;
    }
    console.log(`remove  ${shown}  (${merged})`);
    if (!apply) continue;
    const removed = git(["worktree", "remove", wt.path], root);
    if (removed.status !== 0) {
      console.error(`  could not remove ${shown}:\n${removed.stderr.trim()}`);
      failed = true;
      continue;
    }
    if (wt.branch) {
      const deleted = git(["branch", "-D", wt.branch], root);
      if (deleted.status !== 0) {
        console.error(`  removed ${shown}, but could not delete the branch ${wt.branch}:\n${deleted.stderr.trim()}`);
        failed = true;
        continue;
      }
    }
    console.log(`  removed ${shown}${wt.branch ? ` and the branch ${wt.branch}` : ""}`);
  }

  if (!apply) console.log("Dry run: nothing was removed. Run again with --apply to remove the worktrees marked remove.");
  return failed ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`worktree-teardown: ${e.message}`);
  process.exitCode = e.code;
}
