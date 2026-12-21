#!/usr/bin/env node
// The Machine Setup: what Metastack keeps on the machine for every repository,
// branch and worktree on it. `setup` installs the Upstream Skills, writes the
// workflow guide into each Harness's instruction file, writes the Hook Folder
// and points git at it, and puts the `metastack` command on PATH. `check` says
// whether each of those is still in place. `remove` takes out exactly what the
// Machine Record lists. Every path comes from the environment (HOME,
// METASTACK_HOME, GIT_CONFIG_GLOBAL), and a file shared with the maintainer
// changes only between two marker lines.
//
//   node <metastack folder>/scripts/machine.mjs setup [--packs a,b] [--add <skill>]... [--drop <skill>]... [--choice <name>=<value>]...
//                                                     [--take <skill>]... [--keep <skill>]... [--take-hooks-path] [--verbose]
//   node <metastack folder>/scripts/machine.mjs check
//   node <metastack folder>/scripts/machine.mjs remove
//
// --packs, --add and --drop together are the whole skill choice: given any of
// them, the recorded choice is replaced. With none, the recorded choice stands.
//
// Exit codes: 0 done (for check: everything is in place), 1 error (for check:
// something is wrong), 3 edited skills need a choice.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { choiceDefs, machineGuide, resolveChoices } from "./guide.mjs";
import { Exit, HARNESSES, HOOKS, SELF, copiedSkillFolders, git, hookShim, machinePaths, presentHarnesses, readMachineRecord, samePath, writeHookFolder, writeMachineRecord } from "./layout.mjs";
import { apply, copyCurrent, ownCopy } from "./skills.mjs";

const SOURCE = "NathanAB/metastack";
/** The lines of an instruction file Metastack owns lie between these two. */
export const GUIDE_MARKS = { start: "<!-- metastack:start -->", end: "<!-- metastack:end -->" };
/** The lines of a shell startup file Metastack owns lie between these two. */
export const SHELL_MARKS = { start: "# >>> metastack >>>", end: "# <<< metastack <<<" };
const GUIDE_NOTE = "<!-- Metastack manages the lines between these two markers, and an update replaces them. Write your own instructions outside them. -->";
const SHELL_NOTE = "# Metastack manages the lines between these two markers, and an update replaces them.";

/**
 * @typedef {{ start: string, end: string }} Marks
 * @typedef {{ file: string, created: boolean, sep: string }} Block   a block Metastack wrote: whether it made the file, and what it put before the block
 * @typedef {Block & { harness: string }} Instruction
 * @typedef {{ file: string, value: string, replaced: string | null, createdFile: boolean, addedSection: boolean }} GitSetting
 * @typedef {{ git: GitSetting | null, shell: Block[], instructions: Instruction[], hooks: string | null, bin: string | null, link: string | null, node: string | null }} Wired   `link`: the command's link in ~/.local/bin
 * @typedef {{ packs?: string[], add?: string[], drop?: string[] }} SkillChoice
 * @typedef {(cmd: string, args: string[], opts: { cwd: string }) => { status: number | null, stdout: string, output: string }} Run
 * @typedef {{ lines: string[], installed: string[], setup: string[] }} SkillsResult
 * @typedef {(input: { env: NodeJS.ProcessEnv, pkg: string, catalog: unknown, choice: SkillChoice | undefined, run: Run, take: string[], keep: string[] }) => SkillsResult} ApplySkills
 * @typedef {{ packs?: string[], add: string[], drop: string[], choices: Record<string, string>, take: string[], keep: string[], takeHooksPath: boolean, verbose: boolean }} SetupOptions
 */

/** @param {string} text */
export const fingerprint = (text) => "sha256:" + createHash("sha256").update(text).digest("hex");

/** A path as a maintainer reads it: with `~` for the home folder. @param {string} home */
const shownFrom = (home) => (/** @type {string} */ p) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

/** What the Machine Record says this script wired, with each part present. @param {any} record @returns {Wired} */
const wiredOf = (record) => ({ git: null, shell: [], instructions: [], hooks: null, bin: null, link: null, node: null, ...record?.wired });

/** A word quoted for sh, zsh and bash alike. */
const q = (/** @type {string} */ s) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * Metastack's own folder: the parent of the folder this script is in. When
 * that is the machine's copy reached through a link, the path as the skills
 * CLI names it is returned, so the hooks and the command still find Metastack
 * after an update swaps what the link points to.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function ownPackage(env = process.env) {
  const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const { pkg } = machinePaths(env);
  if (samePath(here, pkg)) return pkg;
  // Run from the copy a coding agent reads: the machine is set up from what that copy was made from.
  const from = ownCopy(here)?.from;
  return from && fs.existsSync(from) ? from : here;
}

/**
 * Revisions in CHANGELOG order (newest first) and the text of each section.
 * @param {string} pkg @returns {{ revision: string, text: string }[]}
 */
