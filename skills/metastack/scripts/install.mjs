#!/usr/bin/env node
// The Metastack Installer: records one repository's setup in its Manifest and
// proves each Guardrail. It runs from the machine's one copy of Metastack, on
// the repository the working directory is in. It holds no judgment: the same
// inputs always give the same Manifest. It writes only inside the repository,
// never to the machine, and never leaves a commit or a staged change behind.
//
//   node <skill folder>/scripts/install.mjs [--answers - | --answers <file>]
//   node <skill folder>/scripts/install.mjs --proof [- | <file>]
//   node <skill folder>/scripts/install.mjs --rules
//
// --answers - reads the Bootstrap Skill's interview answers as one JSON object
// on stdin; --answers <file> reads them from a file inside the repository and
// deletes it, so it never counts as uncommitted work or lands in the commit:
// { traits: { repository, packages }, modules?, choices?, commands?, checks?, repoOwned? }.
// modules names the Metastack Modules to enable besides core; a module the
// Manifest records and the answers leave out is turned off.
// commands gives the command of each enabled Guardrail that runs a command, such as the quality gate.
// checks gives what each git hook runs here, by hook name: [{ name, run, fix? }]. The Hook Dispatcher
// reads them from the Manifest of the checkout a commit is made in. A commit Guardrail's check carries
// its module's name, under "pre-commit". Without checks in the answers, the recorded ones stay.
// repoOwned names the Repo-owned Files the bootstrap wrote, so turning a module off can name what it left.
//
// --proof - reads one Guardrail Proof as JSON on stdin, or a list of them proven in
// order: what to plant for each kind. --proof <file> reads the same from
// .metastack/proofs.json and deletes it, for an agent whose shell can't feed stdin.
// The Installer plants each violation, runs the Guardrail (a real git commit, its
// recorded command, or for an install Guardrail its recorded install command in the
// planted project's folder against a registry served on 127.0.0.1), requires it to
// fail naming the file and the fix, removes the
// plant, and records the result in the Manifest's proofs. A commit Guardrail must then
// let a harmless commit through. A refused proof removes any
// earlier one for that Guardrail. --proof with no stdin replays every recorded Proof
// and drops each one that no longer blocks; a run with or without answers does the same at its end.
// Each run of the Guardrail gets METASTACK_PROOF_TIMEOUT seconds (600 by default).
// A commit Guardrail is proven only where git runs the machine's Hook Folder: that is how its check is reached.
//
// --rules prints the root map's "Rules and what enforces them" rows for the
// enabled modules, leaving out each Guardrail with no Guardrail Proof. It writes nothing.
//
// A Manifest of schema 1 is the per-repository layout of 0.1.0. A run with or without answers moves
// the repository off it: see "Moving a repository off the layout of 0.1.0" below.
//
// Exit codes: 0 done, 1 error, 2 uncommitted changes.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { takeAnswersFile } from "./answers-file.mjs";
import { Exit, HAND_OVER, HOOKS, MANIFEST, SCHEMA, SELF, checkout, effectiveHooksPath, git, machinePaths, ownHooks, readTreeManifest, samePath } from "./layout.mjs";
import { assertInside } from "./skills.mjs";

const DEFAULT_MODULES = ["core"];
const USAGE = "usage: install.mjs [--answers - | --answers <file>]  |  --proof [- | <file>]  |  --rules";
/** Who approves a commit and a merge: a repository's choices in 0.1.0, the machine's now. Answers written for 0.1.0 still carry them. */
const MACHINE_CHOICES = ["commit-approval", "merge-approval"];
/** The hook a commit Guardrail's check runs in. */
const COMMIT_HOOK = "pre-commit";
const CHECK_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * @typedef {{ language: string, runtime: string | null, ui: null | { bundler?: string, components?: string, [key: string]: unknown }, [key: string]: unknown }} Package
 * @typedef {{ repository: { remote: string | null, [key: string]: unknown }, packages: Record<string, Package> }} Traits
 * @typedef {{ kind: string, file: string, planted: string, fix: string, exitCode: number, output: string }} Violation
 * @typedef {{ revision: string, violations: Violation[], unavailable?: { kind: string, reason: string }[], baselines?: { file: string, count: number, note?: string }[], pass?: { file: string, seconds: number } }} Proof
 *   pass: for a commit Guardrail, the harmless commit the hook let through and how long it took. A Proof recorded before it existed has none.
 * @typedef {"commit" | "command" | "install"} Trigger
 * @typedef {{ absent?: string, evidence?: { file: string, key?: string, holds: string }[] | "pinned-actions" }} Setting   evidence with key: that top-level key of a JSON file must hold the text; "pinned-actions": every action the GitHub workflows use names a full commit
 * @typedef {{ trigger: Trigger, kinds: string[], optionalKinds: string[], settings?: Record<string, Setting>, fixtures?: Record<string, string>, config?: string[], packageFields?: Record<string, string[]> }} GuardrailSpec
 *   settings: protections a tool's setting gives, which a Proof can list as unavailable but never plants; with evidence, --rules lists one only while the repository's files show it.
 *   For an install Guardrail: fixtures, the made-up package each kind's plant depends on; config, the settings files copied into the planted project;
 *   packageFields, by the repository's package manager trait, the root package.json fields that must be set and are copied into each plant.
 * @typedef {{ name: string, question: string, default: string, requires?: string[], leftover?: string, guardrail?: GuardrailSpec }} ModuleDef
 * @typedef {GuardrailSpec & { name: string }} GuardrailDef
 * @typedef {{ kind: string, file: string, planted: string, fix: string }} Plant
 * @typedef {{ kind: string, file: string, head: string | null, dirs: string[], group?: number, tree?: string, stash?: string[] }} Planting   a Proof in progress; group: its Guardrail run's process group; tree: an install Proof's planted folder, removed whole; stash: the stash entries there before it
 * @typedef {{ name: string, run: string, fix?: string }} Check   run: a shell command, run from the checkout's root; fix: what the committer does when it fails
 * @typedef {Record<string, Check[]>} Checks   by git hook name, each list in the order it runs
 * @typedef {{ schema: 2, revision: string, modules: string[], environment?: string, traits?: Traits, choices?: Record<string, string>, commands?: Record<string, string>, checks?: Checks, files: Record<string, string>, proofs?: Record<string, Proof>, [key: string]: unknown }} Manifest
 *   files: each Repo-owned File a bootstrap wrote, and the module it came with
 * @typedef {{ traits: Traits, choices: Record<string, string>, repoOwned: string[], modules: string[] | null, commands: Record<string, string> | null, checks: Checks | null }} Answers
 * @typedef {Map<string, { module: string, default: string, values: Record<string, string> }>} ChoiceDefs
 */

/** @param {Buffer} bytes */
const fingerprint = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ answers: string | null, answersFile: string | null, proof: string | null, proofFile: string | null, rules: boolean }} */
  const opts = { answers: null, answersFile: null, proof: null, proofFile: null, rules: false };
  let stdinUsed = false;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--rules" && !opts.rules) {
      opts.rules = true;
      continue;
    }
    if (flag === "--proof" && value !== "-" && opts.proof === null) {
      opts.proof = "";
      if (value === undefined || value.startsWith("--")) continue;
      opts.proofFile = value;
      i++;
      continue;
    }
    if ((flag === "--answers" || flag === "--proof") && value === "-" && !stdinUsed) {
      stdinUsed = true;
      opts[flag === "--answers" ? "answers" : "proof"] = fs.readFileSync(0, "utf8");
    } else if (flag === "--answers" && value && value !== "-" && opts.answers === null && opts.answersFile === null) {
      opts.answersFile = value;
    } else {
      throw new Exit(1, `${USAGE}  (got ${JSON.stringify(flag)})`);
    }
    i++;
  }
  const modes = [opts.proof !== null && "--proof", opts.rules && "--rules"].filter(Boolean);
  const withAnswers = opts.answers !== null || opts.answersFile !== null;
  if (modes.length > 1 || (modes.length === 1 && withAnswers)) {
    throw new Exit(1, `${modes[0]} runs on its own; it can't be combined with ${[...modes.slice(1), ...(withAnswers ? ["--answers"] : [])].join(", ")}.\n${USAGE}`);
  }
  return opts;
}

/** The one path an agent writes its Proof plans to when its shell can't feed them on stdin. */
const PROOF_FILE = ".metastack/proofs.json";

/**
 * Reads the plans file and deletes it, so it is never uncommitted work. Only PROOF_FILE, as a plain file:
 * the plans say what to write into the repository, so they come from nowhere else.
 * @param {string} repo @param {string} file as given, relative to the working directory
 */
