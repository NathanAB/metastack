#!/usr/bin/env node
// Lists the worktrees in .worktrees/ and which ones are finished: clean, merged
// (or squash-merged) into the default branch, holding no ignored file an
// install or a build can't make again, and with no running process inside.
// With --apply it removes those worktrees and their branches. It keeps
// everything else, including a branch that is pushed but not merged, and never
// touches a worktree outside .worktrees/ or the default branch. The default
// branch and the ignored folders a build makes again (traits.repository.rebuildable)
// come from the Manifest, .metastack/manifest.json.
//
//   node .metastack/worktree-teardown.mjs [--apply]
//
// Without --apply it only reports and changes nothing. Exit codes: 0 done, 1 error.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MANIFEST = ".metastack/manifest.json";
const WORKTREES = ".worktrees";

/** @typedef {{ path: string, head: string, branch: string | null, locked: boolean, prunable: boolean }} Worktree */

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

/**
 * Whether an ignored path is one a tool made and no person writes, so teardown may delete it wherever it is.
 * A name alone proves that only for node_modules, which the install makes, and .DS_Store, which macOS's
 * Finder does. Any other folder needs the mark its tool leaves: a virtualenv's pyvenv.cfg, a cache's
 * CACHEDIR.TAG (https://bford.info/cachedir/), or nothing but .pyc files in __pycache__. A folder such as
 * build/ or dist/ goes only when the Manifest's traits.repository.rebuildable lists its path.
 * @param {string} abs
 */
function toolMade(abs) {
  const name = path.basename(abs);
  if (name === "node_modules" || name === ".DS_Store") return true;
  const st = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!st?.isDirectory()) return false;
  if (fs.existsSync(path.join(abs, "CACHEDIR.TAG"))) return true;
  if ((name === "venv" || name === ".venv") && fs.lstatSync(path.join(abs, "pyvenv.cfg"), { throwIfNoEntry: false })?.isFile()) return true;
  if (name === "__pycache__") return fs.readdirSync(abs).every((f) => f.endsWith(".pyc"));
  return false;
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

/** @param {string} main @returns {{ defaultBranch: string, rebuildable: string[] }} */
function readTraits(main) {
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile(main), "utf8"));
  } catch (e) {
    throw new Exit(1, `could not read ${MANIFEST}: ${/** @type {Error} */ (e).message}`);
  }
  const branch = manifest?.traits?.repository?.defaultBranch;
  if (typeof branch !== "string") {
    throw new Exit(1, `${MANIFEST} lacks traits.repository.defaultBranch; re-run the Metastack skill to record it.`);
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || git(["check-ref-format", "--branch", branch], main).status !== 0) {
    throw new Exit(1, `${MANIFEST} records ${JSON.stringify(branch)} as the default branch, which isn't a branch name.`);
  }
  const listed = manifest.traits.repository.rebuildable ?? [];
  // "dist/" names the same folder as "dist".
  const rebuildable = Array.isArray(listed) ? listed.map((p) => (typeof p === "string" ? p.replace(/\/$/, "") : p)) : listed;
  const isPath = (/** @type {unknown} */ p) =>
    typeof p === "string" && p !== "" && !p.startsWith("/") && !p.split("/").some((s) => s === "" || s === "." || s === "..");
  if (!Array.isArray(rebuildable) || !rebuildable.every(isPath)) {
    throw new Exit(1, `${MANIFEST}'s traits.repository.rebuildable must be a list of folder paths from the repository root, such as "dist" or "apps/web/build".`);
  }
  return { defaultBranch: branch, rebuildable };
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
      locked: field("locked") !== undefined,
      prunable: field("prunable") !== undefined,
    });
  }
  return list;
}

/**
 * The working folders of the running processes this user can see, and how many
 * other processes it can't (other users' and root's). Null when none can be read.
 * @returns {{ cwds: string[], unseen: number } | null}
 */