export function readChangelog(pkg) {
  const file = path.join(pkg, "CHANGELOG.md");
  if (!fs.existsSync(file)) throw new Exit(1, `${file} is missing, so this isn't a whole copy of Metastack. Install it again with npx skills add ${SOURCE} -g.`);
  const sections = fs
    .readFileSync(file, "utf8")
    .split(/^(?=## )/m)
    .slice(1)
    .map((part) => ({ revision: part.slice(3, part.indexOf("\n")).trim(), text: part.trimEnd() }));
  if (sections.length === 0) throw new Exit(1, `${file} has no "## <revision>" heading.`);
  return sections;
}

/** @param {string} pkg the revision this copy of Metastack applies */
export const revisionOf = (pkg) => readChangelog(pkg)[0].revision;

/**
 * The lines Metastack keeps in a shell startup file: they put the `metastack`
 * command on PATH, and nothing else. They don't point git at the Hook Folder
 * through its configuration environment variables, though that would win over
 * a repository's own `core.hooksPath`: git libraries in wide use refuse to run
 * at all with `core.hooksPath` set that way, the skills CLI's among them.
 * @param {{ bin: string }} at
 */
export function shellBlock({ bin }) {
  return [
    SHELL_MARKS.start,
    SHELL_NOTE,
    `_metastack_bin=${q(bin)}`,
    'case ":$PATH:" in',
    '  *":$_metastack_bin:"*) ;;',
    '  *) PATH="$PATH:$_metastack_bin"; export PATH ;;',
    "esac",
    "unset _metastack_bin",
    SHELL_MARKS.end,
  ].join("\n");
}

/** The workflow guide as an instruction file carries it. @param {string} guide */
export const guideBlock = (guide) => [GUIDE_MARKS.start, GUIDE_NOTE, guide.trimEnd(), GUIDE_MARKS.end].join("\n");

/**
 * The `metastack` command: a shell script that starts metastack.mjs with the
 * Node that ran the Machine Setup, or the one on PATH when a version manager
 * removed that one.
 * @param {{ node: string, pkg: string }} at
 */
export function commandShim({ node, pkg }) {
  return [
    "#!/bin/sh",
    "# Metastack manages this file: an update replaces it.",
    `node=${q(node)}`,
    `script=${q(path.join(pkg, "scripts", "metastack.mjs"))}`,
    `[ -x "$node" ] || node=$(command -v node) || { echo "metastack: Node isn't installed, so this command can't run." >&2; exit 1; }`,
    `[ -f "$script" ] || { echo "metastack: $script is missing. Install Metastack again with npx skills add ${SOURCE} -g." >&2; exit 1; }`,
    'exec "$node" "$script" "$@"',
    "",
  ].join("\n");
}

/**
 * Where the block between the marker lines starts and ends in `text`, or null
 * when it has none. Each marker counts only as a whole line.
 * @param {string} text @param {Marks} marks @param {string} file named in the error
 */
function blockSpan(text, marks, file) {
  const line = (/** @type {string} */ marker, /** @type {number} */ after) => {
    for (let at = text.indexOf(marker, after); at !== -1; at = text.indexOf(marker, at + 1)) {
      const ends = at + marker.length;
      if ((at === 0 || text[at - 1] === "\n") && (ends === text.length || text[ends] === "\n")) return at;
    }
    return -1;
  };
  const from = line(marks.start, 0);
  if (from === -1) return null;
  const end = line(marks.end, from);
  if (end === -1) throw new Exit(1, `${file} has the line "${marks.start}" with no "${marks.end}" line after it. Put the end line back, or delete the start line, then run this again.`);
  return { from, to: end + marks.end.length };
}

/**
 * `text` with the block in it: in place of the one between the markers, else
 * appended after a blank line. `sep` is what was put before an appended block,
 * and null when the block was replaced in place.
 * @param {string} text @param {Marks} marks @param {string} block @param {string} file
 */
function withBlock(text, marks, block, file) {
  const span = blockSpan(text, marks, file);
  if (span) return { text: text.slice(0, span.from) + block + text.slice(span.to), sep: null };
  const sep = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return { text: text + sep + block + "\n", sep };
}

/**
 * `text` as it was before the block was appended: without the block, the
 * newline after it and the `sep` before it.
 * @param {string} text @param {Marks} marks @param {string} sep @param {string} file
 */
function withoutBlock(text, marks, sep, file) {
  const span = blockSpan(text, marks, file);
  if (!span) return text;
  const to = text[span.to] === "\n" ? span.to + 1 : span.to;
  const from = sep && text.slice(0, span.from).endsWith(sep) ? span.from - sep.length : span.from;
  return text.slice(0, from) + text.slice(to);
}

/**
 * Where a symlinked file leads when that is outside the home folder, else
 * null. Such a file belongs to something else (a system package, another
 * account's dotfiles), so Metastack doesn't write through it.
 * @param {string} file @param {string} home
 */
function linkOutsideHome(file, home) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  let target;
  try {
    target = fs.realpathSync(file);
  } catch {
    target = path.resolve(path.dirname(file), fs.readlinkSync(file));
  }
  const rel = path.relative(fs.realpathSync(home), target);
  return rel === "" || rel.startsWith("..") || path.isAbsolute(rel) ? target : null;
}

/**
 * Puts `block` into `file`, creating the file when it doesn't exist, and
 * changing nothing outside the markers when it does.
 * @param {string} file @param {Marks} marks @param {string} block @param {Block | undefined} prior what the Machine Record says of this file
 * @param {string} home
 * @returns {{ state: "written" | "unchanged", entry: Block } | { state: "outside", target: string }}
 */
function writeBlock(file, marks, block, prior, home) {
  const target = linkOutsideHome(file, home);
  if (target) return { state: "outside", target };
  const exists = fs.existsSync(file);
  const had = exists ? fs.readFileSync(file, "utf8") : "";
  const { text, sep } = withBlock(had, marks, block, file);
  if (text !== had || !exists) fs.writeFileSync(file, text);
  // A block replaced in place keeps what the record says of the first write, which is what `remove` undoes.
  const entry = sep === null ? { file, created: prior?.created ?? false, sep: prior?.sep ?? "" } : { file, created: !exists, sep };
  return { state: text !== had || !exists ? "written" : "unchanged", entry };
}

/**
 * Takes the block out of `file`, and the file too when Metastack made it and nothing else is in it.
 * @param {Block} entry @param {Marks} marks @returns {boolean} whether the file changed
 */
function removeBlock(entry, marks) {
  if (!fs.existsSync(entry.file)) return false;
  const had = fs.readFileSync(entry.file, "utf8");
  const text = withoutBlock(had, marks, entry.sep, entry.file);
  if (text === had) return false;
  if (text === "" && entry.created) fs.rmSync(entry.file);
  else fs.writeFileSync(entry.file, text);
  return true;
}

/** @param {string} file @param {string} text @param {number} [mode] @returns {boolean} whether the file was written */
function writeIfChanged(file, text, mode) {
  const same = fs.existsSync(file) && fs.readFileSync(file, "utf8") === text;
  if (!same) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  if (mode !== undefined) fs.chmodSync(file, mode);
  return !same;
}

/**
 * The file `git config --global` writes, by git's own rule: the one the
 * environment names, else ~/.gitconfig, else the XDG file when only that exists.
 * @param {NodeJS.ProcessEnv} env
 */
function globalConfigFile(env) {
  if (env.GIT_CONFIG_GLOBAL) return env.GIT_CONFIG_GLOBAL;
  const { home } = machinePaths(env);
  const dot = path.join(home, ".gitconfig");
  const xdg = path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "git", "config");
  return !fs.existsSync(dot) && fs.existsSync(xdg) ? xdg : dot;
}