function takeProofFile(repo, file) {
  const given = path.resolve(fs.realpathSync(process.cwd()), file);
  if (given !== path.join(repo, PROOF_FILE)) throw new Exit(1, `the proof file must be ${PROOF_FILE} in the repository; got ${file}. Write the plans there and pass --proof ${PROOF_FILE}.`);
  const stat = fs.lstatSync(given, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Exit(1, `can't read the proof file ${file}: it ${stat ? "isn't a plain file" : "doesn't exist"}.`);
  const text = fs.readFileSync(given, "utf8");
  fs.rmSync(given);
  if (!text.trim()) throw new Exit(1, `the proof file ${file} is empty; write the plans there and run again.`);
  return text;
}

/** Revisions in CHANGELOG order (newest first) and the text of each section. */
function readChangelog(/** @type {string} */ pkg) {
  const text = fs.readFileSync(path.join(pkg, "CHANGELOG.md"), "utf8");
  /** @type {{ revision: string, text: string }[]} */
  const sections = [];
  for (const part of text.split(/^(?=## )/m).slice(1)) {
    sections.push({ revision: part.slice(3, part.indexOf("\n")).trim(), text: part.trimEnd() });
  }
  if (sections.length === 0) throw new Exit(1, `${pkg}/CHANGELOG.md has no "## <revision>" heading.`);
  return sections;
}

/** Cuts each "### Suggestions for your own files" subsection out of a CHANGELOG section. */
function splitSuggestions(/** @type {string} */ section) {
  const kept = [];
  const suggestions = [];
  let inside = false;
  for (const line of section.split("\n")) {
    if (/^### Suggestions for your own files\s*$/.test(line)) inside = true;
    else if (/^###? /.test(line)) inside = false;
    else if (inside && line.trim()) suggestions.push(line);
    if (!inside) kept.push(line);
  }
  return { text: kept.join("\n").trimEnd(), suggestions };
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Checks traits from the answers or the Manifest. Never echoes the remote: it may carry a token.
 * @param {unknown} traits @returns {Traits}
 */
function validateTraits(traits) {
  if (!isObject(traits)) throw new Exit(1, "traits must be an object with repository and packages.");
  const { repository, packages } = traits;
  if (!isObject(repository)) throw new Exit(1, "traits.repository must be an object.");
  const remote = repository.remote;
  if (remote !== null && (typeof remote !== "string" || !/^[^\s:@/]+(\/[^\s:@/]+)+$/.test(remote))) {
    throw new Exit(1, "traits.repository.remote must be null or host/owner/name, with no scheme, credentials, \":\" or spaces.");
  }
  if (!isObject(packages) || Object.keys(packages).length === 0) {
    throw new Exit(1, "traits.packages must name at least one package.");
  }
  for (const [p, pkg] of Object.entries(packages)) {
    if (!isObject(pkg)) throw new Exit(1, `traits.packages[${JSON.stringify(p)}] must be an object.`);
    if (typeof pkg.language !== "string" || !pkg.language) {
      throw new Exit(1, `traits.packages[${JSON.stringify(p)}] needs a language.`);
    }
    if (pkg.ui !== null && !isObject(pkg.ui)) {
      throw new Exit(1, `traits.packages[${JSON.stringify(p)}].ui must be null or an object.`);
    }
    // The label below matches these by exact spelling.
    pkg.language = pkg.language.trim().toLowerCase();
    if (typeof pkg.runtime === "string") pkg.runtime = pkg.runtime.trim().toLowerCase();
    for (const key of ["bundler", "components"]) {
      if (isObject(pkg.ui) && typeof pkg.ui[key] === "string") pkg.ui[key] = pkg.ui[key].trim().toLowerCase();
    }
  }
  return /** @type {Traits} */ (traits);
}

/**
 * Checks what each git hook runs here, from the answers or the Manifest. A hook the machine's Hook Folder
 * doesn't answer would never run its checks, so only those hooks are taken. Hooks come back in name
 * order and each hook's checks in the order given, which is the order they run in.
 * @param {unknown} raw @param {string} where the answers or the Manifest, for a message
 * @returns {Checks}
 */
function validateChecks(raw, where) {
  if (!isObject(raw)) throw new Exit(1, `checks in ${where} must map each git hook, such as "${COMMIT_HOOK}", to a list of { name, run, fix }.`);
  /** @type {Checks} */
  const out = {};
  for (const hook of Object.keys(raw).sort()) {
    const list = raw[hook];
    if (!HOOKS.includes(hook)) throw new Exit(1, `checks in ${where} names ${JSON.stringify(hook)}, which isn't a git hook Metastack runs; it runs ${HOOKS.join(", ")}.`);
    if (!Array.isArray(list)) throw new Exit(1, `checks[${JSON.stringify(hook)}] in ${where} must be a list of { name, run, fix }.`);
    /** @type {Set<string>} */
    const names = new Set();
    const checks = list.map((c, i) => {
      const at = `checks[${JSON.stringify(hook)}][${i}] in ${where}`;
      if (!isObject(c)) throw new Exit(1, `${at} must be { name, run, fix }.`);
      const extra = Object.keys(c).filter((k) => !["name", "run", "fix"].includes(k));
      if (extra.length > 0) throw new Exit(1, `${at} may hold only name, run and fix; it also holds ${extra.join(", ")}.`);
      if (typeof c.name !== "string" || !CHECK_NAME.test(c.name)) {
        throw new Exit(1, `${at} needs a name of lowercase letters, digits and "-", such as "commit-gate"; got ${JSON.stringify(c.name)}.`);
      }
      if (names.has(c.name)) throw new Exit(1, `checks[${JSON.stringify(hook)}] in ${where} names "${c.name}" twice; each check of a hook has its own name.`);
      names.add(c.name);
      if (typeof c.run !== "string" || !c.run.trim()) throw new Exit(1, `${at} ("${c.name}") needs run: the command to run from the repository's root.`);
      if (c.fix !== undefined && (typeof c.fix !== "string" || !c.fix.trim())) {
        throw new Exit(1, `${at} ("${c.name}") has an empty fix; say what the committer does when the check fails, or leave fix out.`);
      }
      return { name: c.name, run: c.run, ...(c.fix === undefined ? {} : { fix: c.fix }) };
    });
    if (checks.length > 0) out[hook] = checks;
  }
  return out;
}

/** Parses the --answers JSON; choice names and Repo-owned paths are checked later, against the modules. */
function parseAnswers(/** @type {string} */ raw) {
  let a;
  try {
    a = JSON.parse(raw);
  } catch (e) {
    throw new Exit(1, `--answers isn't valid JSON: ${/** @type {Error} */ (e).message}`);
  }
  if (!isObject(a)) throw new Exit(1, "--answers must be one JSON object.");
  const choices = a.choices ?? {};
  if (!isObject(choices) || Object.values(choices).some((v) => typeof v !== "string")) {
    throw new Exit(1, "choices must map each choice name to a string value.");
  }
  const repoOwned = a.repoOwned ?? [];
  if (!Array.isArray(repoOwned) || repoOwned.some((p) => typeof p !== "string" || !p)) {
    throw new Exit(1, "repoOwned must be a list of repository paths.");
  }
  const modules = a.modules ?? null;
  if (modules !== null && (!Array.isArray(modules) || modules.some((m) => typeof m !== "string"))) {
    throw new Exit(1, "modules must be a list of module names.");
  }
  const commands = a.commands ?? null;
  if (commands !== null && (!isObject(commands) || Object.values(commands).some((c) => typeof c !== "string"))) {
    throw new Exit(1, "commands must map each guardrail module to the command that runs it.");
  }
  const checks = a.checks === undefined || a.checks === null ? null : validateChecks(a.checks, "the answers");
  return /** @type {Answers} */ ({ traits: validateTraits(a.traits), choices, repoOwned, modules, commands, checks });
}

/** @param {Traits} traits */
function environmentOf(traits) {
  const pkgs = Object.values(traits.packages);
  const tested =
    pkgs.every((p) => p.language === "typescript" && p.runtime === "bun") &&
    pkgs.every((p) => p.ui === null || (p.ui.bundler === "vite" && p.ui.components === "shadcn")) &&
    pkgs.some((p) => p.ui !== null);
  return tested ? "Tested Environment" : "Adapted Engineering System";
}

/** Every choice a repository makes for its enabled modules, from each module's optional choices.json. */
function readChoiceDefs(/** @type {string} */ pkg, /** @type {string[]} */ modules) {
  /** @type {ChoiceDefs} */
  const defs = new Map();
  for (const module of modules) {
    const file = path.join(pkg, "modules", module, "choices.json");
    if (!fs.existsSync(file)) continue;
    for (const [name, def] of Object.entries(JSON.parse(fs.readFileSync(file, "utf8")))) {
      if (MACHINE_CHOICES.includes(name)) continue;
      const other = defs.get(name);
      if (other) throw new Exit(1, `modules "${other.module}" and "${module}" both define the choice "${name}".`);
      defs.set(name, { module, default: def.default, values: def.values });
    }
  }
  return defs;
}

/**
 * The stored choices, overlaid by the answers', with every missing choice at its default.
 * A bad answer is an error. A stored choice this revision retired is dropped, and a stored
 * value it no longer offers falls back to the default, each with a note for the output.
 * @param {ChoiceDefs} defs @param {Record<string, string>} stored @param {Record<string, string>} given
 */
function resolveChoices(defs, stored, given) {
  for (const [name, value] of Object.entries(given)) {
    const def = defs.get(name);
    if (!def) throw new Exit(1, `there is no choice named "${name}"${defs.size > 0 ? `; the choices are ${[...defs.keys()].join(", ")}` : " for the options turned on"}.`);
    if (!Object.hasOwn(def.values, value)) {
      throw new Exit(1, `the choice "${name}" has no value "${value}"; it offers ${Object.keys(def.values).join(", ")}.`);
    }
  }
  /** @type {string[]} */
  const notes = [];
  /** @type {Record<string, string>} */
  const kept = {};
  for (const [name, value] of Object.entries(stored)) {
    const def = defs.get(name);
    if (!def) notes.push(`Dropped the recorded choice "${name}": this Metastack revision no longer has it.`);
    else if (!Object.hasOwn(def.values, value)) {
      notes.push(`The recorded choice "${name}" was "${value}", which this revision no longer offers; it is now "${def.default}", the default.`);
    } else kept[name] = value;
  }
  const merged = { ...kept, ...given };
  const choices = Object.fromEntries([...defs].map(([name, def]) => [name, merged[name] ?? def.default]));
  return { choices, notes };
}

/**
 * Checks each Repo-owned path the answers name and records it under the first enabled module that ships a starter for it.
 * @param {string} repo @param {string} pkg @param {string[]} modules @param {string[]} paths @param {Record<string, string>} files
 */
function recordRepoOwned(repo, pkg, modules, paths, files) {
  for (const raw of paths) {
    const p = raw.replaceAll("\\", "/");
    if (path.posix.isAbsolute(p) || path.win32.isAbsolute(raw) || p.split("/").includes("..")) {
      throw new Exit(1, `the path ${raw} in repoOwned must be relative to the repository, with no "..".`);
    }
    const rel = path.posix.normalize(p);
    assertInside(repo, rel);
    if (rel === MANIFEST) throw new Exit(1, `${rel} can't be one of your own files: the install script writes it.`);
    files[rel] ??= modules.find((m) => fs.existsSync(path.join(pkg, "modules", m, "repo-owned", rel))) ?? "core";
  }
}

function dirtyPaths(/** @type {string} */ repo) {
  const r = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], repo);
  if (r.status !== 0) throw new Exit(1, `git status failed: ${r.stderr.trim()}`);
  const fields = r.stdout.split("\0");
  const dirty = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    if (/^[RC]/.test(entry)) i++; // renames and copies carry the old path next
    dirty.push(entry.slice(3));
  }
  return dirty;
}

/** @param {string} pkg */
const offeredModules = (pkg) =>
  fs
    .readdirSync(path.join(pkg, "modules"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

/** @param {string} pkg @param {string} name */
const isModule = (pkg, name) =>
  /^[a-z0-9][a-z0-9-]*$/.test(name) &&
  fs.statSync(path.join(pkg, "modules", name), { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * @param {string} pkg @param {Manifest | null} manifest @param {Answers | null} answers
 */
function resolveModules(pkg, manifest, answers) {
  if (!answers?.modules) {
    const modules = manifest?.modules ?? DEFAULT_MODULES;
    for (const m of modules) {
      if (!isModule(pkg, m)) {
        throw new Exit(1, `${MANIFEST} enables module ${JSON.stringify(m)}, which this Metastack revision doesn't ship; it offers ${offeredModules(pkg).join(", ")}.`);
      }
    }
    return modules;
  }
  for (const m of answers.modules) {
    if (!isModule(pkg, m)) {
      throw new Exit(1, `there is no module named ${JSON.stringify(m)}; the modules on offer are ${offeredModules(pkg).join(", ")}.`);
    }
  }
  return ["core", ...[...new Set(answers.modules)].filter((m) => m !== "core").sort()];
}

function readModuleDef(/** @type {string} */ pkg, /** @type {string} */ module) {
  const file = path.join(pkg, "modules", module, "module.json");
  if (!isModule(pkg, module) || !fs.existsSync(file)) return null;
  return /** @type {ModuleDef} */ (JSON.parse(fs.readFileSync(file, "utf8")));
}

/**
 * The command of each enabled Guardrail that runs one: the answers' over the Manifest's.
 * Run later from a committed file, it has the trust of a package.json script.
 * @param {string} pkg @param {string[]} modules @param {Record<string, string> | undefined} stored @param {Record<string, string> | null | undefined} given
 */
function resolveCommands(pkg, modules, stored, given) {
  const runsCommand = (/** @type {string} */ m) => ["command", "install"].includes(readGuardrail(pkg, m)?.trigger ?? "");
  for (const [m, c] of Object.entries(given ?? {})) {
    if (!modules.includes(m) || !runsCommand(m)) {
      throw new Exit(1, `commands names "${m}", which isn't an enabled guardrail that runs a command.`);
    }
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of modules) {
    if (!runsCommand(m)) continue;
    const c = given?.[m] ?? stored?.[m];
    if (c === undefined) throw new Exit(1, `module "${m}" runs a command, and the answers' commands give none for it, such as { "${m}": "bun run check" }.`);
    const problem = commandProblem(c);
    if (problem) throw new Exit(1, `the command for "${m}" ${given?.[m] === undefined ? `in ${MANIFEST}` : "in the answers"}, ${JSON.stringify(c)}, ${problem}.`);
    out[m] = c;
  }
  return out;
}

/** The check the Manifest names for a commit Guardrail: the one that carries its module's name. */
const commitCheck = (/** @type {{ checks?: Checks } | null | undefined} */ manifest, /** @type {string} */ module) =>
  manifest?.checks?.[COMMIT_HOOK]?.find((c) => c.name === module);

/**
 * What each git hook runs here: the answers' checks in place of the Manifest's. The check of a
 * commit Guardrail that is off would go on refusing commits, so a recorded one is dropped and named,
 * and the answers may not give one.
 * @param {string} pkg @param {string[]} modules @param {Checks | undefined} stored @param {Checks | null | undefined} given
 */
function resolveChecks(pkg, modules, stored, given) {
  const turnedOff = (/** @type {Check} */ c) => !modules.includes(c.name) && readGuardrail(pkg, c.name)?.trigger === "commit";
  const stray = (given?.[COMMIT_HOOK] ?? []).find(turnedOff);
  if (stray) {
    throw new Exit(1, `checks names "${stray.name}" under ${COMMIT_HOOK}, the commit check of a guardrail that isn't turned on. Name it in modules, or leave the check out.`);
  }
  const from = given ?? stored ?? {};
  const dropped = (from[COMMIT_HOOK] ?? []).filter(turnedOff).map((c) => c.name);
  const kept = (from[COMMIT_HOOK] ?? []).filter((c) => !turnedOff(c));
  const { [COMMIT_HOOK]: _, ...others } = from;
  return { checks: validateChecks(kept.length > 0 ? { ...others, [COMMIT_HOOK]: kept } : others, MANIFEST), dropped };
}

/** @returns {GuardrailDef | null} */
function readGuardrail(/** @type {string} */ pkg, /** @type {string} */ module) {
  const def = readModuleDef(pkg, module);
  return def?.guardrail ? { name: def.name, ...def.guardrail } : null;
}

/**
 * A module's `requires` names traits of the repository, or of a package (such as "ui"),
 * which then holds when any package has it.
 * @param {string} pkg @param {string[]} modules @param {Traits} traits
 */
function checkRequires(pkg, modules, traits) {
  const has = (/** @type {string} */ key) => traits.repository[key] != null || Object.values(traits.packages).some((p) => p[key] != null);
  for (const m of modules) {
    const missing = (readModuleDef(pkg, m)?.requires ?? []).filter((key) => !has(key));
    if (missing.length > 0) {
      throw new Exit(1, `module "${m}" needs the trait ${missing.map((k) => JSON.stringify(k)).join(", ")}, which neither the repository nor any package has in the traits. Turn the module off, or give the trait.`);
    }
  }
}

/** The enabled commit Guardrails the Manifest names no check for: a commit reaches none of them. */
function unchecked(/** @type {string} */ pkg, /** @type {string[]} */ modules, /** @type {Checks | undefined} */ checks) {
  return modules.flatMap((m) => {
    const def = readGuardrail(pkg, m);
    return def?.trigger === "commit" && !commitCheck({ checks }, m) ? [def.name] : [];
  });
}

function unproven(/** @type {string} */ pkg, /** @type {string[]} */ modules, /** @type {unknown} */ proofs) {
  return modules.flatMap((m) => {
    const def = readGuardrail(pkg, m);
    return def && !(isObject(proofs) && Object.hasOwn(proofs, m)) ? [def.name] : [];
  });
}

function removeEmptyParents(/** @type {string} */ repo, /** @type {string} */ rel) {
  for (let d = path.dirname(path.join(repo, rel)); d !== repo && fs.existsSync(d) && fs.readdirSync(d).length === 0; d = path.dirname(d)) {
    fs.rmdirSync(d);
  }
}

/**
 * Takes the files of modules now off out of the record, and returns those still in the repository:
 * they are the maintainer's, so the Installer names them and removes none.
 * @param {string} repo @param {Record<string, string>} files changed in place @param {string[]} modules
 */
function forgetFilesOf(repo, files, modules) {
  /** @type {{ path: string, module: string }[]} */
  const left = [];
  for (const p of Object.keys(files).sort()) {
    const module = files[p];
    if (modules.includes(module)) continue;
    delete files[p];
    assertInside(repo, p);
    if (fs.existsSync(path.join(repo, p))) left.push({ path: p, module });
  }
  return left;
}

/**
 * What the Installer leaves for the Bootstrap Skill to clear after modules are turned off:
 * their files, which are the maintainer's, and their package.json additions.
 * An addition a module still on also makes stays, unnamed.
 * @param {string} repo @param {string} pkg @param {string[]} turnedOff @param {{ path: string, module: string }[]} left @param {string[]} modules
 */
function leftoversOf(repo, pkg, turnedOff, left, modules) {
  const out = left.map((f) => `  ${f.path}: a file that is yours, from module "${f.module}"`);
  const pkgJson = path.join(repo, "package.json");
  const manifestJson = fs.existsSync(pkgJson) ? JSON.parse(fs.readFileSync(pkgJson, "utf8")) : null;
  for (const m of turnedOff) {
    const note = readModuleDef(pkg, m)?.leftover;
    if (note) out.push(`  ${note}`);
  }
  const fragmentOf = (/** @type {string} */ m) => {
    const file = path.join(pkg, "modules", m, "package-fragment.json");
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  };
  const kept = modules.map(fragmentOf).filter(Boolean);
  const stillAdded = (/** @type {string} */ field, /** @type {string} */ k) => kept.some((f) => Object.hasOwn(f[field] ?? {}, k));
  for (const m of turnedOff) {
    const fragment = fragmentOf(m);
    if (!manifestJson || !fragment) continue;
    const found = Object.keys(fragment.scripts ?? {})
      .filter((k) => Object.hasOwn(manifestJson.scripts ?? {}, k) && !stillAdded("scripts", k))
      .map((k) => `script "${k}"`);
    for (const field of ["dependencies", "devDependencies"]) {
      for (const k of Object.keys(fragment[field] ?? {})) {
        if (Object.hasOwn(manifestJson[field] ?? {}, k) && !stillAdded(field, k)) found.push(`${field === "devDependencies" ? "dev dependency" : "dependency"} "${k}"`);
      }
    }
    if (found.length > 0) out.push(`  package.json: ${found.join(", ")}, as module "${m}" adds them; remove each one it added here`);
  }
  return out;
}

/**
 * @param {Record<string, unknown>} m
 */
function manifestText(m) {
  const { schema, revision, modules, environment, traits, choices, commands, checks, files, proofs, ...rest } = m;
  const some = (/** @type {unknown} */ v) => isObject(v) && Object.keys(v).length > 0;
  const written = some(proofs) ? { proofs: Object.fromEntries(Object.keys(/** @type {object} */ (proofs)).sort().map((k) => [k, /** @type {Record<string, unknown>} */ (proofs)[k]])) } : {};
  const unknownKeys = isObject(proofs) ? rest : { ...rest, proofs };
  return JSON.stringify({ schema, revision, modules, environment, traits, choices, ...(some(commands) ? { commands } : {}), ...(some(checks) ? { checks } : {}), files, ...written, ...unknownKeys }, null, 2) + "\n";
}

/**
 * The Manifest a run writes. A recorded Proof stays only while what it proved is as it was: its Guardrail
 * is on, with the same command and, for a commit Guardrail, the same check.
 * @param {string} pkg @param {Manifest | null} old
 * @param {{ revision: string, modules: string[], environment: string, traits: Traits, choices: Record<string, string>, commands: Record<string, string>, checks: Checks, files: Record<string, string> }} next
 */
function serializeManifest(pkg, old, next) {
  const files = Object.fromEntries(Object.keys(next.files).sort().map((k) => [k, next.files[k]]));
  const sameCheck = (/** @type {string} */ g) => {
    const now = commitCheck(next, g);
    return readGuardrail(pkg, g)?.trigger !== "commit" || (now !== undefined && now.run === commitCheck(old, g)?.run);
  };
  const kept = (/** @type {string} */ g) => next.modules.includes(g) && old?.commands?.[g] === next.commands[g] && sameCheck(g);
  const proofs = isObject(old?.proofs) ? Object.fromEntries(Object.entries(old.proofs).filter(([g]) => kept(g))) : old?.proofs;
  return manifestText({ ...old, ...next, schema: SCHEMA, files, proofs });
}

/** Text --rules prints into the root map's table: one line, no cell break. */
const UNSAFE_IN_TABLE = /[\u0000-\u001f\u007f|]/;
/** The record of a Proof in progress. It lives in the git directory, where no commit can bring one. */
const PLANTING = "metastack-proof-in-progress.json";
const proofMessage = (/** @type {string} */ kind) => `Metastack proof: planted ${kind}`;
const FIX_MIN = 8;
/**
 * The harmless file a commit Guardrail's Proof commits after every plant was refused. Plain text at the root,
 * so no formatter, linter or secret scanner has anything to say about it; its kind names its planting record.
 */
const PASS_FILE = "planted-pass.txt";
const PASS_KIND = "pass";
const PASS_TEXT = "A harmless file the install script commits to check the hook lets a clean commit through.";
const DEFAULT_TIMEOUT = 600;

const notEnforced = (/** @type {string} */ name) => `${name} is not enforced. Leave its row out of the table in AGENTS.md and tell the maintainer.`;

/** Why a Guardrail's command can't be recorded or run, or null. @param {unknown} c */
function commandProblem(c) {
  if (typeof c !== "string" || !c.trim()) return "must be a command";
  if (UNSAFE_IN_TABLE.test(c)) return 'goes in the table in AGENTS.md, so it must be one line with no "|"';
  return null;
}

/** The real path of rel's deepest existing part, joined with the rest. @param {string} repo @param {string} rel */
function resolvedPath(repo, rel) {
  let p = path.join(repo, rel);
  const rest = [];
  while (!fs.lstatSync(p, { throwIfNoEntry: false })) {
    rest.unshift(path.basename(p));
    p = path.dirname(p);
  }
  try {
    return path.join(fs.realpathSync(p), ...rest);
  } catch {
    return path.join(p, ...rest); // a broken symlink
  }
}
const isUnder = (/** @type {string} */ p, /** @type {string} */ dir) => p === dir || p.startsWith(dir + path.sep);
/** This checkout's git directory, real path. @param {string} repo */
function gitDirOf(repo) {
  const r = git(["rev-parse", "--absolute-git-dir"], repo);
  if (r.status !== 0) throw new Exit(1, `git rev-parse --absolute-git-dir failed: ${r.stderr.trim()}`);
  return fs.realpathSync(r.stdout.trim());
}

/** A repository path from a Guardrail Proof, or a problem with it. @param {string} repo @param {unknown} file @param {string} label */
function proofPath(repo, file, label) {
  if (typeof file !== "string" || !file) return { problem: `${label} must name a file in the repository.` };
  const p = file.replaceAll("\\", "/");
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(file) || p.split("/").includes("..")) {
    return { problem: `${label} ${file} must be relative to the repository, with no "..".` };
  }
  const rel = path.posix.normalize(p);
  if (rel.split("/").some((s) => s.toLowerCase() === ".git")) return { problem: `${label} ${rel} is inside git's own folder; plant in the working tree.` };
  try {
    assertInside(repo, rel);
  } catch (e) {
    return { problem: `${label}: ${/** @type {Error} */ (e).message}` };
  }
  if (isUnder(resolvedPath(repo, rel), gitDirOf(repo))) return { problem: `${label} ${rel} is inside git's own folder; plant in the working tree.` };
  return { rel };
}

/** The made-up packages an install Proof's planted project may depend on, served by fixtureRegistry. */
const FRESH = "metastack-planted-fresh";
const SCRIPTED = "metastack-planted-script";
const FIXTURES = [FRESH, SCRIPTED];
/** The file the planted dependency's install script makes, if it runs. */
const SCRIPT_RAN = "metastack-install-script-ran";

/** The folder an install Proof plants its project in: one new top-level folder whose name starts with "planted". */
const plantedFolder = (/** @type {string} */ rel) => (/^planted[^/]*\/package\.json$/.test(rel) ? rel.split("/")[0] : null);

const PLANT_KEYS = ["private", "name", "version", "packageManager", "dependencies"];

/**
 * Why an install Proof's planted project can't be planted. It is run as a package manager's own
 * project, so it may hold nothing that runs or fetches: no scripts, and only its kind's made-up
 * package at exactly 1.0.0. Checked on a fresh Proof and on one read back from the Manifest.
 * @param {string} at @param {string} rel @param {unknown} planted @param {string | undefined} fixture
 */
function installPlantProblems(at, rel, planted, fixture) {
  const problems = [];
  if (!plantedFolder(rel)) problems.push(`${at}.file ${rel} must be package.json in a new folder whose name starts with "planted", at the repository root, such as planted-release-age/package.json.`);
  if (!fixture) return [...problems, `${at}.kind names no made-up package in the module's fixtures, so it can't be planted.`];
  let doc = null;
  try {
    doc = JSON.parse(/** @type {string} */ (planted));
  } catch {}
  if (!isObject(doc) || !isObject(doc.dependencies)) {
    return [...problems, `${at}.planted must be a package.json whose dependencies depend only on ${FRESH} or ${SCRIPTED}, the packages the install script serves, so the proof never reaches a real registry.`];
  }
  const extra = Object.keys(doc).filter((k) => !PLANT_KEYS.includes(k));
  if (extra.length > 0) problems.push(`${at}.planted may hold only ${PLANT_KEYS.slice(0, -1).join(", ")} and ${PLANT_KEYS.at(-1)}; it also holds ${extra.join(", ")}.`);
  const deps = Object.entries(doc.dependencies);
  if (deps.length !== 1 || deps[0][0] !== fixture || deps[0][1] !== "1.0.0") {
    problems.push(`${at}.planted must depend on ${fixture} at exactly "1.0.0" and on nothing else, the package the install script serves for ${at}.kind.`);
  }
  if (doc.private !== undefined && doc.private !== true) problems.push(`${at}.planted's private must be true.`);
  for (const k of ["name", "version"]) {
    if (doc[k] !== undefined && (typeof doc[k] !== "string" || !/^[a-z0-9][a-z0-9._-]*$/.test(doc[k]))) problems.push(`${at}.planted's ${k} must be a plain lowercase name.`);
  }
  if (doc.packageManager !== undefined && (typeof doc.packageManager !== "string" || !/^(npm|pnpm|yarn|bun)@[0-9][0-9A-Za-z.+-]*$/.test(doc.packageManager))) {
    problems.push(`${at}.planted's packageManager must be <npm|pnpm|yarn|bun>@<version>, as the repository's package.json gives it.`);
  }
  return problems;
}

/** Each package manager the recorded traits name, by the packages' packageManager. @param {Manifest} manifest */
const managersOf = (manifest) => [...new Set(Object.values(manifest.traits?.packages ?? {}).map((p) => p.packageManager).filter((m) => typeof m === "string"))];

/**
 * The root package.json fields an install Guardrail needs for the repository's package managers, or why they can't be had.
 * @param {string} repo @param {GuardrailDef} guardrail @param {string[]} managers @param {string} command
 */
function packageFieldsFor(repo, guardrail, managers, command) {
  const names = [...new Set(managers.flatMap((m) => guardrail.packageFields?.[m] ?? []))];
  if (names.length === 0) return { fields: {} };
  let root = null;
  try {
    root = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  } catch {}
  /** @type {Record<string, unknown>} */
  const fields = {};
  for (const n of names) {
    if (!isObject(root) || !Object.hasOwn(root, n)) {
      return { problem: `package.json has no ${n}, which ${command} needs before this guardrail can be proven. Set it as the module's guide says, then prove it again.` };
    }
    fields[n] = root[n];
  }
  return { fields };
}

/** A .tgz holding the given files, as a registry serves a package: tar's ustar format, gzipped. @param {Record<string, string>} files */
function tarball(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    const sum = header.reduce((a, b) => a + b, 0);
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks), { level: 9 });
}

/**
 * A registry on 127.0.0.1 serving the two made-up packages: one published the moment it is
 * asked for, and one published long ago whose postinstall script makes $METASTACK_SCRIPT_RAN.
 * @returns {Promise<{ url: string, close: () => void }>}
 */
function fixtureRegistry() {
  const scripts = { [FRESH]: {}, [SCRIPTED]: { postinstall: `touch "\${METASTACK_SCRIPT_RAN:-${SCRIPT_RAN}}"` } };
  const tgz = Object.fromEntries(FIXTURES.map((n) => [n, tarball({ "package/package.json": JSON.stringify({ name: n, version: "1.0.0", scripts: scripts[n] }) })]));
  const server = http.createServer((req, res) => {
    const want = decodeURIComponent((req.url ?? "/").slice(1).split("?")[0]);
    const file = want.match(/^([^/]+)\/-\/\1-1\.0\.0\.tgz$/);
    const name = file ? file[1] : want.replace(/\/$/, "");
    if (!FIXTURES.includes(name)) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "Not found" }));
      return;
    }
    if (file) {
      res.writeHead(200, { "content-type": "application/octet-stream" }).end(tgz[name]);
      return;
    }
    const published = name === FRESH ? new Date().toISOString() : "2000-01-01T00:00:00.000Z";
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    const data = tgz[name];
    const version = {
      name,
      version: "1.0.0",
      scripts: scripts[name],
      ...(name === SCRIPTED ? { hasInstallScript: true } : {}),
      dist: {
        tarball: `http://127.0.0.1:${port}/${name}/-/${name}-1.0.0.tgz`,
        shasum: createHash("sha1").update(data).digest("hex"),
        integrity: "sha512-" + createHash("sha512").update(data).digest("base64"),
      },
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": version }, time: { created: published, modified: published, "1.0.0": published } }));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
      resolve({ url: `http://127.0.0.1:${port}/`, close: () => server.close() });
    });
  });
}

