#!/usr/bin/env node
// The Hook Dispatcher: what every hook in the Hook Folder starts, for every
// commit, checkout and push in every repository and worktree on the machine.
//
//   node hook.mjs <hook name> [git's own arguments]
//
// It runs the checks the checkout's Manifest names, then the repository's own
// hook of the same name, so a hook runner the repository already has keeps
// working. A repository with no Manifest gets only its own hooks, and nothing
// here may stop git there. It starts as few git processes as it can, since
// each one is paid on every commit on the machine.
//
// Exit codes: 0 carry on, anything else is the status of the check or hook
// that refused.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Exit, MANIFEST, SCHEMA, checkout, git, machinePaths, ownHooks, readDefaultManifest, readTreeManifest, samePath } from "./layout.mjs";

/** @typedef {{ name: string, run: string, fix?: string }} Check */

/**
 * What a failing check stops, by hook. A hook left out runs after the fact:
 * git ignores its status, so its checks can report but refuse nothing.
 * @type {Record<string, string>}
 */
const REFUSES = {
  "pre-commit": "commit",
  "pre-merge-commit": "commit",
  "prepare-commit-msg": "commit",
  "commit-msg": "commit",
  "pre-push": "push",
  "pre-rebase": "rebase",
  "applypatch-msg": "patch",
  "pre-applypatch": "patch",
  "pre-auto-gc": "cleanup",
};

/** The hooks git hands a list on stdin. */
const READS_STDIN = ["pre-push", "post-rewrite"];

/**
 * Set for the repository's own hook to the pid of the dispatcher that started
 * it. A dispatcher whose parent is that pid was started as the own hook itself
 * (a copy of, or a link to, a Hook Folder script) and would start itself
 * again without end. One started by a git command the own hook ran has git as
 * its parent, and runs as usual.
 */
const STARTED_BY = "METASTACK_HOOK_PARENT";

/**
 * Set by the hand-over file a repository moved off 0.1.0 keeps at .githooks/pre-commit. Git, or a hook runner's
 * line, reaches that file in a checkout whose git settings still point at the repository's own hooks folder, where
 * git never starts a Hook Folder script itself. The checks run; the repository's own hook is the caller, so it isn't
 * started again.
 */
const FROM_OWN_HOOK = "METASTACK_FROM_OWN_HOOK";

const say = (/** @type {string} */ line) => process.stderr.write(`metastack: ${line}\n`);

/**
 * The checks a schema 2 Manifest names, by hook. The Manifest is a file a
 * person can edit, so this is where its shape is checked.
 * @param {any} manifest @param {string} file how to name the Manifest in a message
 * @returns {Record<string, Check[]>}
 */
function checksOf(manifest, file) {
  const checks = manifest.checks ?? {};
  if (typeof checks !== "object" || Array.isArray(checks)) throw new Exit(1, `${file} has a "checks" that isn't a list of checks for each hook`);
  for (const [hook, list] of Object.entries(checks)) {
    const ok = Array.isArray(list) && list.every((c) => c && typeof c === "object" && c.name && typeof c.name === "string" && c.run && typeof c.run === "string" && (c.fix === undefined || typeof c.fix === "string"));
    if (!ok) throw new Exit(1, `${file} has a "checks.${hook}" that isn't a list of { "name", "run", "fix" }`);
  }
  return checks;
}

/** @param {string} name @param {Check} check */
function refusal(name, check) {
  const what = REFUSES[name];
  if (!what) return `the ${check.name} check failed in ${name}. ${check.fix ?? "Fix what it names above."}`;
  const again = what === "commit" ? "Fix what it names above, stage the fix, and commit again." : "Fix what it names above and try again.";
  return `${what} refused by the ${check.name} check. ${check.fix ?? again}`;
}

/** @param {string} file whether git would run it as a hook */
function runnable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Runs one program with the hook's own output streams and returns its exit status.
 * @param {string} file @param {string[]} args
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, stdin: Buffer | null }} o `stdin` is what git handed the hook,
 *   when more than one program has to read it; null lets the program read git's pipe itself.
 */