/** Runs `git config --global` and stops on a failure. @param {NodeJS.ProcessEnv} env @param {string[]} args */
function setGlobal(env, args) {
  const r = git(["config", "--global", ...args], machinePaths(env).home, { env });
  if (r.status !== 0) throw new Exit(1, `git config --global ${args.join(" ")} failed:\n${r.stderr.trim()}`);
}

/** The machine-wide `core.hooksPath` as written, or null when git's machine-wide config sets none. @param {NodeJS.ProcessEnv} env */
function globalHooksPath(env) {
  const { home } = machinePaths(env);
  if (git(["--version"], home, { env }).status !== 0) throw new Exit(1, "git isn't installed, or isn't on PATH. Install git, then run this again.");
  const r = git(["config", "--global", "--get", "core.hooksPath"], home, { env });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** Whether a `core.hooksPath` value names the Hook Folder. @param {string | null} value @param {NodeJS.ProcessEnv} env */
function namesHookFolder(value, env) {
  if (!value) return false;
  const { home, hooks } = machinePaths(env);
  return samePath(value.startsWith("~/") ? path.join(home, value.slice(2)) : value, hooks);
}

/** Whether git's machine-wide config has any `core.*` setting. @param {NodeJS.ProcessEnv} env */
const hasCoreSettings = (env) => git(["config", "--global", "--get-regexp", "^core\\."], machinePaths(env).home, { env }).status === 0;

/**
 * Every skill Metastack put in a Harness's machine-wide skill folder, or in a
 * folder the Machine Record says it put skills in: a link into the Skill
 * Store, or a real copy it made and nobody changed since. Where a link points,
 * and the mark in a copy, are what make a skill Metastack's.
 * @param {NodeJS.ProcessEnv} env @param {any} record @returns {string[]}
 */
function storeLinks(env, record) {
  const { home, store } = machinePaths(env);
  const inside = (/** @type {string} */ p) => {
    const rel = path.relative(store, p);
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
  };
  const links = [];
  /** @type {Set<string>} two coding agents' skill folders can be one folder under two names */
  const seen = new Set();
  for (const dir of [...HARNESSES.flatMap((h) => (h.skills ? [h.skills(home, env)] : [])), ...Object.keys(record.skills?.links ?? {})]) {
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() || seen.has(fs.realpathSync(dir))) continue;
    seen.add(fs.realpathSync(dir));
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        if (inside(path.resolve(dir, fs.readlinkSync(at)))) links.push(at);
        continue;
      }
      const from = entry.isDirectory() ? ownCopy(at)?.from : null;
      if (from && (inside(from) || (entry.name === SELF && samePath(from, record.pkg ?? "")))) links.push(at);
    }
  }
  return links;
}