/**
 * The environment an install Proof's command runs in: the registry for every package manager,
 * and home, caches and the script marker inside the planted folder, so nothing is written
 * outside the repository and no user-level setting decides the result.
 * @param {string} dir absolute planted folder @param {string} registry
 */
function installEnv(dir, registry) {
  const home = path.join(dir, ".home");
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    COREPACK_HOME: path.join(home, ".corepack"),
    BUN_INSTALL_CACHE_DIR: path.join(home, ".bun-cache"),
    npm_config_cache: path.join(home, ".npm"),
    npm_config_userconfig: path.join(home, ".npmrc"),
    npm_config_store_dir: path.join(home, ".pnpm-store"),
    pnpm_config_store_dir: path.join(home, ".pnpm-store"),
    YARN_CACHE_FOLDER: path.join(home, ".yarn-cache"),
    YARN_GLOBAL_FOLDER: path.join(home, ".yarn-global"),
    npm_config_registry: registry,
    YARN_NPM_REGISTRY_SERVER: registry.replace(/\/$/, ""),
    YARN_UNSAFE_HTTP_WHITELIST: "127.0.0.1",
    YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
    METASTACK_SCRIPT_RAN: path.join(dir, SCRIPT_RAN),
  };
}

/**
 * Checks what a Guardrail Proof plants, excuses and baselines. A fresh Proof and one read back
 * from the Manifest go through the same checks. @param {string} repo @param {GuardrailDef} guardrail @param {Record<string, unknown>} p
 */