function run(file, args, { cwd, env, stdin }) {
  /** @type {import("node:child_process").SpawnSyncOptions} */
  const opts = { cwd, env, stdio: [stdin ? "pipe" : "inherit", "inherit", "inherit"], ...(stdin && { input: stdin }) };
  let r = spawnSync(file, args, opts);
  // Git runs a hook that has no interpreter line through the shell, so a hook that worked under git still does.
  if (/** @type {NodeJS.ErrnoException | undefined} */ (r.error)?.code === "ENOEXEC") r = spawnSync("sh", [file, ...args], opts);
  // A program that exits without reading its stdin leaves an error beside a real status: the status is what counts.
  if (r.status === null && r.error) {
    say(`${file} could not be started: ${r.error.message}`);
    return 1;
  }
  return r.status ?? 1;
}

/**
 * Tells a branch cut before the repository was bootstrapped that the checks
 * its default branch names aren't running on it. Only a note: the branch has
 * none of the tool settings those checks need, so they can't run here.
 * @param {string} name @param {string} root @param {NodeJS.ProcessEnv} env
 */
function noteOlderBranch(name, root, env) {
  try {
    const d = readDefaultManifest(root, env);
    if (d?.manifest?.schema !== SCHEMA || !checksOf(d.manifest, `${d.ref}:${MANIFEST}`)[name]?.length) return;
    say(`this branch is older than this repository's Metastack setup, so its commit checks aren't running. Rebase onto ${d.ref} to get them.`);
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    say(`${e.message}.`);
  }
}

/**
 * Sets a new linked worktree up, whichever tool made it: git runs
 * post-checkout for `git worktree add`, with all zeros as the commit it came from.
 * @param {any} tree the Manifest the checkout carries, or null
 * @param {{ root: string }} at @param {NodeJS.ProcessEnv} env
 */
function setUpWorktree(tree, at, env) {
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "worktree.mjs");
  if (!fs.existsSync(script)) return;
  let manifest = tree;
  try {
    manifest ??= readDefaultManifest(at.root, env)?.manifest;
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    say(`${e.message}, so this new worktree wasn't set up.`);
    return;
  }
  if (!Array.isArray(manifest?.modules) || !manifest.modules.includes("worktree")) return;
  // Its stdout goes to stderr, since a tool that made the worktree may be reading git's own output.
  // Its status is dropped: git has made the worktree by now, and a failed setup says so itself.
  spawnSync(process.execPath, [script, "setup", "--from-hook"], { cwd: at.root, env, stdio: ["inherit", 2, "inherit"] });
}

/**
 * Runs one hook: Metastack's checks for the checkout, then the repository's own hook.
 * @param {{ name: string, args?: string[], cwd?: string, env?: NodeJS.ProcessEnv }} o `args` are git's own for the hook
 * @returns {number} the exit code git should get
 */