/**
 * What is wrong with the skills on this machine, from the `skills` key the
 * skills step keeps in the Machine Record: an installed skill the Skill Store
 * lacks, or a link the record lists that is gone or leads elsewhere.
 * @param {NodeJS.ProcessEnv} env @param {any} record @returns {string[]}
 */
function skillProblems(env, record) {
  const { storeSkills } = machinePaths(env);
  /** @type {string[]} */
  const installed = record.skills?.installed ?? [];
  /** @type {Record<string, string[]>} */
  const links = record.skills?.links ?? {};
  const missing = installed.filter((name) => !fs.existsSync(path.join(storeSkills, name)));
  const copiedFolders = copiedSkillFolders(machinePaths(env).home, env);
  const copied = (/** @type {string} */ folder) => copiedFolders.some((c) => samePath(c, folder));
  const lstat = (/** @type {string} */ p) => {
    try {
      return fs.lstatSync(p, { throwIfNoEntry: false });
    } catch {
      return undefined;
    }
  };
  // Metastack's own copy, where a coding agent needs one: gone, still the skills CLI's link, or behind this copy of Metastack.
  const own = Object.keys(links)
    .filter((folder, i, all) => copied(folder) && record.pkg && fs.existsSync(record.pkg) && !samePath(path.join(folder, SELF), record.pkg) && all.findIndex((f) => samePath(f, folder)) === i)
    .map((folder) => path.join(folder, SELF))
    .filter((at) => !lstat(at) || lstat(at)?.isSymbolicLink() || (ownCopy(at) && !copyCurrent(path.dirname(at), SELF, record.pkg)));
  const off = (/** @type {boolean} */ copies) =>
    Object.entries(links)
      .filter(([folder]) => copied(folder) === copies)
      .flatMap(([folder, names]) =>
        names
          .filter((name) => {
            if (missing.includes(name)) return false;
            const at = path.join(folder, name);
            return copies ? !copyCurrent(folder, name, path.join(storeSkills, name)) : !(lstat(at)?.isSymbolicLink() && samePath(at, path.join(storeSkills, name)));
          })
          .map((name) => path.join(folder, name)),
      );
  const unlinked = off(false);
  const stale = [...off(true), ...own];
  return [
    ...(missing.length > 0 ? [`${listed(missing)} ${missing.length === 1 ? "is" : "are"} missing from ${storeSkills}`] : []),
    ...(unlinked.length > 0 ? [`${listed(unlinked)} ${unlinked.length === 1 ? "is" : "are"} no longer linked`] : []),
    ...(stale.length > 0 ? [`${listed(stale)} ${stale.length === 1 ? "is" : "are"} missing, or no longer the copy Metastack made`] : []),
  ];
}

/** The skills step's lines that say one skill went where the skill list puts it: counted, and printed only with --verbose. */
const ROUTINE = /^ {2}\S+: (?:installed at|moved from|unchanged at|removed: no longer chosen)/;

/** @param {NodeJS.ProcessEnv} env @returns {Run} runs a command of the skills step */
function runner(env) {
  return (cmd, args, { cwd }) => {
    // A download prints nothing while it runs, and an agent told that a silent command is blocked stops it partway.
    if (cmd === "npx") process.stderr.write("metastack: running the skills CLI. This can take a minute or more with no output; let it finish.\n");
    // DO_NOT_TRACK: the skills CLI otherwise reports each source and skill name to skills.sh.
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...env, CI: "1", DO_NOT_TRACK: "1" } });
    return { status: r.status, stdout: r.stdout ?? "", output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error ? r.error.message : "") };
  };
}

/** @param {string[]} names "a", "a and b", "a, b and c" */
const listed = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** @param {string} harness @param {string} file @returns {{ size: number, limit: number } | null} set when the file is longer than its Harness reads */
function overLimit(harness, file) {
  const limit = HARNESSES.find((h) => h.id === harness)?.limit;
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  return limit && size > limit ? { size, limit } : null;
}

/** Where the command is linked for shells that don't read the shell files. */
const commandLink = (/** @type {string} */ home) => path.join(home, ".local", "bin", "metastack");

/**
 * What is at the command's link: "ours" when it leads to `command`, "free"
 * when Metastack may write it (nothing is there, or a link that leads
 * nowhere), "theirs" for anything else, "none" when ~/.local/bin isn't there.
 * @param {string} link @param {string} command @returns {"ours" | "free" | "theirs" | "none"}
 */