function checkPlan(repo, guardrail, p) {
  const name = guardrail.name;
  const allowed = [...guardrail.kinds, ...guardrail.optionalKinds];
  const excusable = [...allowed, ...Object.keys(guardrail.settings ?? {})];
  /** @type {string[]} */
  const problems = [];
  const violations = Array.isArray(p.violations) ? p.violations : [];
  if (violations.length === 0) problems.push("violations must list at least one violation to plant.");
  /** @type {Plant[]} */
  const toPlant = [];
  violations.forEach((v, i) => {
    const at = `violations[${i}]`;
    if (!isObject(v)) return problems.push(`${at} must be an object.`);
    if (typeof v.kind !== "string" || !allowed.includes(v.kind)) {
      problems.push(`${at}.kind ${JSON.stringify(v.kind)} isn't a kind ${name} checks; it checks ${allowed.join(", ")}.`);
    }
    if (typeof v.planted !== "string" || !v.planted.trim()) problems.push(`${at}.planted must hold the text to plant.`);
    const { rel, problem } = proofPath(repo, v.file, `${at}.file`);
    if (problem) problems.push(problem);
    if (typeof v.fix !== "string" || v.fix.trim().length < FIX_MIN) {
      problems.push(`${at}.fix must hold at least ${FIX_MIN} characters of the words the guardrail's own message gives for this violation.`);
    } else if (rel && rel.includes(v.fix.trim())) {
      problems.push(`${at}.fix ${JSON.stringify(v.fix)} is part of the planted path ${rel}, so any output naming the file holds it; take the words from the tool's message.`);
    }
    if (rel === PASS_FILE && guardrail.trigger === "commit") problems.push(`${at}.file ${PASS_FILE} is the harmless file the install script commits after the plants; plant the violation in another file.`);
    if (rel && guardrail.trigger === "install") problems.push(...installPlantProblems(at, rel, v.planted, guardrail.fixtures?.[/** @type {string} */ (v.kind)]));
    if (rel) toPlant.push({ kind: /** @type {string} */ (v.kind), file: rel, planted: /** @type {string} */ (v.planted), fix: /** @type {string} */ (v.fix) });
  });

  const unavailable = p.unavailable ?? [];
  if (!Array.isArray(unavailable)) problems.push("unavailable must be a list of { kind, reason }.");
  /** @type {{ kind: string, reason: string }[]} */
  const excused = [];
  for (const [i, u] of (Array.isArray(unavailable) ? unavailable : []).entries()) {
    if (!isObject(u) || typeof u.kind !== "string" || !excusable.includes(u.kind)) {
      problems.push(`unavailable[${i}].kind ${JSON.stringify(isObject(u) ? u.kind : u)} isn't a kind ${name} checks; it checks ${excusable.join(", ")}.`);
    } else if (typeof u.reason !== "string" || !u.reason.trim()) {
      problems.push(`unavailable[${i}] lists ${u.kind} with no reason; say why this repository can't check it.`);
    } else if (UNSAFE_IN_TABLE.test(u.reason)) {
      problems.push(`unavailable[${i}].reason ${JSON.stringify(u.reason)} is printed with the table in AGENTS.md, so it must be one line with no "|".`);
    } else excused.push({ kind: u.kind, reason: u.reason });
  }
  for (const kind of guardrail.kinds) {
    if (!violations.some((v) => isObject(v) && v.kind === kind) && !excused.some((u) => u.kind === kind)) {
      problems.push(`no planted violation covers ${kind}, and unavailable doesn't list it with a reason.`);
    }
  }

  /** @type {NonNullable<Proof["baselines"]>} */
  const baselines = [];
  if (p.baselines !== undefined && !Array.isArray(p.baselines)) problems.push("baselines must be a list of { file, count, note }.");
  for (const [i, b] of (Array.isArray(p.baselines) ? p.baselines : []).entries()) {
    const { rel, problem } = isObject(b) ? proofPath(repo, b.file, `baselines[${i}].file`) : { rel: null, problem: `baselines[${i}] must be { file, count, note }.` };
    if (problem) problems.push(problem);
    else if (rel && !fs.existsSync(path.join(repo, rel))) problems.push(`baselines[${i}].file ${rel} isn't in the repository.`);
    else if (isObject(b) && (!Number.isInteger(b.count) || /** @type {number} */ (b.count) < 0)) {
      problems.push(`baselines[${i}].count must be the number of existing violations ${rel} holds, so a later run can tell whether it grew.`);
    } else if (rel && isObject(b)) baselines.push({ file: rel, count: /** @type {number} */ (b.count), ...(typeof b.note === "string" ? { note: b.note } : {}) });
  }
  // Only a recorded Proof carries pass, written by the install script; one recorded before it existed has none.
  if (p.pass !== undefined) {
    const ok = guardrail.trigger === "commit" && isObject(p.pass) && p.pass.file === PASS_FILE && typeof p.pass.seconds === "number" && Number.isFinite(p.pass.seconds) && p.pass.seconds >= 0;
    if (!ok) problems.push(`pass must be { "file": "${PASS_FILE}", "seconds": <number> }, and only a commit guardrail has one.`);
  }
  return { problems, toPlant, excused, baselines };
}

const noCheck = (/** @type {string} */ g) => `${MANIFEST} names no commit check for it: checks["${COMMIT_HOOK}"] has none named "${g}".`;

/**
 * Why a commit here doesn't reach the machine's Hook Folder, or null when it does. The Hook Folder is the
 * only thing that runs a check the Manifest names, so a commit Guardrail is proven, and enforced, only through it.
 * @param {string} repo
 */
function unwired(repo) {
  const { hooks } = machinePaths();
  const used = effectiveHooksPath(repo);
  const setUp = "Run `metastack setup` to set Metastack up on this machine.";
  if (!used) return `git runs no machine-wide hooks here, so nothing runs this repository's commit checks. ${setUp}`;
  if (!samePath(used, hooks)) {
    const at = checkout(repo);
    const own = at ? ownHooks(at).configured : null;
    if (own) return `git runs the hooks in ${used} here, which this repository's own git settings name, and not Metastack's in ${hooks}, so nothing runs this repository's commit checks. Run \`metastack doctor --fix\`, which puts git back on Metastack's hooks and keeps that folder's hooks running after them.`;
    return `git runs the hooks in ${used} here and not Metastack's in ${hooks}, so nothing runs this repository's commit checks. ${setUp}`;
  }
  const hook = path.join(hooks, COMMIT_HOOK);
  const st = fs.statSync(hook, { throwIfNoEntry: false });
  if (!st?.isFile() || !(st.mode & 0o111)) return `${hook} is missing or can't be run, so nothing runs this repository's commit checks. ${setUp}`;
  return null;
}

/** Why a Guardrail's command and Proof, as the Manifest records them, fail the checks fresh ones get. */
function storedProblems(/** @type {string} */ repo, /** @type {GuardrailDef} */ guardrail, /** @type {Manifest} */ manifest, /** @type {string} */ g) {
  /** @type {string[]} */
  const problems = [];
  if (guardrail.trigger !== "commit") {
    const c = manifest.commands?.[g];
    const problem = commandProblem(c);
    if (problem) problems.push(`its command, ${JSON.stringify(c)}, ${problem}.`);
  } else if (!commitCheck(manifest, g)) problems.push(noCheck(g));
  const proof = isObject(manifest.proofs) ? manifest.proofs[g] : undefined;
  if (!isObject(proof)) problems.push("its Proof isn't a JSON object.");
  else problems.push(...checkPlan(repo, guardrail, proof).problems);
  return problems;
}

/** The commit HEAD names, or null on a branch with no commits yet. */
const headOf = (/** @type {string} */ repo) => git(["rev-parse", "-q", "--verify", "HEAD"], repo).stdout.trim() || null;

/** Whether any process of a process group is still running. */
function groupAlive(/** @type {number} */ group) {
  try {
    process.kill(-group, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
}

/** Writes the record of a Proof in progress whole, so a kill never leaves half of one. */
function writePlanting(/** @type {string} */ marker, /** @type {Planting} */ planting) {
  fs.writeFileSync(`${marker}.tmp`, JSON.stringify(planting) + "\n");
  fs.renameSync(`${marker}.tmp`, marker);
}

/** Where the record of a Proof in progress lives: this checkout's git directory. */
function markerOf(/** @type {string} */ repo) {
  const r = git(["rev-parse", "--absolute-git-dir"], repo);
  if (r.status !== 0) throw new Exit(1, `git rev-parse --absolute-git-dir failed: ${r.stderr.trim()}`);
  return path.join(r.stdout.trim(), PLANTING);
}

/** Why the repository can't take a planted violation right now, or null. @param {string} repo @param {string[]} files */
function cannotPlant(repo, files) {
  const problems = [];
  if (git(["diff", "--cached", "--quiet"], repo).status !== 0) {
    problems.push("the index has staged changes; commit or unstage them first, since a planted commit must hold only the planted file.");
  }
  for (const f of new Set(files)) {
    if (fs.lstatSync(path.join(repo, f), { throwIfNoEntry: false }) || git(["ls-files", "--", f], repo).stdout) {
      problems.push(f === PASS_FILE ? `${f} already exists, and the install script commits a harmless file there; move or delete it.` : `${f} already exists; plant the violation in a new file.`);
    }
  }
  for (const dir of new Set(files.map(plantedFolder).filter((d) => d !== null))) {
    if (fs.lstatSync(path.join(repo, dir), { throwIfNoEntry: false }) || git(["ls-files", "--", dir], repo).stdout) {
      problems.push(`${dir}/ already exists; an install Proof plants its project in a new folder.`);
    }
  }
  return problems;
}

/** Reads the record of an interrupted Proof, checking its paths as a fresh Proof's are. @param {string} repo @param {string} marker */
function readPlanting(repo, marker) {
  let p;
  try {
    p = JSON.parse(fs.readFileSync(marker, "utf8"));
  } catch (e) {
    return { problem: `it can't be read: ${/** @type {Error} */ (e).message}` };
  }
  if (!isObject(p)) return { problem: "it isn't a JSON object" };
  const problems = [];
  if (typeof p.kind !== "string" || !/^[a-z-]+$/.test(p.kind)) problems.push(`its kind ${JSON.stringify(p.kind)} isn't a guardrail kind`);
  const { rel, problem } = proofPath(repo, p.file, "its file");
  if (problem) problems.push(problem);
  if (p.head !== null && (typeof p.head !== "string" || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(p.head))) problems.push(`its head ${JSON.stringify(p.head)} isn't a commit id`);
  const dirs = Array.isArray(p.dirs) ? p.dirs : [null];
  if (dirs.some((d) => typeof d !== "string" || !rel?.startsWith(d + "/") || proofPath(repo, d, "dir").problem)) {
    problems.push(`its dirs ${JSON.stringify(p.dirs)} must list folders that hold ${rel ?? "its file"}`);
  }
  if (p.group !== undefined && !(Number.isInteger(p.group) && /** @type {number} */ (p.group) > 1)) problems.push(`its group ${JSON.stringify(p.group)} isn't a process group`);
  if (p.tree !== undefined && (!rel || p.tree !== plantedFolder(rel) || !dirs.includes(p.tree))) problems.push(`its tree ${JSON.stringify(p.tree)} must be the new planted folder that holds ${rel ?? "its file"}`);
  if (p.stash !== undefined && !(Array.isArray(p.stash) && p.stash.every((id) => typeof id === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(id)))) {
    problems.push(`its stash ${JSON.stringify(p.stash)} must list commit ids`);
  }
  if (problems.length > 0) return { problem: problems.join("; ") };
  return { planting: /** @type {Planting} */ ({ kind: p.kind, file: rel, head: p.head, dirs, group: p.group, ...(p.tree ? { tree: p.tree } : {}), ...(p.stash ? { stash: p.stash } : {}) }) };
}

/** The commit ids of the stash entries, newest first. The stash is shared by every worktree of the repository. */
function stashList(/** @type {string} */ repo) {
  return git(["stash", "list", "--format=%H"], repo).stdout.split("\n").filter(Boolean);
}

/**
 * Drops each stash entry the Proof's run added, by its id. An entry is the run's own only when it wasn't
 * there before and holds the planted file (another worktree may stash meanwhile), and it is dropped only when
 * it holds nothing else: a hook such as lint-staged --hide-unstaged also sets the maintainer's uncommitted
 * work aside there, and then the entry is that work's only copy, so it is kept and the maintainer is told.
 * @param {string} repo @param {Planting} planting @param {(args: string[]) => void} step @param {(why: string) => Exit} later
 */
function dropOwnStashes(repo, planting, step, later) {
  const before = new Set(planting.stash);
  const ok = (/** @type {string[]} */ args) => git(args, repo).status === 0;
  const others = [".", `:(exclude,literal)${planting.file}`];
  const holdsPlant = (/** @type {string} */ id) => ok(["cat-file", "-e", `${id}^2:${planting.file}`]) || ok(["cat-file", "-e", `${id}:${planting.file}`]);
  const onlyPlant = (/** @type {string} */ id) =>
    !ok(["rev-parse", "-q", "--verify", `${id}^3`]) &&
    ok(["diff", "--quiet", `${id}^1`, id, "--", ...others]) &&
    ok(["diff", "--quiet", `${id}^1`, `${id}^2`, "--", ...others]);
  const own = stashList(repo).filter((id) => !before.has(id) && holdsPlant(id));
  for (const id of own) {
    if (!onlyPlant(id)) {
      console.error(
        `metastack: stash entry ${id} holds uncommitted work that a hook of the stopped proof set aside, so Metastack kept it. ` +
          `Get the work back: git stash apply ${id}, then git rm -q -f -- ${planting.file} (the planted file, which the entry holds too). Drop the entry once you have checked the work.`,
      );
      continue;
    }
    // git drops by position, and positions shift when another worktree stashes, even between a check and the
    // drop. So each drop says which entry went (in the C locale, whose wording is fixed), or failing that the
    // ids before and after show it, and an entry that wasn't ours goes back.
    for (let tries = 0; tries < 3; tries++) {
      const was = stashList(repo);
      const at = was.indexOf(id);
      if (at < 0) break;
      const r = git(["stash", "drop", `stash@{${at}}`], repo, { env: { ...process.env, LC_ALL: "C" } });
      if (r.status !== 0) throw later(`git stash drop stash@{${at}} failed: ${(r.stderr || r.stdout).trim()}`);
      const left = new Set(stashList(repo));
      const dropped = r.stdout.match(/^Dropped \S+ \(([0-9a-f]{40,64})\)$/m)?.[1] ?? was.find((x) => !left.has(x));
      if (!dropped) throw later(`git stash drop stash@{${at}} didn't say which entry it dropped, and ${id} is ${left.has(id) ? "still there" : "gone"}. Check git stash list.`);
      if (dropped === id) break;
      step(["stash", "store", "-q", "-m", git(["log", "-1", "--format=%s", dropped], repo).stdout.trim(), dropped]);
      console.error(`metastack: another worktree stashed while the Proof cleaned up, so its entry ${dropped} was dropped by position and stored again; it is now stash@{0}.`);
    }
  }
}

/**
 * Removes a planted file, unstages it and undoes the commit it made, drops the stash entries its run added
 * (a hook such as lint-staged backs up the index there, and a run stopped mid-hook leaves the backup), then
 * deletes the record. During the run
 * that planted it (indexWasClean), it resets the whole index, since a hook may have staged other files too;
 * recovering a later run's interrupted Proof, it unstages only the planted file and keeps the maintainer's staging.
 * Stops, keeping the record for the next run, while git holds the index or a git step fails, and
 * leaves HEAD alone unless it is the Proof's own commit on top of the commit the Proof started from.
 * @param {string} repo @param {Planting} planting @param {string} marker
 */
function undoPlant(repo, planting, marker, indexWasClean = false) {
  const later = (/** @type {string} */ why) =>
    new Exit(1, `${why}\nThe proof that planted ${planting.file} isn't cleaned up yet. Its record stays in ${marker}, and the next run of the install script finishes the cleanup.`);
  if (planting.group && groupAlive(planting.group)) {
    throw later(`the guardrail run it started, process group ${planting.group}, is still running and may still commit. Wait for it to end, or stop it with kill -TERM -${planting.group}.`);
  }
  const lock = path.join(path.dirname(marker), "index.lock");
  if (fs.existsSync(lock)) {
    throw later(`git holds ${lock}: a git command is still running, likely the planted commit's hook. Wait for it to end; if no git command is running, delete ${lock}.`);
  }
  const step = (/** @type {string[]} */ args) => {
    const r = git(args, repo);
    if (r.status !== 0) throw later(`git ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  };
  const now = headOf(repo);
  if (now !== planting.head) {
    const subject = now ? git(["log", "-1", "--format=%s", "HEAD"], repo).stdout.trim() : null;
    const parent = now ? git(["rev-parse", "-q", "--verify", "HEAD^"], repo).stdout.trim() || null : undefined;
    if (subject !== proofMessage(planting.kind) || parent !== planting.head) {
      throw new Exit(
        1,
        `HEAD is ${now ?? "unborn"}, which isn't the proof's planted commit on top of ${planting.head ?? "an empty branch"}, so the install script leaves HEAD alone.\n` +
          `Undo the planted commit yourself if one landed, remove ${planting.file} if it is there, then delete ${marker}.`,
      );
    }
    step(planting.head ? ["reset", "-q", "--soft", planting.head] : ["update-ref", "-d", "HEAD"]);
  }
  if (!indexWasClean) step(["rm", "-q", "--cached", "--ignore-unmatch", "--", planting.file]);
  else step(planting.head ? ["reset", "-q", planting.head] : ["read-tree", "--empty"]);
  if (planting.stash) dropOwnStashes(repo, planting, step, later);
  fs.rmSync(path.join(repo, planting.file), { force: true });
  // An install Proof's folder also holds the copied settings, the install and its caches.
  if (planting.tree) fs.rmSync(path.join(repo, planting.tree), { recursive: true, force: true });
  for (const d of planting.dirs) {
    const dir = path.join(repo, d);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
  fs.rmSync(marker, { force: true });
}

function recoverInterruptedProof(/** @type {string} */ repo) {
  const marker = markerOf(repo);
  if (!fs.existsSync(marker)) return;
  const { planting, problem } = readPlanting(repo, marker);
  if (!planting) {
    throw new Exit(
      1,
      `${marker} should record an interrupted proof, but ${problem}. Nothing was undone.\n` +
        `Look in git status and git log for a planted file and a commit named "Metastack proof", undo them, then delete ${marker}.`,
    );
  }
  undoPlant(repo, planting, marker);
  console.error(`metastack: finished an interrupted proof: removed and unstaged ${planting.file}, and undid any commit it made.`);
  const staged = git(["diff", "--cached", "--name-only"], repo).stdout.trim().split("\n").filter(Boolean);
  for (const f of staged) {
    console.error(`metastack: ${f} is still staged. Metastack left it as it is: if you didn't stage it, a hook of the interrupted Proof may have, so unstage it with git restore --staged -- ${f}.`);
  }
}

/** The lines of a run's output worth keeping: those naming the file or the fix, and the last three. */
function keptOutput(/** @type {string} */ output, /** @type {string} */ file, /** @type {string} */ fix) {
  const lines = output.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const keep = new Set(lines.flatMap((l, i) => (l.includes(file) || l.includes(fix) || i >= lines.length - 3 ? [i] : [])));
  return lines.filter((_, i) => keep.has(i)).join("\n");
}

const SIGNALS = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
/** The signal that asked a Proof to stop, and the Guardrail run in progress. */
const stopping = { signal: /** @type {NodeJS.Signals | null} */ (null), child: /** @type {import("node:child_process").ChildProcess | null} */ (null) };
/** Signals a run and everything it started: each run leads its own process group. */
function killGroup(/** @type {import("node:child_process").ChildProcess} */ child, /** @type {NodeJS.Signals} */ signal) {
  try {
    process.kill(-(/** @type {number} */ (child.pid)), signal);
  } catch {} // the group already ended
}
function onSignal(/** @type {NodeJS.Signals} */ signal) {
  stopping.signal ??= signal;
  if (stopping.child) killGroup(stopping.child, "SIGTERM");
}

function timeLimit() {
  const raw = process.env.METASTACK_PROOF_TIMEOUT;
  const seconds = raw === undefined || raw === "" ? DEFAULT_TIMEOUT : Number(raw);
  if (!(seconds > 0)) throw new Exit(1, `METASTACK_PROOF_TIMEOUT is ${JSON.stringify(raw)}; set it to a number of seconds.`);
  return seconds;
}

/**
 * Runs the Guardrail once, stopping it and all it started at the time limit or on a signal.
 * @param {string} repo @param {string | null} command (null: a real git commit) @param {string} kind @param {number} limit
 * @param {(group: number) => void} started called with the run's process group
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [where] an install Proof's planted folder and environment
 * @returns {Promise<{ status: number | null, signal: NodeJS.Signals | null, output: string, timedOut: boolean, error?: Error }>}
 */
function runGuardrail(repo, command, kind, limit, started, where = {}) {
  return new Promise((resolve) => {
    const child =
      command === null
        ? spawn("git", ["commit", "-m", proofMessage(kind)], { cwd: repo, detached: true, stdio: ["ignore", "pipe", "pipe"] })
        : spawn(command, { cwd: where.cwd ?? repo, env: where.env ?? process.env, detached: true, shell: true, stdio: ["ignore", "pipe", "pipe"] });
    stopping.child = child;
    if (child.pid) started(child.pid);
    let output = "";
    let timedOut = false;
    child.stdout?.setEncoding("utf8").on("data", (d) => (output += d));
    child.stderr?.setEncoding("utf8").on("data", (d) => (output += d));
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child, "SIGTERM");
      setTimeout(() => killGroup(child, "SIGKILL"), 5000).unref();
    }, limit * 1000);
    const done = (/** @type {number | null} */ status, /** @type {NodeJS.Signals | null} */ signal, /** @type {Error} */ [error] = []) => {
      clearTimeout(timer);
      stopping.child = null;
      resolve({ status, signal, output, timedOut, ...(error ? { error } : {}) });
    };
    child.on("error", (e) => done(null, null, [e]));
    // A process forked while the group was signalled can miss the signal: sweep the group once its leader ends.
    child.on("exit", () => (stopping.signal || timedOut) && killGroup(child, "SIGKILL"));
    child.on("close", (status, signal) => done(status, signal));
  });
}