export function dispatch({ name, args = [], cwd = process.cwd(), env = process.env }) {
  // STARTED_BY holds the dispatcher's process id, a colon, and the checkout it ran for.
  const started = env[STARTED_BY] ?? "";
  if (started.split(":")[0] === String(process.ppid)) return 0;
  const fromOwnHook = env[FROM_OWN_HOOK] === "1";
  // Nothing a check or hook starts is the hand-over itself.
  if (fromOwnHook) env = Object.fromEntries(Object.entries(env).filter(([key]) => key !== FROM_OWN_HOOK));

  let at = checkout(cwd, env);
  // Reached through this checkout's own hook, which a dispatcher started after it ran the checks itself. A commit
  // that such a hook makes in another repository is not that: its checks still have to run.
  if (fromOwnHook && at && started.includes(":") && samePath(started.slice(started.indexOf(":") + 1), at.root)) return 0;
  /** The Manifest the checkout carries; null with none; undefined when it can't be read. @type {any} */
  let tree = null;
  /** @type {Check[]} */
  let checks = [];
  /** The hook a schema 1 Manifest's branch carries. @type {string | null} */
  let legacy = null;
  if (at) {
    try {
      tree = readTreeManifest(at.root);
      if (!tree) {
        // Only on a commit: naming the default branch takes several git processes.
        if (name === "pre-commit") noteOlderBranch(name, at.root, env);
      } else if (tree.schema === SCHEMA) checks = checksOf(tree, MANIFEST)[name] ?? [];
      else if (tree.schema === 1) legacy = path.join(at.root, ".githooks", name);
      else throw new Exit(1, `${MANIFEST} has schema ${JSON.stringify(tree.schema)}, and this copy of Metastack reads schema 1 and ${SCHEMA}: ask your agent to update Metastack`);
    } catch (e) {
      if (!(e instanceof Exit)) throw e;
      tree = undefined;
      if (name === "pre-commit") {
        say(`commit refused: ${e.message}. This repository's commit checks can't run until that is fixed.`);
        return 1;
      }
      say(`${e.message}, so this repository's checks didn't run for ${name}.`);
    }
  } else {
    // A bare repository has no checkout and so no Manifest, but its own hooks still have to run.
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd, { env });
    if (common.status !== 0 || !common.stdout.trim()) return 0;
    at = { root: cwd, gitDir: common.stdout.trim(), commonDir: common.stdout.trim(), isWorktree: false };
  }

  const own = ownHooks(at, env);
  const ownHook = path.join(own.dir, name);
  // A repository whose own git settings name the Hook Folder has no hooks of its own to pass on to.
  const passes = !fromOwnHook && !samePath(own.dir, machinePaths(env).hooks) && runnable(ownHook);
  // The hook of 0.1.0 lives on the branch. When the repository's own git settings already point at it, it runs once, below.
  // With a hook runner recorded (husky, lefthook), 0.1.0 had the runner's own hook call it, so it runs below too.
  // A checkout where the runner's hook isn't there, such as one that never ran the install, still gets it here.
  if (legacy && (!runnable(legacy) || (passes && (samePath(legacy, ownHook) || tree?.traits?.repository?.hookRunner)))) legacy = null;

  // Git's pipe can be read once, so with more than one reader each gets a copy.
  const stdin = READS_STDIN.includes(name) && checks.length + (legacy ? 1 : 0) + (passes ? 1 : 0) > 1 ? fs.readFileSync(0) : null;
  let failed = 0;
  for (const check of checks) {
    // The hook's name and git's arguments reach the command as $0 and $1 onward: commit-msg gets the message file that way.
    if (run("sh", ["-c", check.run, name, ...args], { cwd: at.root, env: { ...env, METASTACK_HOOK: name }, stdin }) === 0) continue;
    say(refusal(name, check));
    if (REFUSES[name]) return 1;
    failed = 1;
    break;
  }
  if (legacy) {
    const status = run(legacy, args, { cwd: at.root, env, stdin });
    if (status !== 0) return status;
  }

  if (tree !== undefined && name === "post-checkout" && at.isWorktree && args[2] === "1" && /^0+$/.test(args[0] ?? "")) setUpWorktree(tree, at, env);

  if (passes) return run(ownHook, args, { cwd, env: { ...env, [STARTED_BY]: `${process.pid}:${at.root}` }, stdin }) || failed;
  return failed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [name, ...args] = process.argv.slice(2);
  if (!name) {
    say("usage: node hook.mjs <hook name> [git's own arguments]");
    process.exitCode = 1;
  } else {
    try {
      process.exitCode = dispatch({ name, args });
    } catch (e) {
      // A fault in Metastack itself must not stop every commit on the machine: say so and let git carry on.
      say(`the ${name} hook stopped inside Metastack, so its checks and this repository's own ${name} hook may not have run: ${/** @type {Error} */ (e).message}`);
      process.exitCode = 0;
    }
  }
}