function linkState(link, command) {
  if (!fs.statSync(path.dirname(link), { throwIfNoEntry: false })?.isDirectory()) return "none";
  const there = fs.lstatSync(link, { throwIfNoEntry: false });
  if (!there) return "free";
  if (!there.isSymbolicLink()) return "theirs";
  const to = path.resolve(path.dirname(link), fs.readlinkSync(link));
  return to === command ? "ours" : fs.existsSync(to) ? "theirs" : "free";
}

/**
 * Sets this machine up, or brings what an earlier run set up to this copy of
 * Metastack. A second run with nothing new writes no file.
 * @param {{ env?: NodeJS.ProcessEnv, pkg?: string, options?: Partial<SetupOptions>, log?: (line: string) => void, node?: string, run?: Run, applySkills?: ApplySkills }} [o]
 *   `pkg` is Metastack's own folder; `applySkills` is the skills step, the one call into skills.mjs, which a test replaces
 * @returns {{ changed: string[] }} what this run wrote or changed, for the maintainer to read
 */
export function setup({ env = process.env, pkg = ownPackage(env), options = {}, log = console.log, node = process.execPath, run = runner(env), applySkills = apply } = {}) {
  /** @type {SetupOptions} */
  const opts = { add: [], drop: [], choices: {}, take: [], keep: [], takeHooksPath: false, verbose: false, ...options };
  const paths = machinePaths(env);
  const show = shownFrom(paths.home);
  const before = readMachineRecord(env);
  const revision = revisionOf(pkg);
  const { choices, notes } = resolveChoices(choiceDefs(pkg), before?.choices ?? {}, opts.choices);

  // Before anything changes: a machine-wide hooks folder that isn't Metastack's is someone's working setup.
  const hooksPath = globalHooksPath(env);
  const pointed = namesHookFolder(hooksPath, env);
  if (hooksPath && !pointed && !opts.takeHooksPath) {
    throw new Exit(
      1,
      `git already runs the hooks in ${hooksPath} for every repository on this machine (core.hooksPath in ${show(globalConfigFile(env))}), so nothing was changed.\n` +
        `Run this again with --take-hooks-path to point git at Metastack's hook folder instead. The hooks in ${hooksPath} then stop running, and removing Metastack puts the setting back.`,
    );
  }

  const given = opts.packs || opts.add.length > 0 || opts.drop.length > 0;
  const catalog = JSON.parse(fs.readFileSync(path.join(pkg, "catalog.json"), "utf8"));
  const skills = applySkills({ env, pkg, catalog, choice: given ? { packs: opts.packs ?? [], add: opts.add, drop: opts.drop } : undefined, run, take: opts.take, keep: opts.keep });

  const wired = wiredOf(before);
  /** @type {string[]} */
  const changed = [];
  /** @type {string[]} */
  const agentLines = [];
  /** @type {string[]} */
  const leftAlone = [];
  // The skills step has written its key of the record, which is where the guide's skills come from.
  const guide = machineGuide({ pkg, env, choices });
  try {
    if (writeIfChanged(paths.guide, guide)) changed.push(show(paths.guide));

    // Each Harness found, and each file an earlier run wrote into that is still there, so no copy of the guide goes stale.
    const found = presentHarnesses(env).flatMap((h) => (h.instructions ? [{ harness: h.id, name: h.name, file: h.instructions(paths.home, env) }] : []));
    const earlier = wired.instructions.filter((e) => !found.some((f) => f.file === e.file) && fs.existsSync(e.file)).map((e) => ({ harness: e.harness, name: HARNESSES.find((h) => h.id === e.harness)?.name ?? e.harness, file: e.file }));
    /** @type {Instruction[]} */
    const instructions = [];
    for (const { harness, name, file } of [...found, ...earlier]) {
      const r = writeBlock(file, GUIDE_MARKS, guideBlock(guide), wired.instructions.find((e) => e.file === file), paths.home);
      if (r.state === "outside") {
        leftAlone.push(`${show(file)} is a link to ${r.target}, outside your home folder, so it was left alone and ${name} doesn't get the workflow guide.`);
        continue;
      }
      instructions.push({ harness, ...r.entry });
      // Recorded as it is written, so a run that fails further on still lists this file for `remove`.
      wired.instructions = [...wired.instructions.filter((e) => e.file !== file), { harness, ...r.entry }];
      agentLines.push(`  ${name}: ${show(file)}`);
      if (r.state === "written") changed.push(show(file));
      const over = overLimit(harness, file);
      if (over) leftAlone.push(`${show(file)} is ${over.size} bytes, and ${name} reads only the first ${over.limit}, so the end of it is cut off. Shorten your own text in that file.`);
    }
    wired.instructions = instructions;

    const hookFiles = writeHookFolder(paths.hooks, { node, pkg });
    if (hookFiles.length > 0) changed.push(show(paths.hooks));
    wired.hooks = paths.hooks;
    wired.node = node;

    if (pointed) wired.git ??= { file: globalConfigFile(env), value: paths.hooks, replaced: null, createdFile: false, addedSection: false };
    else {
      const file = globalConfigFile(env);
      const setting = { file, value: paths.hooks, replaced: hooksPath, createdFile: !fs.existsSync(file), addedSection: !hasCoreSettings(env) };
      setGlobal(env, ["core.hooksPath", paths.hooks]);
      wired.git = setting;
      changed.push(`${show(file)} (core.hooksPath)`);
    }

    // zsh reads ~/.zshenv for every shell, the non-interactive ones a coding agent starts included, and it is
    // the default shell on macOS, so that file is always written. bash's files only where bash is already set up.
    const block = shellBlock({ bin: paths.bin });
    /** @type {Block[]} */
    const shell = [];
    for (const name of [".zshenv", ".bashrc", ".bash_profile"]) {
      const file = path.join(paths.home, name);
      if (name !== ".zshenv" && !fs.existsSync(file)) continue;
      const r = writeBlock(file, SHELL_MARKS, block, wired.shell.find((e) => e.file === file), paths.home);
      if (r.state === "outside") {
        leftAlone.push(`${show(file)} is a link to ${r.target}, outside your home folder, so it was left alone. Shells that read it don't get the metastack command; run it as ${show(path.join(paths.bin, "metastack"))}.`);
        continue;
      }
      shell.push(r.entry);
      wired.shell = [...wired.shell.filter((e) => e.file !== file), r.entry];
      if (r.state === "written") changed.push(show(file));
    }
    wired.shell = shell;

    const command = path.join(paths.bin, "metastack");
    if (writeIfChanged(command, commandShim({ node, pkg }), 0o755)) changed.push(show(command));
    wired.bin = command;

    // A shell that never reads the files above still finds the command: an app opened before this run, or a
    // coding agent that starts bash. ~/.local/bin is on the PATH those already have, where the folder exists.
    const link = commandLink(paths.home);
    const state = linkState(link, command);
    if (state === "free" || state === "ours") {
      if (state === "free") {
        fs.rmSync(link, { force: true });
        fs.symlinkSync(command, link);
        changed.push(show(link));
      }
      wired.link = link;
    } else {
      wired.link = null;
      if (state === "theirs") leftAlone.push(`${show(link)} is a metastack that isn't this one, so it was left alone. A shell that finds it first runs it and not Metastack's command.`);
    }
  } finally {
    // Written last, and after a failure too: `remove` takes out only what the record lists.
    // The skills step wrote its own key in the meantime, so the record is read again.
    writeMachineRecord({ ...readMachineRecord(env), revision, pkg, choices, guide: fingerprint(guide), wired }, env);
  }

  const after = readMachineRecord(env);
  const sameSkills = JSON.stringify(before?.skills ?? null) === JSON.stringify(after?.skills ?? null);
  for (const note of notes) log(note);
  if (opts.verbose) for (const line of skills.lines) log(line);
  else {
    const moved = skills.lines.filter((l) => ROUTINE.test(l) && !l.includes(": unchanged at ")).length;
    log(`Skills: ${skills.installed.length} installed, ${moved} changed in this run. --verbose lists each one.`);
    for (const line of skills.lines) if (!ROUTINE.test(line) && line !== "Skills:" && !line.startsWith("Done:")) log(line);
  }
  const agents = presentHarnesses(env).filter((h) => h.id !== "universal").map((h) => h.name);
  log(agents.length > 0 ? `Coding agents found: ${listed(agents)}.` : "No coding agent was found on this machine. Skills are in ~/.agents/skills; run this again once one is installed.");
  if (agentLines.length > 0) log(`The workflow guide is in:\n${agentLines.join("\n")}`);
  for (const line of leftAlone) log(line);
  log(`Commit checks: git runs the hooks in ${show(paths.hooks)} in every repository on this machine.`);
  if (changed.length === 0 && sameSkills) log(`Nothing to change: this machine is already set up with Metastack ${revision}.`);
  else {
    if (changed.length > 0) log(`Wrote:\n${changed.map((c) => `  ${c}`).join("\n")}`);
    log(`Metastack ${revision} is set up on this machine.`);
    log("Next: open a new shell, so the metastack command is on your PATH. To set a repository up, open it and ask your coding agent to set up Metastack.");
  }
  return { changed };
}