/**
 * Plants each violation in turn, runs the Guardrail's trigger, and undoes the plant whatever happens.
 * An install Guardrail's plant is a project in a new folder: the repository's settings files from
 * the module's config are copied in beside it, and the command runs there against fixtureRegistry.
 * A signal stops the run in progress, undoes its plant and ends the Installer with nothing recorded.
 * @param {string} repo @param {GuardrailDef} guardrail @param {string | null} command (null: a real git commit) @param {Plant[]} violations
 * @param {string[]} [managers] the repository's package managers, from its traits
 */
async function runPlanted(repo, guardrail, command, violations, managers = []) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Violation[]} */
  const recorded = [];
  /** @type {Proof["pass"]} */
  let pass;
  /** Why the harmless commit was refused, kept apart from the plants' problems: it says the hook is broken, not that it lets a violation through. */
  let broken = /** @type {string | null} */ (null);
  /** Problems that say the check never judged the plant: it didn't finish, or failed with no word of the planted file or its fix. */
  let unjudged = 0;
  const marker = markerOf(repo);
  const limit = timeLimit();
  const ran = command ?? "git commit";
  const install = guardrail.trigger === "install";
  const needed = install && command !== null ? packageFieldsFor(repo, guardrail, managers, command) : { fields: {} };
  if (needed.problem) return { problems: [needed.problem], recorded: [], broken: null, judged: true };
  const registry = install ? await fixtureRegistry() : null;
  /**
   * Plants one file, runs the Guardrail once, and undoes the plant whatever happens.
   * @param {Plant} v
   */
  const plantAndRun = async (v) => {
    const disk = path.join(repo, v.file);
    const dirs = [];
    for (let d = path.posix.dirname(v.file); d !== "." && !fs.existsSync(path.join(repo, d)); d = path.posix.dirname(d)) dirs.push(d);
    const tree = install ? plantedFolder(v.file) : null;
    /** @type {Planting} */
    const planting = { kind: v.kind, file: v.file, head: headOf(repo), dirs, ...(tree ? { tree } : {}), stash: stashList(repo) };
    writePlanting(marker, planting);
    let r;
    let scriptRan = false;
    let seconds = 0;
    try {
      fs.mkdirSync(path.dirname(disk), { recursive: true });
      // An install plant also gets the root package.json fields its package manager reads, such as Bun's trustedDependencies.
      const text = install ? JSON.stringify({ ...JSON.parse(v.planted), ...needed.fields }, null, 2) : v.planted;
      fs.writeFileSync(disk, text.endsWith("\n") ? text : text + "\n");
      if (command === null) git(["add", "--", v.file], repo);
      /** @type {{ cwd?: string, env?: NodeJS.ProcessEnv }} */
      const where = {};
      if (tree && registry) {
        where.cwd = path.join(repo, tree);
        where.env = installEnv(where.cwd, registry.url);
        fs.mkdirSync(path.join(where.cwd, ".home"));
        for (const f of guardrail.config ?? []) {
          assertInside(repo, f);
          const from = path.join(repo, f);
          if (fs.lstatSync(from, { throwIfNoEntry: false })?.isFile()) fs.copyFileSync(from, path.join(where.cwd, path.basename(f)));
        }
      }
      const started = performance.now();
      r = await runGuardrail(repo, command, v.kind, limit, (group) => writePlanting(marker, { ...planting, group }), where);
      seconds = Math.round((performance.now() - started) / 100) / 10;
      if (where.cwd) {
        scriptRan = [path.join(where.cwd, SCRIPT_RAN), path.join(where.cwd, "node_modules", SCRIPTED, SCRIPT_RAN)].some((f) => fs.existsSync(f));
      }
    } finally {
      undoPlant(repo, planting, marker, true);
    }
    return { r, scriptRan, seconds, output: r.output.replace(/\u001b\[[0-9;]*m/g, "") };
  };
  /** Why a run that didn't finish says nothing about the plant, or null. @param {Awaited<ReturnType<typeof runGuardrail>>} r @param {Plant} v */
  const unfinished = (r, v) => {
    if (r.timedOut) return `${v.kind}: ${ran} didn't finish within ${limit} seconds, so the install script stopped it. Set METASTACK_PROOF_TIMEOUT to more seconds if the guardrail needs longer.`;
    if (r.error) return `${v.kind}: couldn't run ${ran}: ${r.error.message}`;
    if (r.signal) return `the run for ${v.file} was interrupted (${r.signal}); the planted file was removed.`;
    return null;
  };
  const lastLines = (/** @type {string} */ output) => output.split("\n").slice(-30).map((l) => `      ${l}`).join("\n");
  for (const s of SIGNALS) process.on(s, onSignal);
  try {
    for (const v of violations) {
      if (stopping.signal) break;
      const { r, scriptRan, output } = await plantAndRun(v);
      if (stopping.signal) break;
      const stopped = unfinished(r, v);
      if (stopped) {
        unjudged++;
        problems.push(stopped);
        break;
      }
      const shown = lastLines(output);
      // An install Proof's refusal names the made-up package it was asked for, not the planted file.
      const fresh = install && guardrail.fixtures?.[v.kind] === FRESH;
      const named = install ? (fresh ? FRESH : null) : v.file;
      if (scriptRan) {
        problems.push(`${v.kind}: ${ran} ran the install script of ${SCRIPTED} with ${v.file} planted, so the guardrail doesn't block ${v.kind}.`);
        continue;
      }
      if (r.status === 0 && (!install || fresh)) {
        problems.push(`${v.kind}: ${ran} let it through: it exited 0 with ${v.file} planted, so the guardrail doesn't block ${v.kind}.`);
        continue;
      }
      // A check run from a subfolder prints the path from there (`lib/planted-color.ts` for `src/lib/…`): the
      // file's own name, which starts with "planted" and is new, is enough to tell it was the one refused.
      if (named && !output.includes(named) && !output.includes(path.posix.basename(named))) {
        unjudged++;
        problems.push(`${v.kind}: the output of ${ran} doesn't name ${named}. It printed:\n${shown}`);
      } else if (!output.includes(v.fix)) {
        unjudged++;
        problems.push(`${v.kind}: the output of ${ran} doesn't contain the fix ${JSON.stringify(v.fix)}. Take the fix's words from what it printed:\n${shown}`);
      } else recorded.push({ ...v, exitCode: /** @type {number} */ (r.status), output: keptOutput(output, named ?? SCRIPTED, v.fix) });
    }
    // A hook that refuses every commit refuses every plant too, with the right words if an earlier step
    // printed them before a later one crashed. Only a commit that must go through tells broken from strict.
    if (command === null && problems.length === 0 && !stopping.signal) {
      const v = { kind: PASS_KIND, file: PASS_FILE, planted: PASS_TEXT, fix: "" };
      const { r, output, seconds } = await plantAndRun(v);
      const stopped = stopping.signal ? null : unfinished(r, v);
      if (stopped) problems.push(stopped);
      else if (!stopping.signal && r.status !== 0) {
        broken =
          `git commit refused a harmless file, ${PASS_FILE}, holding one plain line, so the hook is broken rather than strict: ` +
          `fix it so a clean commit goes through, then prove it again. It printed:\n${lastLines(output)}`;
      } else if (!stopping.signal) pass = { file: PASS_FILE, seconds };
    }
  } finally {
    for (const s of SIGNALS) process.off(s, onSignal);
    registry?.close();
  }
  if (stopping.signal) {
    throw new Exit(128 + os.constants.signals[stopping.signal], `stopped by ${stopping.signal}: the planted file was removed, and nothing was recorded.`);
  }
  return { problems, recorded, broken, judged: unjudged < problems.length || problems.length === 0, ...(pass ? { pass } : {}) };
}

/** The command a Guardrail runs: a real git commit (null), or the command the Manifest records for it. */
function triggerOf(/** @type {GuardrailDef} */ guardrail, /** @type {Manifest} */ manifest, /** @type {string} */ g) {
  return guardrail.trigger === "commit" ? null : (manifest.commands?.[g] ?? null);
}

/** The files a Proof plants, the harmless commit's included. @param {GuardrailDef} guardrail @param {Plant[]} toPlant */
const plantedFiles = (guardrail, toPlant) => [...toPlant.map((v) => v.file), ...(guardrail.trigger === "commit" ? [PASS_FILE] : [])];

/**
 * Reads the Guardrail Proofs given on stdin: one JSON object, or a list of them proven in order in one
 * call so a bootstrap needn't wait on the agent between Guardrails. Each entry of a list is proven against
 * the Manifest as the one before it left it, and a refused entry doesn't stop the rest.
 * @param {string} repo @param {string} pkg @param {Manifest} manifest @param {string} raw
 */
