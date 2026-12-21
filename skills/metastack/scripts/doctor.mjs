#!/usr/bin/env node
// Looks for what is wrong with the setup: the machine's own parts, then each
// repository it is pointed at, with every worktree of each. It changes nothing
// unless --fix is passed, and then only touches a repository's own git setting
// for its hooks folder: it removes one that names a folder no checkout has, and
// moves one that keeps git off the machine's hooks in a set-up checkout to a key
// of Metastack's own, so that folder's hooks go on running after Metastack's.
//
//   node <this folder>/doctor.mjs [--fix] [<folder>...]
//
// With no folder it checks the repository the working directory is in. A
// folder that isn't a repository is searched for repositories, three levels deep.
//
// Exit codes: 0 nothing wrong, 1 something is wrong or the arguments are.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { checkout, defaultBranch, Exit, git, KEPT_HOOKS, machinePaths, MANIFEST, ownHooks, readMachineRecord, readTreeManifest, samePath, SCHEMA, SELF } from "./layout.mjs";
import { check as checkMachine } from "./machine.mjs";

const USAGE = "usage: metastack doctor [--fix] [<folder>...]";
/** How deep a folder that isn't a repository is searched for repositories. */
const DEPTH = 3;
/** Folders never worth searching for repositories. */
const SKIP = new Set(["node_modules", ".git", ".worktrees", "dist", "build", "target", ".venv", "vendor"]);
/** The 0.1.0 layout's files, each with the words that mark it as Metastack's. */
const OLD_FILES = [
  { path: "docs/agents/workflow.md", holds: "Metastack manages this file" },
  { path: ".githooks/pre-commit", holds: "Metastack manages this file" },
  { path: ".metastack/worktree-create.mjs" },
  { path: ".metastack/worktree-fresh.mjs" },
  { path: ".metastack/worktree-teardown.mjs" },
  { path: `.agents/skills/${SELF}/SKILL.md` },
];

/** @typedef {{ level: "wrong" | "note", text: string }} Finding */

/**
 * The repositories under these folders: each folder that is one, else those found inside it.
 * @param {string[]} folders @param {NodeJS.ProcessEnv} env @returns {string[]} main checkouts, each once
 */
export function findRepositories(folders, env) {
  /** @type {Map<string, string>} */
  const found = new Map();
  const add = (/** @type {string} */ dir) => {
    const at = checkout(dir, env);
    if (!at) return false;
    // A worktree belongs to its main checkout, which is where it is reported.
    const main = at.isWorktree ? path.dirname(at.commonDir) : at.root;
    if (fs.existsSync(main)) found.set(fs.realpathSync(main), main);
    return true;
  };
  const walk = (/** @type {string} */ dir, /** @type {number} */ depth) => {
    if (fs.existsSync(path.join(dir, ".git"))) return void add(dir);
    if (depth === 0) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) if (e.isDirectory() && !SKIP.has(e.name)) walk(path.join(dir, e.name), depth - 1);
  };
  for (const folder of folders) {
    if (!fs.existsSync(folder)) throw new Exit(1, `${folder} doesn't exist.`);
    if (!add(folder)) walk(folder, DEPTH);
  }
  return [...found.values()].sort();
}

/** @param {string} root @param {NodeJS.ProcessEnv} env @returns {{ path: string, branch: string | null, locked: boolean }[]} every checkout of the repository, the main one first */
function worktreesOf(root, env) {
  const r = git(["worktree", "list", "--porcelain"], root, { env });
  if (r.status !== 0) return [{ path: root, branch: null, locked: false }];
  return r.stdout
    .split("\n\n")
    .filter((block) => block.startsWith("worktree "))
    .map((block) => {
      const lines = block.split("\n");
      const branch = lines.find((l) => l.startsWith("branch "));
      return { path: lines[0].slice("worktree ".length), branch: branch ? branch.slice("branch refs/heads/".length) : null, locked: lines.some((l) => l.startsWith("locked")) };
    });
}

/** The schema of the settings file a checkout carries, or null. @param {string} dir */
function schemaAt(dir) {
  try {
    return readTreeManifest(dir)?.schema ?? null;
  } catch {
    return null;
  }
}

/** @param {string} root @param {string} ref @param {string} rel @param {NodeJS.ProcessEnv} env whether the ref holds this path */
const refHolds = (root, ref, rel, env) => git(["cat-file", "-e", `${ref}:${rel}`], root, { env }).status === 0;

/**
 * What is wrong in one repository, across all its worktrees.
 * @param {string} root the main checkout
 * @param {{ env: NodeJS.ProcessEnv, fix: boolean, tree?: string }} o `tree` is the checkout whose files are judged:
 *   the one doctor was run from when that is a worktree of this repository, so a branch can be checked before it merges
 * @returns {Finding[]}
 */