/**
 * Says whether each part of the Machine Setup is in place, one line each, and
 * changes nothing.
 * @param {{ env?: NodeJS.ProcessEnv, log?: (line: string) => void }} [o]
 * @returns {number} how many parts are wrong
 */
export function check({ env = process.env, log = console.log } = {}) {
  const paths = machinePaths(env);
  const show = shownFrom(paths.home);
  const record = readMachineRecord(env);
  const command = path.join(paths.bin, "metastack");
  const onPath = fs.existsSync(command) && (env.PATH ?? "").split(path.delimiter).includes(paths.bin);
  const fix = onPath ? "metastack setup" : `node ${path.join(record?.pkg ?? ownPackage(env), "scripts", "machine.mjs")} setup`;
  // A record with no `wired` key is one the skills step wrote on its own.
  if (!record?.wired) {
    log(`wrong  Metastack isn't set up on this machine. Fix: ${fix}`);
    return 1;
  }
  let wrong = 0;
  const say = (/** @type {string} */ item, /** @type {string | null} */ problem, how = fix) => {
    if (problem) wrong++;
    log(problem ? `wrong  ${item}: ${problem}. Fix: ${how}` : `ok     ${item}`);
  };
  const wired = wiredOf(record);
  // A file setup left alone can't be put right by running setup again.
  const linkedOutside = (/** @type {string} */ file) => {
    const target = linkOutsideHome(file, paths.home);
    return target ? { problem: `the file is a link to ${target}, outside your home folder, so Metastack leaves it alone`, fix: `make it a file of its own or a link inside your home folder, then ${fix}` } : null;
  };

  const whole = fs.existsSync(path.join(record.pkg, "scripts", "hook.mjs")) && fs.existsSync(path.join(record.pkg, "CHANGELOG.md"));
  const installed = whole ? revisionOf(record.pkg) : null;
  say(
    `Metastack ${record.revision} in ${show(record.pkg)}`,
    !whole ? "that folder is missing or incomplete, so no hook and no command can run" : installed !== record.revision ? `that folder now holds ${installed}, and this machine was set up with ${record.revision}` : null,
    whole ? fix : `npx skills add ${SOURCE} -g, then ${fix}`,
  );

  const skills = skillProblems(env, record);
  say(`${record.skills?.installed?.length ?? 0} skills, linked for your coding agents`, skills.length > 0 ? skills.join("; ") : null);

  const written = fs.existsSync(paths.guide) ? fs.readFileSync(paths.guide, "utf8") : null;
  // Each instruction file is compared with the guide only while that file is the one Metastack wrote.
  const guide = written !== null && fingerprint(written) === record.guide ? written : null;
  say(`the workflow guide in ${show(paths.guide)}`, written === null ? "the file is missing" : guide === null ? "the file was changed since Metastack wrote it" : null);
  const found = presentHarnesses(env).flatMap((h) => (h.instructions ? [h.instructions(paths.home, env)] : []));
  for (const file of new Set([...wired.instructions.map((e) => e.file), ...found])) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const span = blockSpan(text, GUIDE_MARKS, file);
    const outside = linkedOutside(file);
    const over = overLimit(wired.instructions.find((e) => e.file === file)?.harness ?? "", file);
    say(
      `the workflow guide in ${show(file)}`,
      outside?.problem ??
        (!span
          ? "it isn't there"
          : guide !== null && text.slice(span.from, span.to) !== guideBlock(guide)
            ? "it differs from the guide Metastack wrote"
            : over
              ? `the file is ${over.size} bytes and its coding agent reads only the first ${over.limit}, so the end of it is cut off`
              : null),
      outside?.fix ?? (span && over ? "shorten your own text in that file" : undefined),
    );
  }

  const staleHooks = wired.hooks && wired.node ? HOOKS.filter((name) => {
    const file = path.join(wired.hooks ?? "", name);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return !stat || (stat.mode & 0o111) === 0 || fs.readFileSync(file, "utf8") !== hookShim(name, { node: wired.node ?? "", pkg: record.pkg });
  }) : HOOKS;
  say(`the hook folder ${show(paths.hooks)}`, staleHooks.length > 0 ? `${staleHooks.length === HOOKS.length ? "every hook" : listed(staleHooks)} is missing or changed` : null);

  const hooksPath = globalHooksPath(env);
  say("git's machine-wide core.hooksPath", namesHookFolder(hooksPath, env) ? null : hooksPath ? `it names ${hooksPath}, not Metastack's hook folder` : "it isn't set", hooksPath ? `${fix} --take-hooks-path` : fix);

  const block = shellBlock({ bin: paths.bin });
  for (const file of new Set([path.join(paths.home, ".zshenv"), ...wired.shell.map((e) => e.file)])) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const span = blockSpan(text, SHELL_MARKS, file);
    const outside = linkedOutside(file);
    say(`Metastack's lines in ${show(file)}`, outside?.problem ?? (!span ? "they aren't there" : text.slice(span.from, span.to) !== block ? "they differ from what Metastack wrote" : null), outside?.fix);
  }

  say(`the metastack command in ${show(command)}`, !fs.existsSync(command) ? "it is missing" : wired.node && fs.readFileSync(command, "utf8") === commandShim({ node: wired.node, pkg: record.pkg }) ? null : "it differs from what Metastack wrote");
  if (wired.link) say(`the command's link in ${show(wired.link)}`, linkState(wired.link, command) === "ours" ? null : "it is missing or leads somewhere else");

  return wrong;
}

