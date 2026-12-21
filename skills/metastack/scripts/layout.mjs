// Where the Machine Setup lives, which Harnesses it reaches, and how a
// repository's Manifest and its own git hooks are found from any checkout.
// Every other script reads these from here, so each path is written once.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Metastack's own skill name: its folder under a skills folder. */
export const SELF = "metastack";
export const MANIFEST = ".metastack/manifest.json";
/** The Manifest schema this revision writes. Schema 1 is the per-repository layout of 0.1.0. */
export const SCHEMA = 2;

export class Exit extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Runs git and returns its result. Never throws on a non-zero exit.
 * @param {string[]} args @param {string} cwd @param {{ env?: NodeJS.ProcessEnv, input?: string }} [opts]
 */
export function git(args, cwd, { env = process.env, input } = {}) {
  const r = spawnSync("git", args, { cwd, env, input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: (r.stderr ?? "") + (r.error ? r.error.message : "") };
}

/**
 * Every path of the Machine Setup. METASTACK_HOME moves the folder Metastack
 * owns, for tests and for a maintainer who keeps dotfiles elsewhere.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function machinePaths(env = process.env) {
  const home = env.HOME || os.homedir();
  const root = env.METASTACK_HOME || path.join(home, ".metastack");
  return {
    home,
    root,
    /** The Machine Record. */
    record: path.join(root, "machine.json"),
    /** The Hook Folder git's machine-wide core.hooksPath names. */
    hooks: path.join(root, "hooks"),
    /** The Skill Store: a folder the skills CLI treats as a project, holding every Upstream Skill at its pin. */
    store: path.join(root, "store"),
    /** Where the Skill Store keeps each skill's files. */
    storeSkills: path.join(root, "store", ".agents", "skills"),
    /** The rendered workflow guide, the one each Harness's instruction file carries. */
    guide: path.join(root, "workflow.md"),
    /** Holds the `metastack` command. */
    bin: path.join(root, "bin"),
    /** Where `npx skills add NathanAB/metastack -g` puts Metastack itself. */
    pkg: path.join(home, ".agents", "skills", SELF),
  };
}

/**
 * The Harnesses the Machine Setup reaches: where each reads machine-wide
 * skills and its machine-wide instruction file. The skill folders follow the
 * skills CLI's own agent table (its `globalSkillsDir`); `null` means the
 * Harness reads the universal folder. A Harness is set up only when `present`.
 * `copies`: the Harness refuses to read a skill through a link that leaves its
 * own folder, so its skill folder gets real copies. `limit`: the most bytes of
 * its instruction file the Harness reads.
 * @typedef {{ id: string, name: string, present: (home: string, env: NodeJS.ProcessEnv) => boolean,
 *   skills: ((home: string, env: NodeJS.ProcessEnv) => string) | null,
 *   instructions: ((home: string, env: NodeJS.ProcessEnv) => string) | null,
 *   copies?: boolean, limit?: number }} Harness
 * @type {Harness[]}
 */
/** The user's config folder, as opencode and Zed find it. */
const configHome = (/** @type {string} */ home, /** @type {NodeJS.ProcessEnv} */ env) => env.XDG_CONFIG_HOME || path.join(home, ".config");
/** Zed's config folder: always ~/.config/zed on macOS, the XDG folder elsewhere. */
const zedHome = (/** @type {string} */ home, /** @type {NodeJS.ProcessEnv} */ env) => path.join(process.platform === "darwin" ? path.join(home, ".config") : configHome(home, env), "zed");