export function checkRepository(root, { env, fix, tree = root }) {
  /** @type {Finding[]} */
  const out = [];
  const wrong = (/** @type {string} */ text) => out.push({ level: "wrong", text });
  const note = (/** @type {string} */ text) => out.push({ level: "note", text });
  const at = checkout(root, env);
  if (!at) return [{ level: "wrong", text: "git can't read this repository." }];
  const base = defaultBranch(root, env);
  const hooksFolder = machinePaths(env).hooks;

  let manifest = null;
  try {
    manifest = readTreeManifest(tree);
  } catch (e) {
    wrong(/** @type {Error} */ (e).message);
  }
  const onDefault = base ? refHolds(root, base.ref, MANIFEST, env) : false;
  if (manifest?.schema === 1) wrong(`${MANIFEST} is in the layout of Metastack 0.1.0, which kept everything in the repository. Fix: ask your coding agent to set up Metastack here again.`);
  else if (manifest && manifest.schema !== SCHEMA) wrong(`${MANIFEST} has schema ${JSON.stringify(manifest.schema)}, which this copy of Metastack doesn't read. Fix: metastack update`);
  else if (!manifest && !onDefault) note("not set up with Metastack: it gets the skills and the workflow guide, and its own hooks run as before.");

  // The 0.1.0 layout's files outlive a conversion when someone edited them, and outlive a half-undone bootstrap.
  if (manifest?.schema !== 1) {
    const left = OLD_FILES.filter((f) => {
      const file = path.join(tree, f.path);
      return fs.existsSync(file) && (!f.holds || fs.readFileSync(file, "utf8").includes(f.holds));
    }).map((f) => f.path);
    if (left.length > 0) wrong(`files of the old per-repository layout are still here and nothing reads them: ${left.join(", ")}. Fix: delete them.`);
  }

  // A copy of a skill inside the repository can be the one a coding agent loads, in place of the machine's newer one.
  const mine = new Set(readMachineRecord(env)?.skills?.installed ?? []);
  for (const folder of [".agents/skills", ".claude/skills"]) {
    const dir = path.join(tree, folder);
    if (!fs.existsSync(dir)) continue;
    const copies = fs.readdirSync(dir).filter((name) => mine.has(name) || name === SELF);
    if (copies.length > 0) wrong(`${folder}/ holds its own copy of ${copies.length} skill${copies.length === 1 ? "" : "s"} this machine already has (${copies.slice(0, 4).join(", ")}${copies.length > 4 ? ", ..." : ""}), and a coding agent may load the older copy. Fix: delete them, and their entries in skills-lock.json.`);
  }

  // The repository's own hooks folder, per checkout: one that is missing means its own hooks silently don't run there.
  const trees = worktreesOf(root, env).filter((w) => fs.existsSync(w.path));
  const missing = [];
  /** Checkouts set up in the current layout that git keeps off the machine's hooks. */
  const pointed = [];
  let older = 0;
  for (const w of trees) {
    const here = checkout(w.path, env);
    if (!here) continue;
    const own = ownHooks(here, env);
    if (own.configured && !samePath(own.dir, hooksFolder)) {
      // A set-up checkout comes first: with its folder missing too, git runs nothing at all there.
      if (schemaAt(w.path) === SCHEMA) pointed.push({ w, own });
      else if (!fs.existsSync(own.dir)) missing.push({ w, own });
    }
    if (onDefault && !fs.existsSync(path.join(w.path, MANIFEST))) older++;
  }
  if (missing.length > 0) {
    const folder = missing[0].own.configured;
    // Safe to remove only when no checkout and no default branch has the folder: then nothing can be lost.
    const nowhere = missing.length === trees.length && !(base && !path.isAbsolute(folder ?? "") && refHolds(root, base.ref, String(folder), env));
    if (nowhere && fix) {
      for (const scope of ["--worktree", "--local"]) git(["config", scope, "--unset-all", "core.hooksPath"], root, { env });
      note(`fixed: removed the git setting that pointed hooks at ${folder}, a folder no checkout has.`);
    } else if (nowhere) {
      wrong(`git is told to run hooks from ${folder}, a folder no checkout of this repository has. Fix: metastack doctor --fix ${root}`);
    } else {
      note(`${missing.length} of ${trees.length} checkouts lack ${folder}, the folder this repository's own hooks are in, so those hooks don't run there. ${folder === ".husky/_" ? "husky's install step creates it, on a branch that still uses husky." : "Their branches are older than the folder."}`);
    }
  }
  if (pointed.length > 0) {
    const folder = pointed[0].own.configured;
    const says = `this repository's own git settings point ${pointed.length} of its ${trees.length} checkout${trees.length === 1 ? "" : "s"} at the hooks in ${folder}, so git doesn't run Metastack's hooks there: no new worktree is set up, and a commit is checked only if a hook in ${folder} hands over.`;
    // Taking the setting away on a machine where git has no Hook Folder to fall back on would switch the checks off.
    const global = git(["config", "--global", "--get", "core.hooksPath"], root, { env }).stdout.trim();
    const ready = global !== "" && samePath(path.resolve(global.startsWith("~/") ? path.join(machinePaths(env).home, global.slice(2)) : global), hooksFolder) && fs.existsSync(path.join(hooksFolder, "pre-commit"));
    if (!fix) {
      // The fix reaches every checkout that shares the setting, not only the ones counted above: say so before it is run.
      const sharedBy = pointed.some(({ own }) => own.scope === "local") && trees.length > 1 ? ` The setting is shared by all ${trees.length} checkouts, so the fix changes it for all of them: each then runs Metastack's hooks first and the hooks in ${folder} after, as before.` : "";
      wrong(`${says}${sharedBy} Fix: metastack doctor --fix ${root}, which keeps the hooks in ${folder} running after Metastack's.`);
    } else if (!ready) {
      wrong(`${says} Nothing was changed, since git on this machine isn't using Metastack's hooks. Fix: metastack setup, then metastack doctor --fix ${root}`);
    } else {
      // The setting moves to a key of Metastack's own, in the scope it was in: the checkout's alone, then the one
      // every checkout shares. Git then runs the Hook Folder, which goes on running that folder's hooks after its own.
      const move = (/** @type {string} */ scope, /** @type {string} */ dir, /** @type {string} */ value) => {
        if (git(["config", scope, KEPT_HOOKS, value], dir, { env }).status === 0) git(["config", scope, "--unset-all", "core.hooksPath"], dir, { env });
      };
      const still = () =>
        pointed.flatMap(({ w }) => {
          const here = checkout(w.path, env);
          const own = here ? ownHooks(here, env) : null;
          return own?.configured && !samePath(own.dir, hooksFolder) ? [{ w, own }] : [];
        });
      for (const { w, own } of still()) if (own.scope === "worktree" && own.configured) move("--worktree", w.path, own.configured);
      const shared = still().find(({ own }) => own.scope === "local");
      if (shared?.own.configured) move("--local", root, shared.own.configured);
      const left = still();
      if (left.length === 0) note(`fixed: git now runs Metastack's hooks in the ${pointed.length === 1 ? "checkout" : `${pointed.length} checkouts`} this repository's own settings pointed at ${folder}. The hooks in ${folder} still run, after Metastack's: the setting is kept as ${KEPT_HOOKS}.`);
      else wrong(`${says} The setting couldn't be moved in ${left[0].w.path}. Fix: in that folder, git config ${KEPT_HOOKS} ${folder} && git config --unset-all core.hooksPath`);
    }
  }
  if (older > 0) note(`${older} of ${trees.length} checkouts are on branches older than this repository's Metastack setup, so its commit checks don't run in them until each is rebased onto ${base?.ref}.`);
  if (trees.length > 15) note(`${trees.length - 1} worktrees. See which are finished: metastack worktree clean`);
  return out;
}