/**
 * Takes the Machine Setup off this machine: exactly what the Machine Record
 * lists, and nothing a maintainer put there.
 * @param {{ env?: NodeJS.ProcessEnv, log?: (line: string) => void }} [o]
 */
export function remove({ env = process.env, log = console.log } = {}) {
  const paths = machinePaths(env);
  const show = shownFrom(paths.home);
  const record = readMachineRecord(env);
  if (!record) {
    log("Metastack isn't set up on this machine, so there is nothing to remove.");
    return;
  }
  const wired = wiredOf(record);
  /** @type {string[]} */
  const done = [];

  for (const entry of wired.instructions) if (removeBlock(entry, GUIDE_MARKS)) done.push(`the workflow guide from ${show(entry.file)}`);
  for (const entry of wired.shell) if (removeBlock(entry, SHELL_MARKS)) done.push(`Metastack's lines from ${show(entry.file)}`);

  if (wired.git) {
    const now = globalHooksPath(env);
    if (namesHookFolder(now, env)) {
      if (wired.git.replaced !== null) setGlobal(env, ["core.hooksPath", wired.git.replaced]);
      else {
        setGlobal(env, ["--unset", "core.hooksPath"]);
        // An older git leaves the emptied [core] heading behind, and every git an empty file where it made one.
        if (wired.git.addedSection && !hasCoreSettings(env)) git(["config", "--global", "--remove-section", "core"], paths.home, { env });
        if (wired.git.createdFile && fs.existsSync(wired.git.file) && fs.readFileSync(wired.git.file, "utf8").trim() === "") fs.rmSync(wired.git.file);
      }
      done.push(wired.git.replaced !== null ? `git's machine-wide core.hooksPath, which names ${wired.git.replaced} again` : "git's machine-wide core.hooksPath");
    } else if (now) log(`git's machine-wide core.hooksPath now names ${now}, which isn't Metastack's, so it was left alone.`);
  }

  const links = storeLinks(env, record);
  for (const link of links) fs.rmSync(link, { recursive: true, force: true });
  if (links.length > 0) done.push(`${links.length} skill link${links.length === 1 ? "" : "s"} from your coding agents' skill folders`);

  if (wired.link && wired.bin && linkState(wired.link, wired.bin) === "ours") {
    fs.rmSync(wired.link);
    done.push(`the command's link, ${show(wired.link)}`);
  }

  if (wired.bin && fs.existsSync(wired.bin)) {
    fs.rmSync(wired.bin);
    if (fs.readdirSync(path.dirname(wired.bin)).length === 0) fs.rmdirSync(path.dirname(wired.bin));
    done.push(`the metastack command, ${show(wired.bin)}`);
  }
  for (const [what, target] of /** @type {[string, string | null][]} */ ([["the hook folder", wired.hooks], ["the installed skills", paths.store], ["the workflow guide", paths.guide]])) {
    if (!target || !fs.existsSync(target)) continue;
    fs.rmSync(target, { recursive: true, force: true });
    done.push(`${what}, ${show(target)}`);
  }
  fs.rmSync(paths.record);
  if (fs.existsSync(paths.root) && fs.readdirSync(paths.root).length === 0) fs.rmdirSync(paths.root);

  log(`Removed:\n${done.map((d) => `  ${d}`).join("\n")}`);
  log(`Metastack's own folder, ${show(record.pkg ?? ownPackage(env))}, is still there. Remove it with npx skills remove metastack -g.`);
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const usage =
    "usage: machine.mjs setup [--packs a,b] [--add <skill>]... [--drop <skill>]... [--choice <name>=<value>]... [--take <skill>]... [--keep <skill>]... [--take-hooks-path] [--verbose]\n" +
    "       machine.mjs check\n" +
    "       machine.mjs remove";
  const [command, ...rest] = argv;
  if (!["setup", "check", "remove"].includes(command)) throw new Exit(1, usage);
  /** @type {SetupOptions} */
  const options = { add: [], drop: [], choices: {}, take: [], keep: [], takeHooksPath: false, verbose: false };
  for (let i = 0; i < rest.length; i++) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (command !== "setup") throw new Exit(1, `${usage}\n(got ${JSON.stringify(flag)})`);
    if (flag === "--take-hooks-path") options.takeHooksPath = true;
    else if (flag === "--verbose") options.verbose = true;
    else if (flag === "--packs" && value !== undefined) (options.packs = value.split(",").filter(Boolean)), i++;
    else if ((flag === "--add" || flag === "--drop" || flag === "--take" || flag === "--keep") && value) options[/** @type {"add" | "drop" | "take" | "keep"} */ (flag.slice(2))].push(value), i++;
    else if (flag === "--choice" && value?.includes("=")) (options.choices[value.slice(0, value.indexOf("="))] = value.slice(value.indexOf("=") + 1)), i++;
    else throw new Exit(1, `${usage}\n(got ${JSON.stringify(flag)})`);
  }
  return { command, options };
}

function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (command === "setup") setup({ options });
  else if (command === "remove") remove();
  else return check() > 0 ? 1 : 0;
  return 0;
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