export const HARNESSES = [
  { id: "universal", name: "any coding agent that reads ~/.agents/skills", present: () => true, skills: (home) => path.join(home, ".agents", "skills"), instructions: null },
  {
    id: "claude-code",
    name: "Claude Code",
    present: (home, env) => fs.existsSync(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude")),
    skills: (home, env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "skills"),
    instructions: (home, env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"), "CLAUDE.md"),
  },
  {
    id: "codex",
    name: "Codex",
    present: (home, env) => fs.existsSync(env.CODEX_HOME || path.join(home, ".codex")),
    skills: null,
    instructions: (home, env) => path.join(env.CODEX_HOME || path.join(home, ".codex"), "AGENTS.md"),
  },
  {
    id: "antigravity",
    name: "Antigravity",
    present: (home) => fs.existsSync(path.join(home, ".gemini", "antigravity")) || fs.existsSync(path.join(home, ".gemini", "config")),
    skills: (home) => path.join(home, ".gemini", "config", "skills"),
    instructions: (home) => path.join(home, ".gemini", "config", "AGENTS.md"),
    // Antigravity 2.42 answers "Permission denied ... system protection boundary" for a skill file reached through a link out of this folder.
    copies: true,
    // Its own rules guide: a rule file is cut off at 24,000 bytes.
    limit: 24000,
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    present: (home) => fs.existsSync(path.join(home, ".gemini", "settings.json")),
    skills: (home) => path.join(home, ".gemini", "skills"),
    instructions: (home) => path.join(home, ".gemini", "GEMINI.md"),
  },
  { id: "cursor", name: "Cursor", present: (home) => fs.existsSync(path.join(home, ".cursor")), skills: (home) => path.join(home, ".cursor", "skills"), instructions: null },
  {
    id: "github-copilot",
    name: "GitHub Copilot",
    present: (home) => fs.existsSync(path.join(home, ".copilot")),
    skills: (home) => path.join(home, ".copilot", "skills"),
    instructions: (home) => path.join(home, ".copilot", "copilot-instructions.md"),
  },
  // opencode and Zed read skills from the universal folder.
  {
    id: "opencode",
    name: "opencode",
    present: (home, env) => fs.existsSync(path.join(configHome(home, env), "opencode")),
    skills: null,
    instructions: (home, env) => path.join(configHome(home, env), "opencode", "AGENTS.md"),
  },
  { id: "zed", name: "Zed", present: (home, env) => fs.existsSync(zedHome(home, env)), skills: null, instructions: (home, env) => path.join(zedHome(home, env), "AGENTS.md") },
];

/** @param {string} home @param {NodeJS.ProcessEnv} env @returns {string[]} the skill folders that get real copies, of every Harness */
export function copiedSkillFolders(home, env) {
  return HARNESSES.flatMap((h) => (h.copies && h.skills ? [h.skills(home, env)] : []));
}

/** @param {NodeJS.ProcessEnv} [env] @returns {Harness[]} the Harnesses found on this machine */
export function presentHarnesses(env = process.env) {
  const { home } = machinePaths(env);
  return HARNESSES.filter((h) => h.present(home, env));
}

/**
 * The hooks the Hook Folder answers: every hook git runs for a person's own
 * action, and the ones a push into a local repository runs. Hooks git runs on
 * every ref or index change (reference-transaction, post-index-change,
 * fsmonitor-watchman) are left out: starting a process for each would slow
 * every git command. A repository that uses one of those has to name its own
 * hooks folder for it.
 */
export const HOOKS = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "post-rewrite",
  "pre-auto-gc",
  "sendemail-validate",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "push-to-checkout",
];

/**
 * The checkout `cwd` is in: its root, its own git folder, and the git folder
 * all its worktrees share. Null outside a working tree.
 * @param {string} cwd @param {NodeJS.ProcessEnv} [env]
 */
export function checkout(cwd, env = process.env) {
  const r = git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"], cwd, { env });
  if (r.status !== 0) return null;
  const [root, gitDir, commonDir] = r.stdout.trimEnd().split("\n");
  if (!root || !gitDir || !commonDir) return null;
  return { root, gitDir, commonDir, isWorktree: path.resolve(gitDir) !== path.resolve(commonDir) };
}

/** @param {string} file @param {string} text */
function parseManifest(file, text) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Exit(1, `${file} is not valid JSON: ${/** @type {Error} */ (e).message}`);
  }
}

/**
 * The Manifest this checkout carries, of any schema, or null when it has none.
 * @param {string} root the checkout's root @returns {any}
 */
export function readTreeManifest(root) {
  const file = path.join(root, MANIFEST);
  if (!fs.existsSync(file)) return null;
  return parseManifest(MANIFEST, fs.readFileSync(file, "utf8"));
}

/**
 * The repository's default branch as git can name it from here: the remote's
 * when a remote is known, else a local `main` or `master`. Null when neither exists.
 * @param {string} cwd @param {NodeJS.ProcessEnv} [env] @returns {{ ref: string, branch: string, remote: boolean } | null}
 */
export function defaultBranch(cwd, env = process.env) {
  // One git process: this runs inside every pre-commit hook on the machine.
  const names = ["refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"];
  const r = git(["for-each-ref", "--format=%(refname) %(symref)", ...names], cwd, { env });
  if (r.status !== 0) return null;
  const refs = new Map(r.stdout.split("\n").filter(Boolean).map((line) => /** @type {[string, string]} */ (line.split(" "))));
  const remote = (/** @type {string} */ full) => ({ ref: full.replace("refs/remotes/", ""), branch: full.replace("refs/remotes/origin/", ""), remote: true });
  const head = refs.get("refs/remotes/origin/HEAD");
  if (head?.startsWith("refs/remotes/origin/")) return remote(head);
  for (const full of names.slice(1, 3)) if (refs.has(full)) return remote(full);
  for (const full of names.slice(3)) if (refs.has(full)) return { ref: full.replace("refs/heads/", ""), branch: full.replace("refs/heads/", ""), remote: false };
  return null;
}