function processCwds() {
  if (fs.existsSync("/proc/self/cwd")) {
    /** @type {string[]} */
    const cwds = [];
    let unseen = 0;
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        cwds.push(fs.readlinkSync(`/proc/${pid}/cwd`));
      } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") unseen++;
      }
    }
    return { cwds, unseen };
  }
  const r = spawnSync("lsof", ["-d", "cwd", "-Fpn"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error || (r.status !== 0 && !r.stdout)) return null;
  const lines = r.stdout.split("\n");
  const seen = lines.filter((l) => l.startsWith("p")).length;
  const ps = spawnSync("ps", ["-A", "-o", "pid="], { encoding: "utf8" });
  const all = ps.status === 0 ? ps.stdout.split("\n").filter((l) => l.trim()).length : seen;
  return { cwds: lines.filter((l) => l.startsWith("n")).map((l) => l.slice(1)), unseen: Math.max(0, all - seen) };
}

/** Why the worktree's HEAD counts as merged into def, or null. @param {string} main @param {string} head @param {string} def @param {string} defTree */
function mergedReason(main, head, def, defTree) {
  if (git(["merge-base", "--is-ancestor", head, def], main).status === 0) return `merged into ${def}`;
  const r = git(["merge-tree", "--write-tree", def, head], main);
  if (r.status === 0 && r.stdout.split("\n")[0] === defTree) return `squash-merged into ${def}`;
  return null;
}

/**
 * The worktree's changes, untracked files included whatever status.showUntrackedFiles says,
 * and its ignored files split into those teardown may delete and those it would lose.
 * @param {string} main @param {string} dir @param {string[]} rebuildable
 */