async function proveFromInput(repo, pkg, manifest, raw) {
  let p;
  try {
    p = JSON.parse(raw);
  } catch (e) {
    throw new Exit(1, `the proof isn't valid JSON: ${/** @type {Error} */ (e).message}\n${notEnforced("This guardrail")}`);
  }
  const shape = `the proof must be one JSON object whose "guardrail" names a guardrail module, or a list of them.\n${notEnforced("This guardrail")}`;
  if (!Array.isArray(p)) {
    if (!isObject(p) || typeof p.guardrail !== "string" || !p.guardrail) throw new Exit(1, shape);
    return proveGuardrail(repo, pkg, manifest, p);
  }
  if (p.length === 0) throw new Exit(1, `the list of proofs is empty; give one proof for each guardrail to prove.`);
  const bad = p.findIndex((x) => !isObject(x) || typeof x.guardrail !== "string" || !x.guardrail);
  if (bad >= 0) throw new Exit(1, `entry ${bad} of the list isn't a proof: ${shape}`);
  const named = p.map((x) => /** @type {string} */ (x.guardrail));
  const twice = [...new Set(named.filter((g, i) => named.indexOf(g) !== i))];
  if (twice.length > 0) {
    throw new Exit(1, `the list names ${twice.join(", ")} more than once; give one proof for each guardrail. Nothing was planted.`);
  }
  const marker = markerOf(repo);
  /** @type {string[]} */
  const refused = [];
  for (const entry of p) {
    const g = /** @type {string} */ (entry.guardrail);
    const name = readGuardrail(pkg, g)?.name ?? g;
    const started = performance.now();
    try {
      await proveGuardrail(repo, pkg, /** @type {Manifest} */ (readManifest(repo)), entry);
    } catch (e) {
      // A plant left behind (its cleanup failed) or a signal ends the whole call: the next entry would plant over it.
      if (!(e instanceof Exit) || e.code !== 1 || fs.existsSync(marker)) throw e;
      console.error(`metastack: ${e.message}`);
      refused.push(name);
    }
    console.log(`${name}: ${(Math.round((performance.now() - started) / 100) / 10).toFixed(1)} seconds.`);
  }
  if (refused.length > 0) {
    throw new Exit(1, `${refused.length} of ${p.length} guardrails ${refused.length === 1 ? "was" : "were"} not proven: ${refused.join(", ")}. Each one's reason is above.`);
  }
  return 0;
}

/**
 * Checks one Guardrail Proof, runs every planted violation through the Guardrail, and records it
 * in the Manifest's proofs, or refuses it and removes any earlier proof for that Guardrail.
 * @param {string} repo @param {string} pkg @param {Manifest} manifest @param {Record<string, unknown> & { guardrail: string }} p
 */
async function proveGuardrail(repo, pkg, manifest, p) {
  const g = p.guardrail;
  const def = readGuardrail(pkg, g);
  const name = def?.name ?? g;
  const proofs = isObject(manifest.proofs) ? manifest.proofs : {};
  const refuse = (/** @type {string[]} */ problems) => {
    if (Object.hasOwn(proofs, g)) {
      delete proofs[g];
      fs.writeFileSync(path.join(repo, MANIFEST), manifestText({ ...manifest, proofs }));
      problems.push(`The earlier proof for ${name} was removed from ${MANIFEST}.`);
    }
    throw new Exit(1, `the proof for ${name} was refused:\n${problems.map((x) => `  - ${x}\n`).join("")}${notEnforced(name)}`);
  };
  if (!manifest.modules.includes(g)) {
    refuse([`"${g}" is not an enabled module; ${MANIFEST} enables ${manifest.modules.join(", ")}.`]);
  }
  if (!def) refuse([`"${g}" is not a guardrail module, so it takes no proof.`]);
  const guardrail = /** @type {GuardrailDef} */ (def);

  /** @type {string[]} */
  const problems = [];
  if (Object.hasOwn(p, "command")) {
    problems.push(`a proof names no command: the install script runs ${guardrail.trigger === "commit" ? "a real git commit" : `the command ${MANIFEST} records for it`}.`);
  }
  if (Object.hasOwn(p, "pass")) problems.push("a proof gives no pass: the install script makes the harmless commit itself and records it.");
  const plan = checkPlan(repo, guardrail, p);
  problems.push(...plan.problems);
  const command = triggerOf(guardrail, manifest, g);
  if (guardrail.trigger !== "commit") {
    const problem = command === null ? null : commandProblem(command);
    if (command === null) problems.push(`${MANIFEST} records no command for ${name}; give it in the answers' commands and run the install script.`);
    else if (problem) problems.push(`the command ${MANIFEST} records for ${name}, ${JSON.stringify(command)}, ${problem}.`);
  } else if (!commitCheck(manifest, g)) problems.push(`${noCheck(g)} Give it in the answers' checks and run the install script.`);
  if (problems.length === 0) problems.push(...cannotPlant(repo, plantedFiles(guardrail, plan.toPlant)));
  if (problems.length > 0) refuse(problems);
  // Not a refusal: it says nothing about the guardrail, so an earlier proof stays.
  const unreached = guardrail.trigger === "commit" ? unwired(repo) : null;
  if (unreached) throw new Exit(1, `${name} can't be proven on this machine: ${unreached} Nothing was planted.`);

  const run = await runPlanted(repo, guardrail, command, plan.toPlant, managersOf(manifest));
  if (run.problems.length > 0 || run.broken) refuse([...run.problems, ...(run.broken ? [run.broken] : [])]);

  /** @type {Proof} */
  const proof = { revision: manifest.revision, violations: run.recorded };
  if (plan.excused.length > 0) proof.unavailable = plan.excused;
  if (plan.baselines.length > 0) proof.baselines = plan.baselines;
  if (run.pass) proof.pass = run.pass;
  fs.writeFileSync(path.join(repo, MANIFEST), manifestText({ ...manifest, proofs: { ...proofs, [g]: proof } }));
  const n = run.recorded.length;
  const passed = run.pass ? ` A harmless commit went through in ${run.pass.seconds.toFixed(1)} seconds.` : "";
  console.log(`${name} is proven: the install script planted ${n} ${n === 1 ? "violation" : "violations"} and ${command ?? "git commit"} refused ${n === 1 ? "it" : "each one"}.${passed} Recorded in ${MANIFEST}.`);
  for (const u of plan.excused) console.log(`${name} does not check ${u.kind}: ${u.reason}.`);
  return 0;
}

/**
 * Runs every recorded Guardrail Proof again and drops each one whose Guardrail no longer blocks
 * what it planted, or whose record fails the checks a fresh Proof gets.
 * @param {string} repo @param {string} pkg @param {Manifest} manifest
 * @returns {Promise<{ lines: string[], failed: boolean }>}
 */
async function replayProofs(repo, pkg, manifest) {
  const proofs = isObject(manifest.proofs) ? { ...manifest.proofs } : {};
  /** @type {string[]} */
  const lines = [];
  let failed = false;
  for (const [g, raw] of Object.entries(proofs)) {
    const guardrail = readGuardrail(pkg, g);
    if (!guardrail) continue;
    const refused = storedProblems(repo, guardrail, manifest, g);
    if (refused.length > 0) {
      delete proofs[g];
      lines.push(`${guardrail.name}: the proof ${MANIFEST} records is refused, so it wasn't replayed: ${refused.join(" ")}`, notEnforced(guardrail.name));
      failed = true;
      continue;
    }
    const proof = /** @type {Proof} */ (raw);
    const { toPlant } = checkPlan(repo, guardrail, proof);
    const blocked = cannotPlant(repo, plantedFiles(guardrail, toPlant));
    if (blocked.length > 0) {
      lines.push(`Couldn't replay the proof for ${guardrail.name}: ${blocked.join(" ")}`);
      failed = true;
      continue;
    }
    const unreached = guardrail.trigger === "commit" ? unwired(repo) : null;
    if (unreached) {
      lines.push(`Couldn't replay the proof for ${guardrail.name}: ${unreached} The recorded proof is kept.`);
      failed = true;
      continue;
    }
    const run = await runPlanted(repo, guardrail, triggerOf(guardrail, manifest, g), toPlant, managersOf(manifest));
    if (run.problems.length > 0 && !run.broken && !run.judged) {
      // The check failed without judging any plant, as on a machine whose default runtime can't build the
      // repository: that says nothing about the guardrail, so the recorded Proof stays.
      lines.push(`Couldn't replay the proof for ${guardrail.name}: its check failed before it judged the planted file, so the recorded proof is kept. Fix what stops the check here and replay it with --proof.`, ...run.problems);
      failed = true;
    } else if (run.problems.length > 0 || run.broken) {
      delete proofs[g];
      lines.push(...run.problems.map((x) => `${guardrail.name} no longer blocks ${x}`), ...(run.broken ? [`${guardrail.name}: ${run.broken}`] : []), notEnforced(guardrail.name));
      failed = true;
    } else {
      // The record stays as it was: what a tool prints carries times and dates, and a replay that rewrote it
      // would leave the Manifest changed after every run. A Proof recorded before the harmless commit
      // existed gains that record here, once.
      proofs[g] = { ...proof, revision: manifest.revision, ...(run.pass && !proof.pass ? { pass: run.pass } : {}) };
      lines.push(`${guardrail.name} still blocks every planted violation${run.pass ? `, and a harmless commit went through in ${run.pass.seconds.toFixed(1)} seconds` : ""}.`);
    }
  }
  fs.writeFileSync(path.join(repo, MANIFEST), manifestText({ ...manifest, proofs }));
  return { lines, failed };
}

/** Whether a repository file, read only inside the repository, holds the given text; with key, inside that top-level key of the JSON file. */
function fileHolds(/** @type {string} */ repo, /** @type {string} */ rel, /** @type {string} */ text, /** @type {string | undefined} */ key) {
  try {
    assertInside(repo, rel);
    const body = fs.readFileSync(path.join(repo, rel), "utf8");
    return (key === undefined ? body : JSON.stringify(JSON.parse(body)[key] ?? null)).includes(text);
  } catch {
    return false;
  }
}

/**
 * Why the GitHub workflows don't show every action pinned to a full commit, or null when they do.
 * A local action (./) is the repository's own code: it needs no pin, but the actions it uses are read too.
 * Without a YAML parser it reads only the block form `uses: <ref>`, and any other line with a uses key fails closed.
 * @param {string} repo
 */
function unpinnedActions(repo) {
  const workflows = path.join(repo, ".github", "workflows");
  const ymls = (/** @type {string} */ dir, /** @type {(f: string) => boolean} */ keep) =>
    fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter(keep).sort().map((f) => path.join(dir, f)) : [];
  const files = ymls(workflows, (f) => !f.includes(path.sep) && /\.ya?ml$/.test(f));
  if (files.length === 0) return "the repository has no GitHub workflows";
  const queue = [...files, ...ymls(path.join(repo, ".github", "actions"), (f) => /(^|\/)action\.ya?ml$/.test(f.split(path.sep).join("/")))];
  const seen = new Set();
  const loose = [];
  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.shift());
    if (seen.has(file)) continue;
    seen.add(file);
    const shown = path.relative(repo, file).split(path.sep).join("/");
    fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (/^\s*#/.test(line) || !/["']?\buses\b["']?\s*:/.test(line)) return;
      const ref = line.match(/^\s*(?:-\s+)?uses:\s*(["']?)([^\s"'#]+)\1\s*(?:#.*)?$/)?.[2];
      if (!ref) loose.push(`${shown} line ${i + 1} has a uses Metastack can't read`);
      else if (ref.startsWith("./")) {
        const target = path.resolve(repo, ref);
        const found = [target, path.join(target, "action.yml"), path.join(target, "action.yaml")].find(
          (f) => /\.ya?ml$/.test(f) && f.startsWith(repo + path.sep) && fs.lstatSync(f, { throwIfNoEntry: false })?.isFile(),
        );
        if (found) queue.push(found);
        else loose.push(`${shown} uses ${ref}, which has no action.yml to read`);
      } else if (!/@[0-9a-f]{40}$/.test(ref) && !/^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/.test(ref)) {
        loose.push(`${shown} uses ${ref}, not a full commit`);
      }
    });
  }
  return loose.length > 0 ? loose.join(", ") : null;
}

/**
 * Prints the root map's rule rows for the enabled modules. A Guardrail's rows are printed only while it is
 * proven and, for a commit Guardrail, the Manifest names its check and git here runs the Hook Folder.
 * A cheap check: only a replay shows the Guardrail still refuses.
 */
function printRules(/** @type {string} */ repo, /** @type {string} */ pkg, /** @type {Manifest} */ manifest) {
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const notes = [];
  const proofs = isObject(manifest.proofs) ? manifest.proofs : {};
  const noCheckYet = unchecked(pkg, manifest.modules, manifest.checks);
  for (const module of manifest.modules) {
    if (!isModule(pkg, module)) throw new Exit(1, `${MANIFEST} enables module ${JSON.stringify(module)}, which this Metastack revision doesn't ship.`);
    const def = readGuardrail(pkg, module);
    const proof = def && Object.hasOwn(proofs, module) ? /** @type {Proof} */ (proofs[module]) : null;
    if (def && (!proof || noCheckYet.includes(def.name))) continue;
    const refused = def && proof ? storedProblems(repo, def, manifest, module) : [];
    if (def && refused.length > 0) {
      notes.push(`Not enforced: ${def.name}, because its record in ${MANIFEST} is refused: ${refused.join(" ")} Prove the guardrail again; leave its row out of the table in AGENTS.md and tell the maintainer.`);
      continue;
    }
    const unreached = def?.trigger === "commit" ? unwired(repo) : null;
    if (unreached) {
      notes.push(`Not enforced on this machine: ${def?.name}, because ${unreached} Then run --rules again; until then leave its row out of the table in AGENTS.md and tell the maintainer.`);
      continue;
    }
    const file = path.join(pkg, "modules", module, "rules.md");
    const rows = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()) : [];
    const command = manifest.commands?.[module];
    const excused = new Set((proof?.unavailable ?? []).map((u) => u.kind));
    for (const row of rows) {
      // A row tagged {{kind:<kind>}} is one protection's: left out while the Proof lists that kind as unavailable,
      // and, for an optional kind, unless the Proof planted it.
      const tag = row.match(/^\{\{kind:([a-z0-9-]+)\}\} /);
      if (tag && excused.has(tag[1])) continue;
      if (tag && def?.optionalKinds.includes(tag[1]) && !proof?.violations.some((v) => v.kind === tag[1])) continue;
      const setting = tag ? def?.settings?.[tag[1]] : undefined;
      const evidence = setting?.evidence;
      const missing =
        evidence === "pinned-actions"
          ? unpinnedActions(repo)
          : evidence && !evidence.some((e) => fileHolds(repo, e.file, e.holds, e.key))
            ? (setting?.absent ?? "no file sets it")
            : null;
      if (missing) {
        notes.push(`Not enforced: ${tag?.[1]} of ${def?.name}, because ${missing}. Leave its row out of the table in AGENTS.md, or set it up and run --rules again.`);
        continue;
      }
      const text = tag ? row.slice(tag[0].length) : row;
      lines.push(command ? text.replaceAll("{{command}}", command) : text);
    }
    for (const u of proof?.unavailable ?? []) notes.push(`${def?.name} does not check ${u.kind}: ${u.reason}.`);
  }
  const missing = unproven(pkg, manifest.modules, proofs).filter((name) => !noCheckYet.includes(name));
  if (missing.length > 0) {
    notes.unshift(`Not enforced, no proof recorded: ${missing.join(", ")}. Leave its row out of the table in AGENTS.md and tell the maintainer.`);
  }
  if (noCheckYet.length > 0) {
    notes.unshift(`Not enforced, no commit check recorded: ${noCheckYet.join(", ")}. Leave its row out of the table in AGENTS.md and tell the maintainer.`);
  }
  if (fs.existsSync(markerOf(repo))) {
    notes.push(`A proof was interrupted and isn't cleaned up yet. Run metastack repo --proof, which finishes the cleanup, before trusting these rows.`);
  }
  if (notes.length > 0) lines.push("", ...notes);
  console.log(lines.join("\n"));
  return 0;
}