/**
 * The Manifest on the default branch, read from git's objects, so a checkout
 * of an older branch still learns the repository's settings. Null when the
 * default branch has none or can't be named.
 * @param {string} cwd @param {NodeJS.ProcessEnv} [env] @returns {{ manifest: any, ref: string } | null}
 */
export function readDefaultManifest(cwd, env = process.env) {
  const d = defaultBranch(cwd, env);
  if (!d) return null;
  const shown = git(["show", `${d.ref}:${MANIFEST}`], cwd, { env });
  if (shown.status !== 0) return null;
  return { manifest: parseManifest(`${d.ref}:${MANIFEST}`, shown.stdout), ref: d.ref };
}

/**
 * The repository's settings for a checkout: the Manifest it carries, else the
 * default branch's. `from` says which, so a caller can tell a branch cut
 * before the repository was bootstrapped ("default") from one that has its own.
 * @param {string} root @param {NodeJS.ProcessEnv} [env]
 * @returns {{ manifest: any, from: "tree" | "default", ref?: string } | null}
 */
export function repoSettings(root, env = process.env) {
  const tree = readTreeManifest(root);
  if (tree) return { manifest: tree, from: "tree" };
  const d = readDefaultManifest(root, env);
  return d ? { manifest: d.manifest, from: "default", ref: d.ref } : null;
}

/**
 * Where a repository's own git settings keep its hooks folder once `metastack doctor --fix` has moved it out of
 * `core.hooksPath`, which would keep git off the Hook Folder. The Hook Dispatcher still runs that folder's hooks.
 */
export const KEPT_HOOKS = "metastack.hooksPath";

/**
 * The repository's own hooks folder for a checkout: the one its own git settings name in `core.hooksPath`, else the
 * one doctor moved to KEPT_HOOKS, else `.git/hooks`. `configured` is the `core.hooksPath` value, which is what
 * git itself goes by, and `scope` says whether the checkout alone has it or every checkout shares it.
 * @param {Checkout} at @param {NodeJS.ProcessEnv} [env]
 * @returns {{ dir: string, configured: string | null, scope: "worktree" | "local" | null, kept: string | null }}
 */
export function ownHooks(at, env = process.env) {
  // --show-scope lists every value with where it is set, in one git process. Git prints a key in lower case.
  const r = git(["config", "--show-scope", "--get-regexp", "^(core|metastack)\\.hookspath$"], at.root, { env });
  /** @type {Record<string, Map<string, string>>} */
  const set = { "core.hookspath": new Map(), [KEPT_HOOKS.toLowerCase()]: new Map() };
  for (const line of r.stdout.split("\n")) {
    const [scope, rest = ""] = line.split("\t");
    const space = rest.indexOf(" ");
    const key = space < 0 ? rest : rest.slice(0, space);
    if (set[key] && space > 0) set[key].set(scope, rest.slice(space + 1));
  }
  const pick = (/** @type {Map<string, string>} */ m) => (m.get("worktree") ? /** @type {const} */ (["worktree", m.get("worktree")]) : m.get("local") ? /** @type {const} */ (["local", m.get("local")]) : null);
  const resolve = (/** @type {string} */ value) => path.resolve(at.root, value.startsWith("~/") ? path.join(machinePaths(env).home, value.slice(2)) : value);
  const core = pick(set["core.hookspath"]);
  if (core) return { dir: resolve(String(core[1])), configured: String(core[1]), scope: core[0], kept: null };
  const kept = pick(set[KEPT_HOOKS.toLowerCase()]);
  if (kept) return { dir: resolve(String(kept[1])), configured: null, scope: null, kept: String(kept[1]) };
  return { dir: path.join(at.commonDir, "hooks"), configured: null, scope: null, kept: null };
}

/**
 * The hooks folder git uses in this checkout, as an absolute path, or null
 * when git falls back to `.git/hooks`.
 * @param {string} root @param {NodeJS.ProcessEnv} [env]
 */
export function effectiveHooksPath(root, env = process.env) {
  const r = git(["config", "--get", "core.hooksPath"], root, { env });
  const value = r.status === 0 ? r.stdout.trim() : "";
  if (!value) return null;
  return path.resolve(root, value.startsWith("~/") ? path.join(machinePaths(env).home, value.slice(2)) : value);
}