function inspect(main, dir, rebuildable) {
  const r = git(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"], dir);
  if (r.status !== 0) return null;
  let changes = 0;
  /** @type {string[]} */
  const lost = [];
  const fields = r.stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    if (/^[RC]/.test(entry)) i++; // renames and copies carry the old path next
    if (!entry.startsWith("!! ")) {
      changes++;
      continue;
    }
    const rel = entry.slice(3).replace(/\/$/, "");
    if (rebuildable.some((p) => rel === p || rel.startsWith(`${p}/`))) continue;
    const here = path.join(dir, rel);
    if (toolMade(here)) continue;
    // A link create made points at the same path in the main checkout.
    if (fs.lstatSync(here).isSymbolicLink() && realpath(here) === realpath(path.join(main, rel))) continue;
    lost.push(rel);
  }
  return { changes, lost };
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

function main() {
  const args = process.argv.slice(2);
  const apply = args.length === 1 && args[0] === "--apply";
  if (args.length > 0 && !apply) throw new Exit(1, `usage: worktree-teardown.mjs [--apply]  (got ${JSON.stringify(args.join(" "))})`);

  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], process.cwd());
  if (common.status !== 0) throw new Exit(1, "run this inside the repository.");
  const root = path.dirname(common.stdout.trim());
  const realRoot = realpath(root);
  const realWorktrees = path.join(realRoot, WORKTREES) + path.sep;
  const { defaultBranch, rebuildable } = readTraits(root);
  // A missing worktree's folder can't be resolved, so resolve its parent: on macOS /var is /private/var.
  const managed = (/** @type {string} */ p) =>
    ((fs.existsSync(p) ? realpath(p) : path.join(realpath(path.dirname(p)), path.basename(p))) + path.sep).startsWith(realWorktrees);

  if (git(["remote", "get-url", "origin"], root).status === 0) {
    const fetched = git(["fetch", "-q", "--", "origin"], root);
    if (fetched.status !== 0) console.warn(`warning: could not fetch from origin; judging by what is already here.\n${fetched.stderr.trim()}`);
  }
  if (apply) {
    // Not `git worktree prune`: that drops the record of every missing worktree, outside .worktrees/ too.
    for (const wt of listWorktrees(root).filter((w) => w.prunable && !w.locked && managed(w.path))) {
      gitOk(["worktree", "remove", "--", wt.path], root);
      console.log(`pruned  ${wt.path}  (its folder was gone; git's record of it is dropped, the branch stays)`);
    }
    if (fastForwardDefaultBranch(root, defaultBranch, listWorktrees(root).map((w) => w.branch))) {
      console.log(`Fast-forwarded local ${defaultBranch} to origin/${defaultBranch}.`);
    }
  }
  const remoteDef = `origin/${defaultBranch}`;
  const def = git(["rev-parse", "--verify", "-q", `refs/remotes/${remoteDef}`], root).status === 0 ? remoteDef : defaultBranch;
  const defTree = gitOk(["rev-parse", `${def}^{tree}`], root);

  const procs = processCwds();
  if (procs === null) console.warn("warning: could not see which processes are running, so every worktree counts as in use.");
  else if (procs.unseen > 0) {
    console.log(`note: ${procs.unseen} running processes belong to other users or root, and teardown can't see their working folders.`);
  }
  const realCwds = (procs?.cwds ?? []).map(realpath);

  let failed = false;
  for (const wt of listWorktrees(root)) {
    const real = realpath(wt.path);
    if (real === realRoot) continue;
    const rel = path.relative(realRoot, real);
    const shown = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : wt.path;
    if (!managed(wt.path)) {
      console.log(`keep    ${shown}  (outside ${WORKTREES}/, so teardown leaves it alone)`);
      continue;
    }
    if (wt.prunable) {
      console.log(`remove  ${shown}  (its folder is gone; --apply drops git's record of it, the branch stays)`);
      continue;
    }

    /** @type {string[]} */
    const reasons = [];
    if (wt.locked) reasons.push("locked");
    if (wt.branch === defaultBranch) reasons.push("has the default branch checked out");
    const state = inspect(root, wt.path, rebuildable);
    if (!state) reasons.push("could not read its status");
    else {
      if (state.changes > 0) reasons.push("uncommitted changes");
      if (state.lost.length > 0) reasons.push(`ignored files an install or build won't make again: ${state.lost.join(", ")}`);
    }
    const merged = mergedReason(root, wt.head, def, defTree);
    if (!merged) reasons.push(`not merged into ${def}`);
    if (procs === null) reasons.push("in use, perhaps: running processes could not be checked");
    else if (realCwds.some((c) => c === real || c.startsWith(real + path.sep))) reasons.push("in use by a running process");

    if (reasons.length > 0) {
      console.log(`keep    ${shown}  (${reasons.join("; ")})`);
      continue;
    }
    console.log(`remove  ${shown}  (${merged})`);
    if (!apply) continue;
    // git refuses to remove a worktree that holds submodules unless forced, however clean it is. Every reason
    // to keep this one was checked above, a submodule's own changes included, so forcing loses nothing.
    const force = fs.existsSync(path.join(wt.path, ".gitmodules")) ? ["--force"] : [];
    const removed = git(["worktree", "remove", ...force, "--", wt.path], root);
    if (removed.status !== 0) {
      console.error(`  could not remove ${shown}:\n${removed.stderr.trim()}`);
      failed = true;
      continue;
    }
    if (wt.branch) {
      const deleted = git(["branch", "-D", "--", wt.branch], root);
      if (deleted.status !== 0) {
        console.error(`  removed ${shown}, but could not delete the branch ${wt.branch}:\n${deleted.stderr.trim()}`);
        failed = true;
        continue;
      }
    }
    console.log(`  removed ${shown}${wt.branch ? ` and the branch ${wt.branch}` : ""}`);
  }

  if (!apply) console.log("Dry run: nothing was changed. Run again with --apply to remove the worktrees marked remove.");
  return failed ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`worktree-teardown: ${e.message}`);
  process.exitCode = e.code;
}