// Moving a repository off the layout of 0.1.0. That revision kept everything in the repository: the
// workflow guide and the commit hook as files it managed, the skills it installed under .agents/skills,
// and its own copy beside them. ADR 0016 says why that failed. A Manifest of schema 1 marks such a
// repository. The move deletes what Metastack put there and is still as Metastack left it, keeps and
// names whatever a person changed, and turns each script the old hook ran into a check the Manifest names.

const OLD_HOOKS = ".githooks";
const OLD_HOOK = `${OLD_HOOKS}/${COMMIT_HOOK}`;
const OLD_CHECKS = `${OLD_HOOK}.d`;
const OLD_SKILLS = ".agents/skills";
const OLD_LOCK = "skills-lock.json";
const IGNORE = ".gitignore";
/** The line 0.1.0 wrote above the skill folders it added to .gitignore. */
const OLD_IGNORE_NOTE = "# Skill folders Metastack installs; skills-lock.json records them";
/** A skill's name as a folder name: one path segment, so a recorded name can't reach outside its skills folder. */
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * @typedef {{ manifest: Manifest, files: string[], entries: string[], lock: string | null | undefined, ignore: string | null | undefined, done: string[], left: string[], handOver: boolean }} Move
 *   manifest: the schema 1 Manifest in the shape of schema 2. files: the files Metastack managed, to delete. entries: skill folders
 *   and links, to delete. lock and ignore: the new text of skills-lock.json and .gitignore, null to delete the file, undefined to
 *   leave it. done and left: lines for the output, what the move does and what stays for a person to clear.
 */

/** Whether a path the repository names stays inside it once resolved. @param {string} repo @param {string} rel */
function staysInside(repo, rel) {
  try {
    assertInside(repo, rel);
    return true;
  } catch {
    return false;
  }
}

/** The real path of a file or folder, or null when it, or what it links to, isn't there. @param {string} p */
function realOf(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** Whether two folders hold the same files with the same bytes. @param {string} a @param {string} b */
function sameFolder(a, b) {
  const list = (/** @type {string} */ dir) => fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => !fs.lstatSync(path.join(dir, f)).isDirectory()).sort();
  const [left, right] = [list(a), list(b)];
  const bytes = (/** @type {string} */ f) => {
    const st = fs.lstatSync(f);
    return st.isSymbolicLink() ? Buffer.from(fs.readlinkSync(f)) : fs.readFileSync(f);
  };
  return left.length === right.length && left.every((f, i) => f === right[i] && bytes(path.join(a, f)).equals(bytes(path.join(b, f))));
}

/** The sources this copy's Catalog installs skills from, in lowercase. @param {string} pkg @returns {Set<string>} */
function catalogSources(pkg) {
  try {
    const catalog = JSON.parse(fs.readFileSync(path.join(pkg, "catalog.json"), "utf8"));
    return new Set(catalog.sources.map((/** @type {{ source: string }} */ s) => s.source.toLowerCase()));
  } catch {
    return new Set();
  }
}

/**
 * Works out the move and changes nothing, so a run that stops on uncommitted work or bad answers leaves the repository as it was.
 * @param {string} repo @param {string} pkg @param {Record<string, any>} old the schema 1 Manifest
 * @returns {Move}
 */
function planMove(repo, pkg, old) {
  /** @type {string[]} */
  const done = [];
  /** @type {string[]} */
  const left = [];

  // The files 0.1.0 managed: one that still has the bytes Metastack wrote goes, an edited one is a person's now.
  /** @type {Record<string, string>} */
  const owned = {};
  /** @type {string[]} */
  const files = [];
  let handOver = false;
  for (const p of Object.keys(old.files).sort()) {
    const e = old.files[p];
    const rel = path.posix.normalize(p);
    if (!isObject(e) || typeof e.module !== "string" || path.posix.isAbsolute(p) || rel.split("/").includes("..") || rel === MANIFEST) {
      throw new Exit(1, `${MANIFEST} records the file ${JSON.stringify(p)} in a way this copy of Metastack can't read.`);
    }
    assertInside(repo, rel);
    if (e.kind !== "managed") {
      // A file that is gone, or that 0.1.0 recorded and never wrote, is no longer anyone's.
      if (fs.lstatSync(path.join(repo, rel), { throwIfNoEntry: false })) owned[rel] = e.module;
      continue;
    }
    const disk = path.join(repo, rel);
    const st = fs.lstatSync(disk, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isFile() && fingerprint(fs.readFileSync(disk)) === e.fingerprint && rel === OLD_HOOK) {
      // Not removed: a checkout whose git settings still name this folder would then commit with no checks, and say nothing.
      handOver = true;
      done.push(`  ${rel}: now hands a commit to Metastack on this machine, for a checkout whose git settings still point at ${OLD_HOOKS}`);
    } else if (st.isFile() && fingerprint(fs.readFileSync(disk)) === e.fingerprint) {
      files.push(rel);
      done.push(`  ${rel}: removed`);
    } else {
      const twice = rel === OLD_HOOK ? ` Git runs it only in a checkout whose git settings still point at ${OLD_HOOKS}, and there it runs in place of Metastack's checks.` : "";
      left.push(`  ${rel}: changed since Metastack wrote it, so it stays, as a file that is yours.${twice} Delete it once nothing needs it.`);
    }
  }

  // The old hook ran every executable in its folder. Each one becomes a check the Manifest names, and the script stays.
  /** @type {Check[]} */
  const converted = [];
  if (Object.hasOwn(old.files, OLD_HOOK) && staysInside(repo, OLD_CHECKS)) {
    const dir = path.join(repo, OLD_CHECKS);
    for (const f of fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(dir).sort() : []) {
      const rel = `${OLD_CHECKS}/${f}`;
      const st = fs.statSync(path.join(dir, f), { throwIfNoEntry: false });
      if (!st?.isFile()) continue;
      if (!(st.mode & 0o111)) {
        left.push(`  ${rel}: not executable, so the old hook never ran it. Add it to checks in ${MANIFEST}, or delete it.`);
        continue;
      }
      let name = f.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "") || "check";
      while (converted.some((c) => c.name === name)) name += "-2";
      converted.push({ name, run: /^[\w./-]+$/.test(rel) ? rel : `'${rel.replaceAll("'", `'\\''`)}'` });
      done.push(`  ${rel}: now the commit check "${name}" in ${MANIFEST}; the script stays`);
    }
  }

  // The skills 0.1.0 installed. One is still Metastack's only while skills-lock.json shows the source and commit
  // Metastack recorded for it. A Manifest from before that record existed names no source: there, the source
  // has to be one this copy's Catalog installs from. Anything else may be a person's, and stays.
  const skills = isObject(old.skills) ? old.skills : {};
  const marked = (Array.isArray(skills.installed) ? skills.installed : []).filter((n) => typeof n === "string" && SKILL_NAME.test(n) && n !== SELF);
  assertInside(repo, OLD_LOCK);
  assertInside(repo, IGNORE);
  /** @type {any} */
  let lock = null;
  try {
    lock = JSON.parse(fs.readFileSync(path.join(repo, OLD_LOCK), "utf8"));
  } catch {} // no lock, or one nobody can read: then no skill is shown to be Metastack's
  const locked = isObject(lock) && isObject(lock.skills) ? lock.skills : {};
  const known = catalogSources(pkg);
  const lower = (/** @type {unknown} */ s) => (typeof s === "string" ? s.toLowerCase() : "");
  const ours = (/** @type {string} */ name) => {
    const have = locked[name];
    if (!isObject(have)) return false;
    if (!isObject(skills.sources)) return known.has(lower(have.source));
    const rec = skills.sources[name];
    return isObject(rec) && lower(rec.source) === lower(have.source) && rec.commit === (have.commit ?? have.ref);
  };
  const reachable = staysInside(repo, OLD_SKILLS);
  const at = (/** @type {string} */ name) => path.join(repo, OLD_SKILLS, name);
  const going = reachable ? [SELF, ...marked.filter(ours)] : [];
  const staying = marked.filter((n) => !going.includes(n) && (fs.existsSync(at(n)) || isObject(locked[n])));
  // Every other agent's skills folder at the root, such as .claude/skills, may hold a link to, or a copy of, each skill.
  const others = fs
    .readdirSync(repo, { withFileTypes: true })
    .filter((d) => d.name.startsWith(".") && ![".git", ".agents", path.dirname(MANIFEST)].includes(d.name))
    .map((d) => `${d.name}/skills`)
    .filter((rel) => fs.statSync(path.join(repo, rel), { throwIfNoEntry: false })?.isDirectory() && staysInside(repo, rel));
  /** @type {string[]} */
  const entries = [];
  const ignored = new Set();
  let removedSkills = 0;
  let removedSelf = false;
  for (const name of going) {
    const canon = at(name);
    const has = fs.lstatSync(canon, { throwIfNoEntry: false });
    for (const folder of others) {
      const rel = `${folder}/${name}`;
      const link = path.join(repo, rel);
      const st = fs.lstatSync(link, { throwIfNoEntry: false });
      ignored.add(`/${rel}`);
      if (!st) continue;
      const same = st.isSymbolicLink() ? path.resolve(path.dirname(link), fs.readlinkSync(link)) === canon || (has && realOf(link) === realOf(canon)) : has && realOf(link) === realOf(canon);
      // The same folder reached through a linked skills folder goes with the folder itself.
      if (same && !st.isSymbolicLink()) continue;
      if (same || (has && st.isDirectory() && sameFolder(link, canon))) entries.push(rel);
      else left.push(`  ${rel}: not the copy of ${OLD_SKILLS}/${name} Metastack made, so it stays, yours. Delete it if you don't want it.`);
    }
    ignored.add(`/${OLD_SKILLS}/${name}`).add(`/.claude/skills/${name}`);
    if (has) entries.push(`${OLD_SKILLS}/${name}`);
    if (name === SELF) removedSelf = Boolean(has) || isObject(locked[SELF]);
    else removedSkills += 1;
  }
  if (!reachable) left.push(`  ${OLD_SKILLS}: leads outside the repository, so Metastack left it alone. Remove it yourself if Metastack put it there.`);
  if (removedSkills > 0) {
    done.push(`  ${removedSkills} ${removedSkills === 1 ? "skill" : "skills"} Metastack installed: removed from ${OLD_SKILLS}, with ${removedSkills === 1 ? "its" : "their"} links and ${removedSkills === 1 ? "its line" : "their lines"} in ${OLD_LOCK} and ${IGNORE}`);
  }
  if (removedSelf) done.push(`  ${OLD_SKILLS}/${SELF}: removed; Metastack runs from the machine's one copy`);
  if (staying.length > 0) {
    const one = staying.length === 1;
    left.push(`  ${OLD_SKILLS}: ${staying.join(", ")}: ${OLD_LOCK} no longer shows ${one ? "it" : "them"} as Metastack installed ${one ? "it" : "them"}, so ${one ? "it stays" : "they stay"}, yours. Delete each one you don't want.`);
  }

  const remaining = Object.fromEntries(Object.entries(locked).filter(([name]) => !going.includes(name)));
  const lockChanged = Object.keys(remaining).length < Object.keys(locked).length;
  const lockText = !lockChanged ? undefined : Object.keys(remaining).length === 0 ? null : JSON.stringify({ ...lock, skills: remaining }, null, 2) + "\n";
  if (lockText === null) done.push(`  ${OLD_LOCK}: removed, since it lists no skill now`);

  /** @type {string | null | undefined} */
  let ignoreText;
  const ignoreFile = path.join(repo, IGNORE);
  if (ignored.size > 0 && fs.lstatSync(ignoreFile, { throwIfNoEntry: false })?.isFile()) {
    const had = fs.readFileSync(ignoreFile, "utf8");
    const lines = had.split("\n").filter((l) => !ignored.has(l.trimEnd()));
    const headsSome = lines.some((l) => /^\/\.[^/]+\/skills\/[^/]+$/.test(l.trimEnd()));
    const text = (headsSome ? lines : lines.filter((l) => l.trimEnd() !== OLD_IGNORE_NOTE)).join("\n");
    if (text !== had) ignoreText = text.trim() === "" ? null : text;
  }

  // This run would delete the program running it. The machine's copy is the one to run.
  const inTheWay = entries.find((rel) => !fs.lstatSync(path.join(repo, rel)).isSymbolicLink() && isUnder(pkg, fs.realpathSync(path.join(repo, rel))));
  if (inTheWay) {
    throw new Exit(
      1,
      `this copy of Metastack is in ${inTheWay}, where Metastack 0.1.0 kept it, and this run removes that folder.\n` +
        "Install Metastack on this machine first, then run its install script from this repository:\n" +
        "  npx skills add NathanAB/metastack -g\n" +
        `  node ~/.agents/skills/${SELF}/scripts/metastack.mjs setup`,
    );
  }

  const { schema: _schema, skills: _skills, files: _files, choices, checks: _checks, ...rest } = old;
  const kept = Object.fromEntries(Object.entries(isObject(choices) ? choices : {}).filter(([name]) => !MACHINE_CHOICES.includes(name)));
  const manifest = /** @type {Manifest} */ ({ ...rest, schema: SCHEMA, choices: kept, files: owned, ...(converted.length > 0 ? { checks: { [COMMIT_HOOK]: converted } } : {}) });
  return { manifest, files, entries, lock: lockText, ignore: ignoreText, done, left, handOver };
}

/** The schema a Manifest's text records, or null when it can't be read. @param {string} text */
function schemaOf(text) {
  try {
    return JSON.parse(text)?.schema ?? null;
  } catch {
    return null;
  }
}

/**
 * Keeps .worktrees/ out of git once the file that did so is gone, with a line in the shared git folder's own
 * exclude list: worktrees made by 0.1.0 still live there, and would show up as untracked files.
 * @param {string} repo
 */
function keepWorktreesOutOfGit(repo) {
  if (!fs.existsSync(path.join(repo, ".worktrees")) || git(["check-ignore", "-q", "--", ".worktrees/probe"], repo).status === 0) return;
  const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], repo);
  if (common.status !== 0) return;
  const file = path.join(common.stdout.trim(), "info", "exclude");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}.worktrees/\n`);
}

/** Deletes what planMove found to delete. @param {string} repo @param {Move} move */
function applyMove(repo, move) {
  for (const rel of move.files) fs.rmSync(path.join(repo, rel));
  // rm never follows a link, so a link out of the repository loses only the link.
  for (const rel of move.entries) fs.rmSync(path.join(repo, rel), { recursive: true, force: true });
  for (const rel of [...move.files, ...move.entries]) removeEmptyParents(repo, rel);
  for (const [rel, text] of /** @type {const} */ ([[OLD_LOCK, move.lock], [IGNORE, move.ignore]])) {
    if (text === null) fs.rmSync(path.join(repo, rel));
    else if (text !== undefined) fs.writeFileSync(path.join(repo, rel), text);
  }
  if (move.handOver) fs.writeFileSync(path.join(repo, OLD_HOOK), HAND_OVER, { mode: 0o755 });
  keepWorktreesOutOfGit(repo);
}

/** How many lines naming one thing the output lists before it gives the command that finds the rest. */
const SHOWN = 10;

/**
 * What still points at something the move took away, found by looking at the repository as the move left it:
 * a hook runner's line that runs the old hook, a setup step or setting that points git at its folder,
 * a line that sends a reader to a removed file, and a tool's ignore entry for a folder that is gone.
 * @param {string} repo @param {Move} move
 * @returns {string[]}
 */
function stillPointing(repo, move) {
  /** @type {string[]} */
  const out = [];
  const gone = (/** @type {string} */ rel) => !fs.lstatSync(path.join(repo, rel), { throwIfNoEntry: false });
  const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  /**
   * The lines of the repository's files that hold the text, tracked or not, the Manifest's folder left out.
   * @param {string} text @param {(line: string) => boolean} holds @param {string} says @param {string[]} [only] pathspecs
   */
  const look = (text, holds, says, only = ["."]) => {
    const r = git(["grep", "--untracked", "-z", "-n", "-I", "-F", "-e", text, "--", ...only, `:(exclude)${path.dirname(MANIFEST)}`], repo);
    const hits = r.stdout.split("\n").filter(Boolean).map((l) => l.split("\0")).filter(([, , line]) => holds(line ?? ""));
    for (const [file, n] of hits.slice(0, SHOWN)) out.push(`  ${file}:${n}: ${says}`);
    if (hits.length > SHOWN) out.push(`  and ${hits.length - SHOWN} more: git grep -n -F -e '${text}'`);
  };
  // A file is named when nothing that could be part of a longer path touches it: ".githooks/pre-commit.d/x" doesn't
  // name the hook. A folder is named by anything under it too.
  const names = (/** @type {string} */ p, folder = false) => {
    const re = new RegExp(`(?<![\\w/-])(?:\\./)?${escaped(p)}(?!${folder ? "" : "\\.?"}[\\w${folder ? "" : "/"}-])`);
    return (/** @type {string} */ line) => re.test(line);
  };
  for (const rel of move.files) {
    if (gone(rel)) look(rel, names(rel), `names ${rel}, which Metastack removed`);
  }
  // A setting that points git at the old folder keeps git off Metastack's hooks: commits there still get their
  // checks through the file that hands over, but no new worktree is set up. Without that file nothing runs at all.
  const hookLeft = HOOKS.some((h) => !gone(`${OLD_HOOKS}/${h}`));
  if (!hookLeft || move.handOver) {
    const why = move.handOver ? "so git doesn't run Metastack's hooks there and new worktrees aren't set up" : "which holds no hook now";
    look("core.hooksPath", (line) => line.includes(OLD_HOOKS), `points git at ${OLD_HOOKS}, ${why}`);
    const here = checkout(repo);
    const own = here ? ownHooks(here) : null;
    if (own?.configured && samePath(own.dir, path.join(repo, OLD_HOOKS))) {
      out.push(`  git config: this clone's own core.hooksPath is ${own.configured}, ${why}. Run: metastack doctor --fix`);
    }
  }
  // A tool's ignore list, not prose: a document may go on naming a folder that is gone.
  const settings = [".", ":(exclude,glob)**/*.md", ":(exclude,glob)**/*.mdx"];
  if (move.entries.length > 0 && gone(".agents")) look(".agents", names(".agents", true), "names .agents, which is gone", settings);
  if (move.lock === null) look(OLD_LOCK, names(OLD_LOCK), `names ${OLD_LOCK}, which is gone`, settings);
  return out;
}