/** @param {string} a @param {string} b whether two paths name the same existing folder or file */
export function samePath(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

/**
 * The Machine Record, or null before the first Machine Setup. Each script owns
 * one key of it: `skills` (skills.mjs), and `choices`, `guide` and `wired` (machine.mjs).
 * @param {NodeJS.ProcessEnv} [env] @returns {any}
 */
export function readMachineRecord(env = process.env) {
  const { record } = machinePaths(env);
  if (!fs.existsSync(record)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(record, "utf8"));
  } catch (e) {
    throw new Exit(1, `${record} is not valid JSON: ${/** @type {Error} */ (e).message}`);
  }
  if (parsed?.schema !== 1) throw new Exit(1, `${record} has schema ${JSON.stringify(parsed?.schema)}; this copy of Metastack reads schema 1.`);
  return parsed;
}

/** Writes the Machine Record, creating Metastack's folder when it is new. @param {Record<string, unknown>} record @param {NodeJS.ProcessEnv} [env] */
export function writeMachineRecord(record, env = process.env) {
  const file = machinePaths(env).record;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify({ ...record, schema: 1 }, null, 2) + "\n";
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text);
}

/** Where 0.1.0 kept the hook that ran a repository's commit checks. */
export const OLD_HOOK = ".githooks/pre-commit";

/**
 * What a repository moved off 0.1.0 keeps at OLD_HOOK. A checkout whose git settings still name .githooks, and a
 * hook runner's line that still runs this file, reach it where git starts no Hook Folder script itself, so it
 * hands the commit to the Hook Folder. Without it such a checkout would commit with no checks and say nothing.
 */
export const HAND_OVER = `#!/bin/sh
# Metastack wrote this file when it moved this repository off Metastack 0.1.0.
# Git reaches it only in a checkout whose git settings still point at this folder, or through a line a hook
# runner kept. It hands the commit to Metastack on this machine, which runs the checks in .metastack/manifest.json.
# Delete it once \`metastack doctor\` reports no checkout that still needs it.
name=$(basename "$0")
hook="\${METASTACK_HOME:-$HOME/.metastack}/hooks/$name"
[ -x "$hook" ] && METASTACK_FROM_OWN_HOOK=1 exec "$hook" "$@"
# No Metastack on this machine: run the checks this folder holds, as Metastack 0.1.0 did.
ran=
for check in "$(dirname "$0")/$name.d"/*; do
  [ -x "$check" ] || continue
  ran=1
  "$check" "$@" || exit 1
done
[ -n "$ran" ] || echo "metastack: Metastack isn't set up on this machine, so this repository's checks didn't run. Install it: npx skills add NathanAB/metastack -g" >&2
exit 0
`;

/**
 * One hook of the Hook Folder: a shell script that starts the Hook Dispatcher.
 * It names the Node that ran the Machine Setup and falls back to the one on
 * PATH, since a version manager can remove the first. With no Node, or with
 * Metastack's folder gone, it lets git carry on and says the hook didn't run:
 * a broken Machine Setup must never stop every commit on the machine.
 * @param {string} name @param {{ node: string, pkg: string }} at `pkg` is Metastack's own folder
 */
export function hookShim(name, { node, pkg }) {
  const q = (/** @type {string} */ s) => `'${s.replaceAll("'", `'\\''`)}'`;
  return [
    "#!/bin/sh",
    "# Metastack manages this file: an update replaces it.",
    `node=${q(node)}`,
    `script=${q(path.join(pkg, "scripts", "hook.mjs"))}`,
    `[ -x "$node" ] || node=$(command -v node) || { echo "metastack: Node isn't installed, so the ${name} hook didn't run." >&2; exit 0; }`,
    `[ -f "$script" ] || { echo "metastack: $script is missing, so the ${name} hook didn't run. Install Metastack again, or run its remove command." >&2; exit 0; }`,
    `exec "$node" "$script" ${name} "$@"`,
    "",
  ].join("\n");
}

/**
 * Writes the Hook Folder: one executable script per hook in HOOKS, and nothing else in it.
 * @param {string} dir @param {{ node: string, pkg: string }} at @returns {string[]} the files written or replaced
 */
export function writeHookFolder(dir, at) {
  fs.mkdirSync(dir, { recursive: true });
  const changed = [];
  for (const name of HOOKS) {
    const file = path.join(dir, name);
    const text = hookShim(name, at);
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) {
      fs.writeFileSync(file, text);
      changed.push(file);
    }
    fs.chmodSync(file, 0o755);
  }
  for (const entry of fs.readdirSync(dir)) {
    if (!HOOKS.includes(entry)) fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
  return changed;
}