/**
 * @param {{ folders: string[], fix: boolean, env?: NodeJS.ProcessEnv, cwd?: string, log?: (line: string) => void }} o
 * @returns {number} the exit code
 */
export function doctor({ folders, fix, env = process.env, cwd = process.cwd(), log = console.log }) {
  log("This machine:");
  let wrong = checkMachine({ env, log: (line) => log(`  ${line}`) });

  const here = checkout(cwd, env);
  const repos = findRepositories(folders.length > 0 ? folders : here ? [here.root] : [], env);
  if (repos.length === 0 && folders.length > 0) log("\nNo repository found in the folders given.");
  for (const root of repos) {
    // Run from a worktree, it is that worktree's files that are judged: its branch may be the one that fixes them.
    const tree = here?.isWorktree && samePath(path.dirname(here.commonDir), root) ? here.root : root;
    const findings = checkRepository(root, { env, fix, tree });
    log(tree === root ? `\n${root}:` : `\n${root}, as the worktree ${tree} has it:`);
    if (findings.length === 0) log("  ok");
    for (const f of findings) log(`  ${f.level === "wrong" ? "wrong  " : "note   "}${f.text}`);
    wrong += findings.filter((f) => f.level === "wrong").length;
  }
  log(wrong === 0 ? "\nNothing is wrong." : `\n${wrong} thing${wrong === 1 ? " is" : "s are"} wrong. Each line above marked "wrong" ends with its fix.`);
  return wrong === 0 ? 0 : 1;
}

function main() {
  const args = process.argv.slice(2);
  const unknown = args.find((a) => a.startsWith("-") && a !== "--fix");
  if (unknown) throw new Exit(1, `${unknown} isn't an option.\n${USAGE}`);
  return doctor({ folders: args.filter((a) => a !== "--fix").map((a) => path.resolve(a)), fix: args.includes("--fix") });
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    console.error(`metastack: ${e.message}`);
    process.exitCode = e.code;
  }
}