/**
 * The Manifest of the current schema, or null before the first run.
 * @param {string} repo @returns {Manifest | null}
 */
function readManifest(repo) {
  const m = readTreeManifest(repo);
  if (m !== null && m?.schema !== SCHEMA) throw new Exit(1, `${MANIFEST} has schema ${JSON.stringify(m?.schema)}, and this run needs schema ${SCHEMA}. Run the install script with no arguments first.`);
  return m;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  const top = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (top.status !== 0) throw new Exit(1, "run the install script from inside a git repository.");
  const repo = fs.realpathSync(top.stdout.trim());
  if (opts.answersFile !== null) opts.answers = takeAnswersFile(repo, opts.answersFile, (m) => new Exit(1, m));

  const pkg = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const changelog = readChangelog(pkg);
  const revision = changelog[0].revision;
  assertInside(repo, MANIFEST);
  const found = readTreeManifest(repo);
  if (found !== null && ![1, SCHEMA].includes(found?.schema)) {
    throw new Exit(1, `${MANIFEST} has schema ${JSON.stringify(found?.schema)}, and this copy of Metastack reads schema 1 and ${SCHEMA}. Update Metastack on this machine, then run again.`);
  }
  if (found !== null && (typeof found.revision !== "string" || !Array.isArray(found.modules) || found.modules.some((/** @type {unknown} */ m) => typeof m !== "string") || !isObject(found.files))) {
    throw new Exit(1, `${MANIFEST} doesn't hold a revision, a list of modules and a list of files, so this copy of Metastack can't read it.`);
  }
  const old = found?.schema === 1;
  if (old && (opts.rules || opts.proof !== null || opts.proofFile !== null)) {
    throw new Exit(1, `${MANIFEST} is from Metastack 0.1.0, which kept its own files in the repository. Run the install script with no arguments first: it moves this repository to the machine's setup.`);
  }
  const applied = found?.revision;
  const appliedAt = changelog.findIndex((s) => s.revision === applied);
  if (found && appliedAt === -1) {
    throw new Exit(1, `this copy of Metastack doesn't know revision ${applied}, which ${MANIFEST} records. Update Metastack on this machine, then run again.`);
  }
  const move = old ? planMove(repo, pkg, found) : null;
  /** @type {Manifest | null} */
  const manifest = move ? move.manifest : found;
  if (opts.rules) {
    if (!manifest) throw new Exit(1, `${MANIFEST} doesn't exist yet; run the install script with --answers first.`);
    return printRules(repo, pkg, manifest);
  }
  recoverInterruptedProof(repo);
  if (opts.proofFile) opts.proof = takeProofFile(repo, opts.proofFile);
  if (opts.proof !== null) {
    if (!manifest) throw new Exit(1, `${MANIFEST} doesn't exist yet; run the install script with --answers first.`);
    if (opts.proof) return proveFromInput(repo, pkg, manifest, opts.proof);
    const replay = await replayProofs(repo, pkg, manifest);
    for (const line of replay.lines) console.log(line);
    if (replay.lines.length === 0) console.log("No proof is recorded, so there is nothing to replay.");
    return replay.failed ? 1 : 0;
  }

  const answers = opts.answers === null ? null : parseAnswers(opts.answers);
  if (!answers && !manifest?.traits) {
    throw new Exit(
      1,
      `${manifest ? `${MANIFEST} records no traits` : "this is a first run"}, so the install script needs the interview's answers: ` +
        "write them to .metastack/answers.json and pass --answers .metastack/answers.json, or pass them on stdin with --answers -.",
    );
  }
  const traits = answers?.traits ?? validateTraits(manifest?.traits);
  const environment = environmentOf(traits);
  const modules = resolveModules(pkg, manifest, answers);
  checkRequires(pkg, modules, traits);
  const commands = resolveCommands(pkg, modules, manifest?.commands, answers?.commands);
  const { checks, dropped } = resolveChecks(pkg, modules, manifest?.checks, answers?.checks);
  const machineWide = Object.keys(answers?.choices ?? {}).filter((name) => MACHINE_CHOICES.includes(name));
  const given = Object.fromEntries(Object.entries(answers?.choices ?? {}).filter(([name]) => !machineWide.includes(name)));
  const { choices, notes } = resolveChoices(readChoiceDefs(pkg, modules), manifest?.choices ?? {}, given);
  if (machineWide.length > 0) {
    notes.unshift(`Left out ${machineWide.join(" and ")} from the answers: who approves a commit and a merge is set once for the machine now, with \`metastack setup\`.`);
  }
  /** @type {Record<string, string>} */
  const files = {};
  for (const [p, module] of Object.entries(manifest?.files ?? {})) {
    if (typeof module !== "string") throw new Exit(1, `${MANIFEST} records the file ${JSON.stringify(p)} in a way this copy of Metastack can't read.`);
    files[p] = module;
  }
  recordRepoOwned(repo, pkg, modules, answers?.repoOwned ?? [], files);

  // A bootstrap whose Manifest no commit holds yet is still under way: its own uncommitted files are the
  // work in progress, and a run with corrected answers has to be able to follow the first.
  // So is a move off the 0.1.0 layout that no commit holds yet: answers given after it have to be able to follow it.
  const committed = git(["show", `HEAD:${MANIFEST}`], repo);
  const underWay = manifest !== null && (committed.status !== 0 || (!move && schemaOf(committed.stdout) === 1));
  const dirty = underWay ? [] : dirtyPaths(repo);
  if (dirty.length > 0) {
    throw new Exit(
      2,
      "the repository has uncommitted changes:\n" +
        dirty.map((p) => `  ${p}\n`).join("") +
        "Commit or stash them first, so the Metastack change lands as one commit you can review and revert.",
    );
  }

  const changes = manifest && applied !== revision ? changelog.slice(0, appliedAt).map((s) => splitSuggestions(s.text)) : [];
  if (changes.length > 0) {
    console.log(`What changed since ${applied}:\n`);
    console.log(changes.map((s) => s.text).join("\n\n") + "\n");
  }

  if (move) applyMove(repo, move);
  const turnedOff = (manifest?.modules ?? []).filter((m) => !modules.includes(m));
  const leftovers = leftoversOf(repo, pkg, turnedOff, forgetFilesOf(repo, files, modules), modules);

  const manifestPath = path.join(repo, MANIFEST);
  const text = serializeManifest(pkg, manifest, { revision, modules, environment, traits, choices, commands, checks, files });
  if (!fs.existsSync(manifestPath) || fs.readFileSync(manifestPath, "utf8") !== text) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, text);
  }

  console.log(`Metastack ${revision} applied.`);
  console.log(`Setup: ${environment === "Tested Environment" ? "the stack Metastack is tested on" : "fitted to this repository's stack"}`);
  const turnedOn = modules.filter((m) => m !== "core" && !(manifest?.modules ?? []).includes(m));
  if (turnedOn.length > 0) {
    console.log(`Modules turned on: ${turnedOn.join(", ")}. Set each one up with its guide.md, then rebuild the table in AGENTS.md from --rules.`);
  }
  for (const note of notes) console.log(note);
  if (move) {
    console.log("Moved this repository off the layout of Metastack 0.1.0. Its skills, workflow guide and git hooks come from the machine's setup now:");
    for (const line of move.done) console.log(line);
  }
  if (dropped.length > 0) {
    console.log(`Commit checks taken out of ${MANIFEST}, since their guardrail is turned off: ${dropped.join(", ")}`);
  }
  const noCheckYet = unchecked(pkg, modules, checks);
  if (noCheckYet.length > 0) console.log(`Guardrails with no commit check yet: ${noCheckYet.join(", ")}`);
  const written = readManifest(repo);
  const missing = unproven(pkg, modules, written?.proofs).filter((name) => !noCheckYet.includes(name));
  if (missing.length > 0) console.log(`Guardrails with no proof yet: ${missing.join(", ")}`);
  const suggestions = changes.flatMap((s) => s.suggestions);
  if (leftovers.length > 0) {
    console.log(`\nLeftovers of modules turned off. Remove each one the module added, then commit; ${MANIFEST} no longer lists them:`);
    for (const line of leftovers) console.log(line);
  }
  if (suggestions.length > 0) {
    console.log("\nSuggestions for your own files (Metastack left these files as they are; apply any you want):");
    for (const line of suggestions) console.log(line);
  }
  const toClear = move ? [...move.left, ...stillPointing(repo, move)] : [];
  if (toClear.length > 0) {
    console.log("\nLeft to clear in this repository. Each of these goes with the layout of Metastack 0.1.0; clear it, then commit:");
    for (const line of toClear) console.log(line);
  }
  if (written && isObject(written.proofs) && Object.keys(written.proofs).length > 0) {
    const count = Object.keys(written.proofs).length;
    if (move) {
      // The move changed how every check is reached, so each recorded proof is run again here.
      console.log("\nReplaying the recorded proofs:");
      for (const line of (await replayProofs(repo, pkg, written)).lines) console.log(`  ${line}`);
    } else {
      // A replay runs each guardrail once per planted violation: a quarter of an hour in a large repository.
      console.log(`\n${count} recorded proof${count === 1 ? " was" : "s were"} kept and not run again. To run ${count === 1 ? "it" : "them"} again: metastack repo --proof`);
    }
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`metastack: ${e.message}`);
  process.exitCode = e.code;
}
