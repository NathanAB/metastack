#!/usr/bin/env node
// The metastack Installer: writes the metastack Managed Files into this
// repository, records them in the Manifest, and on an Update replaces them,
// but never overwrites a file someone edited. It holds no judgment: the same
// inputs always produce the same files. It never commits or stages, and never
// touches a path outside the repository.
//
//   node <skill folder>/scripts/install.mjs [--answers - | --answers <file>] [--take <path>]... [--keep <path>]...
//   node <skill folder>/scripts/install.mjs --proof [-]
//   node <skill folder>/scripts/install.mjs --rules
//
// --answers - reads the Bootstrap Skill's interview answers as one JSON object
// on stdin; --answers <file> reads them from a file inside the repository and
// deletes it, so it never counts as uncommitted work or lands in the commit: { traits: { repository, packages }, choices?, repoOwned?, modules?, commands? }.
// commands gives the command of each enabled Guardrail that runs a command, such as the quality gate.
// modules names the metastack Modules to enable besides core; a module the
// Manifest records and the answers leave out is turned off.
//
// --proof - reads one Guardrail Proof as JSON on stdin: what to plant for each kind.
// The Installer plants each violation, runs the Guardrail (a real git commit, or its
// recorded command), requires it to fail naming the file and the fix, removes the
// plant, and records the result in the Manifest's proofs. A refused proof removes any
// earlier one for that Guardrail. --proof with no stdin replays every recorded Proof
// and drops each one that no longer blocks; an Update does the same at its end.
//
// --rules prints the root map's "Rules and what enforces them" rows for the
// enabled modules, leaving out each Guardrail with no Guardrail Proof. It writes nothing.
//
// Exit codes: 0 done, 1 error, 2 uncommitted changes, 3 edited files need a choice.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST = ".metastack/manifest.json";
const DEFAULT_MODULES = ["core"];
// The core guide's marker for the enabled modules' sections, each from modules/<m>/workflow.md.
const SECTIONS = "sections";
const USAGE = "usage: install.mjs [--answers - | --answers <file>] [--take <path>]... [--keep <path>]...  |  --proof [-]  |  --rules";

/**
 * @typedef {{ kind: "managed", module: string, fingerprint: string } | { kind: "repo-owned", module: string }} Entry
 * @typedef {{ language: string, runtime: string | null, ui: null | { bundler?: string, components?: string, [key: string]: unknown }, [key: string]: unknown }} Package
 * @typedef {{ repository: { remote: string | null, [key: string]: unknown }, packages: Record<string, Package> }} Traits
 * @typedef {{ kind: string, file: string, planted: string, fix: string, exitCode: number, output: string }} Violation
 * @typedef {{ revision: string, violations: Violation[], unavailable?: { kind: string, reason: string }[], baselines?: { file: string, count: number, note?: string }[] }} Proof
 * @typedef {{ name: string, question: string, default: string, requires?: string[], leftover?: string, guardrail?: { trigger: "commit" | "command", kinds: string[], optionalKinds: string[] } }} ModuleDef
 * @typedef {{ name: string, trigger: "commit" | "command", kinds: string[], optionalKinds: string[] }} GuardrailDef
 * @typedef {{ schema: 1, revision: string, modules: string[], environment?: string, traits?: Traits, choices?: Record<string, string>, commands?: Record<string, string>, files: Record<string, Entry>, proofs?: Record<string, Proof>, [key: string]: unknown }} Manifest
 * @typedef {{ traits: Traits, choices: Record<string, string>, repoOwned: string[], modules: string[] | null, commands: Record<string, string> | null }} Answers
 * @typedef {Map<string, { module: string, default: string, values: Record<string, string> }>} ChoiceDefs
 * @typedef {{ path: string, module: string, source: string }} Source   one file a module ships
 * @typedef {Source & { bytes: Buffer }} Desired   that file rendered from the recorded choices
 * @typedef {"write" | "replace" | "unchanged" | "keep" | "left-alone" | "conflict"} Action
 * @typedef {Desired & { action: Action }} Step
 * @typedef {{ path: string, module: string, action: "remove" | "gone" | "edited" | "repo-owned" }} Removal
 */

class Exit extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** @param {Buffer} bytes */
const fingerprint = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

/** @param {string[]} args @param {string} cwd @param {string} [input] */
function git(args, cwd, input) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", input });
  if (r.error) throw new Exit(1, `could not run git: ${r.error.message}`);
  return r;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ take: Set<string>, keep: Set<string>, answers: string | null, answersFile: string | null, proof: string | null, rules: boolean }} */
  const opts = { take: new Set(), keep: new Set(), answers: null, answersFile: null, proof: null, rules: false };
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
      continue;
    }
    if ((flag === "--answers" || flag === "--proof") && value === "-" && !stdinUsed) {
      stdinUsed = true;
      opts[flag === "--answers" ? "answers" : "proof"] = fs.readFileSync(0, "utf8");
    } else if (flag === "--answers" && value && value !== "-" && opts.answers === null && opts.answersFile === null) {
      opts.answersFile = value;
    } else if ((flag !== "--take" && flag !== "--keep") || !value) {
      throw new Exit(1, `${USAGE}  (got ${JSON.stringify(flag)})`);
    } else {
      opts[flag === "--take" ? "take" : "keep"].add(path.posix.normalize(value.replaceAll("\\", "/")));
    }
    i++;
  }
  for (const p of opts.take) {
    if (opts.keep.has(p)) throw new Exit(1, `${p} is named in both --take and --keep; choose one.`);
  }
  const modes = [opts.proof !== null && "--proof", opts.rules && "--rules"].filter(Boolean);
  const others = [(opts.answers !== null || opts.answersFile !== null) && "--answers", opts.take.size > 0 && "--take", opts.keep.size > 0 && "--keep"].filter(Boolean);
  if (modes.length > 1 || (modes.length === 1 && others.length > 0)) {
    throw new Exit(1, `${modes[0]} runs on its own; it can't be combined with ${[...modes.slice(1), ...others].join(", ")}.\n${USAGE}`);
  }
  return opts;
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

/** Cuts each "### Suggestions for Repo-owned Files" subsection out of a CHANGELOG section. */
function splitSuggestions(/** @type {string} */ section) {
  const kept = [];
  const suggestions = [];
  let inside = false;
  for (const line of section.split("\n")) {
    if (/^### Suggestions for Repo-owned Files\s*$/.test(line)) inside = true;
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
    throw new Exit(1, "modules must be a list of metastack Module names.");
  }
  const commands = a.commands ?? null;
  if (commands !== null && (!isObject(commands) || Object.values(commands).some((c) => typeof c !== "string"))) {
    throw new Exit(1, "commands must map each Guardrail module to the command that runs it.");
  }
  return /** @type {Answers} */ ({ traits: validateTraits(a.traits), choices, repoOwned, modules, commands });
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

/** Every choice the enabled modules define, from each module's optional choices.json. */
function readChoiceDefs(/** @type {string} */ pkg, /** @type {string[]} */ modules) {
  /** @type {ChoiceDefs} */
  const defs = new Map();
  for (const module of modules) {
    const file = path.join(pkg, "modules", module, "choices.json");
    if (!fs.existsSync(file)) continue;
    for (const [name, def] of Object.entries(JSON.parse(fs.readFileSync(file, "utf8")))) {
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
    if (!def) throw new Exit(1, `there is no choice named "${name}"; the choices are ${[...defs.keys()].join(", ")}.`);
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
    if (!def) notes.push(`Dropped the recorded choice "${name}": this metastack revision no longer has it.`);
    else if (!Object.hasOwn(def.values, value)) {
      notes.push(`The recorded choice "${name}" was "${value}", which this revision no longer offers; it is now "${def.default}", the default.`);
    } else kept[name] = value;
  }
  const merged = { ...kept, ...given };
  const choices = Object.fromEntries([...defs].map(([name, def]) => [name, merged[name] ?? def.default]));
  return { choices, notes };
}

/**
 * A module source with its {{metastack:sections}} line replaced by the enabled modules' sections,
 * then each {{metastack:<name>}} replaced by the recorded choice's text.
 * @param {Buffer} source @param {ChoiceDefs} defs @param {Record<string, string>} choices @param {string} sections
 */
function render(source, defs, choices, sections) {
  const text = source.toString("utf8");
  if (!text.includes("{{metastack:")) return source;
  return Buffer.from(
    text.replace(`{{metastack:${SECTIONS}}}\n\n`, sections).replace(/\{\{metastack:([^}]*)\}\}/g, (_, name) => {
      const def = defs.get(name);
      if (!def) throw new Exit(1, `a Managed File names the choice "${name}", which no enabled module defines.`);
      return def.values[choices[name]];
    }),
  );
}

/**
 * Checks each Repo-owned path the answers name and records it.
 * @param {string} repo @param {string} pkg @param {string[]} modules @param {string[]} paths @param {Desired[]} desired @param {Record<string, Entry>} files
 */
function recordRepoOwned(repo, pkg, modules, paths, desired, files) {
  for (const raw of paths) {
    const p = raw.replaceAll("\\", "/");
    if (path.posix.isAbsolute(p) || path.win32.isAbsolute(raw) || p.split("/").includes("..")) {
      throw new Exit(1, `the Repo-owned path ${raw} must be relative to the repository, with no "..".`);
    }
    const rel = path.posix.normalize(p);
    assertInside(repo, rel);
    const shipped = desired.find((d) => d.path === rel);
    if (shipped) throw new Exit(1, `${rel} can't be Repo-owned: module "${shipped.module}" ships it.`);
    if (files[rel]?.kind === "managed") throw new Exit(1, `${rel} can't be Repo-owned: the Manifest records it as managed.`);
    files[rel] ??= { kind: "repo-owned", module: modules.find((m) => fs.existsSync(path.join(pkg, "modules", m, "repo-owned", rel))) ?? "core" };
  }
}

/** @param {string} repo @returns {Manifest | null} */
function readManifest(repo) {
  const file = path.join(repo, MANIFEST);
  if (!fs.existsSync(file)) return null;
  let m;
  try {
    m = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Exit(1, `${MANIFEST} is not valid JSON: ${/** @type {Error} */ (e).message}`);
  }
  if (m?.schema !== 1) throw new Exit(1, `${MANIFEST} has schema ${JSON.stringify(m?.schema)}; this Installer reads schema 1.`);
  return m;
}

/** Dirty paths, minus the skills CLI's own install of this package. */
function dirtyPaths(/** @type {string} */ repo, /** @type {string} */ pkgName) {
  const r = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], repo);
  if (r.status !== 0) throw new Exit(1, `git status failed: ${r.stderr.trim()}`);
  const ownInstall = new RegExp(`(^|/)skills/${pkgName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/|$)`);
  const fields = r.stdout.split("\0");
  const dirty = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    const file = entry.slice(3);
    if (/^[RC]/.test(entry)) i++; // renames and copies carry the old path next
    if (file !== "skills-lock.json" && !ownInstall.test(file)) dirty.push(file);
  }
  return dirty;
}

/**
 * Refuses a destination that resolves, through a symlink anywhere on its path,
 * to a place outside the repository. Runs before the destination is read or written.
 * @param {string} repo realpath of the repository @param {string} rel posix path inside it
 */
function assertInside(repo, rel) {
  let p = path.join(repo, rel);
  for (;;) {
    try {
      fs.lstatSync(p);
      break;
    } catch {
      p = path.dirname(p);
    }
  }
  let real = null;
  try {
    real = fs.realpathSync(p);
  } catch {} // a broken symlink
  if (real !== repo && !real?.startsWith(repo + path.sep)) {
    throw new Exit(
      1,
      `${rel} resolves to ${real ?? "a broken symlink"}, outside the repository ${repo}.\n` +
        "metastack writes only inside the repository. Replace the symlink with a real folder or file, then run again.",
    );
  }
}

/**
 * Reads the answers file and deletes it, so it is never uncommitted work. Only a
 * file inside the repository; one outside is refused and left alone.
 * @param {string} repo @param {string} file as given, relative to the working directory
 */
function takeAnswersFile(repo, file) {
  let real;
  try {
    real = fs.realpathSync(path.resolve(file));
  } catch {
    throw new Exit(1, `can't read the answers file ${file}: it doesn't exist.`);
  }
  if (!real.startsWith(repo + path.sep)) throw new Exit(1, `the answers file ${file} is outside the repository ${repo}.`);
  const text = fs.readFileSync(real, "utf8");
  fs.rmSync(real);
  return text;
}

/** Every file the enabled modules ship, by repo path. */
function desiredFiles(/** @type {string} */ pkg, /** @type {string[]} */ modules) {
  /** @type {Map<string, Source>} */
  const out = new Map();
  for (const module of modules) {
    if (!isModule(pkg, module)) {
      throw new Exit(
        1,
        `the Manifest enables module ${JSON.stringify(module)}, which this metastack revision doesn't ship; it offers ${offeredModules(pkg).join(", ")}.`,
      );
    }
    const root = path.join(pkg, "modules", module, "files");
    if (!fs.existsSync(root)) continue;
    for (const rel of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
      const source = path.join(root, rel);
      if (!fs.statSync(source).isFile()) continue;
      const p = rel.split(path.sep).join("/");
      const other = out.get(p);
      if (other) throw new Exit(1, `modules "${other.module}" and "${module}" both ship ${p}.`);
      out.set(p, { path: p, module, source });
    }
  }
  return [...out.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** @param {string} pkg */
const offeredModules = (pkg) =>
  fs
    .readdirSync(path.join(pkg, "modules"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

/** The workflow guide sections of the enabled modules, in Manifest order, each ending in a blank line. */
function moduleSections(/** @type {string} */ pkg, /** @type {string[]} */ modules) {
  return modules
    .map((m) => path.join(pkg, "modules", m, "workflow.md"))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, "utf8").trimEnd() + "\n\n")
    .join("");
}

/** @param {string} pkg @param {string} name */
const isModule = (pkg, name) =>
  /^[a-z0-9][a-z0-9-]*$/.test(name) &&
  fs.statSync(path.join(pkg, "modules", name), { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * @param {string} pkg @param {Manifest | null} manifest @param {Answers | null} answers
 */
function resolveModules(pkg, manifest, answers) {
  if (!answers?.modules) return manifest?.modules ?? DEFAULT_MODULES;
  for (const m of answers.modules) {
    if (!isModule(pkg, m)) {
      throw new Exit(1, `there is no metastack Module named ${JSON.stringify(m)}; the modules on offer are ${offeredModules(pkg).join(", ")}.`);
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
  for (const [m, c] of Object.entries(given ?? {})) {
    if (!modules.includes(m) || readGuardrail(pkg, m)?.trigger !== "command") {
      throw new Exit(1, `commands names "${m}", which isn't an enabled Guardrail that runs a command.`);
    }
    if (!c.trim() || UNSAFE_IN_TABLE.test(c)) {
      throw new Exit(1, `the command for "${m}", ${JSON.stringify(c)}, goes in the root map's table, so it must be one non-empty line with no "|".`);
    }
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of modules) {
    if (readGuardrail(pkg, m)?.trigger !== "command") continue;
    const c = given?.[m] ?? stored?.[m];
    if (!c) throw new Exit(1, `module "${m}" runs a command, and the answers' commands give none for it, such as { "${m}": "bun run check" }.`);
    out[m] = c;
  }
  return out;
}

/** @returns {GuardrailDef | null} */
function readGuardrail(/** @type {string} */ pkg, /** @type {string} */ module) {
  const def = readModuleDef(pkg, module);
  return def?.guardrail ? { name: def.name, ...def.guardrail } : null;
}

/** @param {string} pkg @param {string[]} modules @param {Traits} traits */
function checkRequires(pkg, modules, traits) {
  for (const m of modules) {
    const missing = (readModuleDef(pkg, m)?.requires ?? []).filter((key) => traits.repository[key] == null);
    if (missing.length > 0) {
      throw new Exit(1, `module "${m}" needs the repository trait ${missing.map((k) => JSON.stringify(k)).join(", ")}, which the traits leave out or set to null. Turn the module off, or give the trait.`);
    }
  }
}

function unproven(/** @type {string} */ pkg, /** @type {string[]} */ modules, /** @type {unknown} */ proofs) {
  return modules.flatMap((m) => {
    const def = readGuardrail(pkg, m);
    return def && !(isObject(proofs) && Object.hasOwn(proofs, m)) ? [def.name] : [];
  });
}

const modeFromShebang = (/** @type {Buffer} */ bytes) => (bytes.subarray(0, 2).toString("latin1") === "#!" ? 0o755 : 0o644);

function fixMode(/** @type {string} */ dest, /** @type {Buffer} */ bytes) {
  const want = modeFromShebang(bytes);
  if ((fs.statSync(dest).mode & 0o111) !== (want & 0o111)) fs.chmodSync(dest, want);
}

/**
 * @param {string} repo @param {Record<string, Entry>} recorded @param {string[]} modules @param {Desired[]} desired
 * @returns {Removal[]}
 */
function planRemovals(repo, recorded, modules, desired) {
  /** @type {Removal[]} */
  const out = [];
  for (const [p, e] of Object.entries(recorded).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (modules.includes(e.module) || desired.some((d) => d.path === p)) continue;
    assertInside(repo, p);
    const disk = path.join(repo, p);
    if (e.kind === "repo-owned") {
      if (fs.existsSync(disk)) out.push({ path: p, module: e.module, action: "repo-owned" });
      else out.push({ path: p, module: e.module, action: "gone" });
      continue;
    }
    const action = !fs.existsSync(disk) ? "gone" : fingerprint(fs.readFileSync(disk)) === e.fingerprint ? "remove" : "edited";
    out.push({ path: p, module: e.module, action });
  }
  return out;
}

function removeEmptyParents(/** @type {string} */ repo, /** @type {string} */ rel) {
  for (let d = path.dirname(path.join(repo, rel)); d !== repo && fs.readdirSync(d).length === 0; d = path.dirname(d)) {
    fs.rmdirSync(d);
  }
}

/**
 * What the Installer leaves for the Bootstrap Skill to clear after modules are turned off:
 * their files it kept, their package.json additions, and anything that still runs or names a file it removed.
 * The Managed Files this run writes are left out of that scan: they are about to be rewritten.
 * @param {string} repo @param {string} pkg @param {string[]} turnedOff @param {Removal[]} removals @param {Desired[]} desired
 */
function leftoversOf(repo, pkg, turnedOff, removals, desired) {
  const out = [];
  for (const r of removals) {
    if (r.action === "edited") out.push(`  ${r.path}: edited since it was recorded, so metastack kept it (module "${r.module}")`);
    if (r.action === "repo-owned") out.push(`  ${r.path}: a Repo-owned File of module "${r.module}"`);
  }
  const pkgJson = path.join(repo, "package.json");
  const manifestJson = fs.existsSync(pkgJson) ? JSON.parse(fs.readFileSync(pkgJson, "utf8")) : null;
  for (const m of turnedOff) {
    const note = readModuleDef(pkg, m)?.leftover;
    if (note) out.push(`  ${note}`);
  }
  for (const m of turnedOff) {
    const fragmentFile = path.join(pkg, "modules", m, "package-fragment.json");
    if (!manifestJson || !fs.existsSync(fragmentFile)) continue;
    const fragment = JSON.parse(fs.readFileSync(fragmentFile, "utf8"));
    const found = Object.keys(fragment.scripts ?? {})
      .filter((k) => Object.hasOwn(manifestJson.scripts ?? {}, k))
      .map((k) => `script "${k}"`);
    for (const field of ["dependencies", "devDependencies"]) {
      for (const k of Object.keys(fragment[field] ?? {})) {
        if (Object.hasOwn(manifestJson[field] ?? {}, k)) found.push(`${field === "devDependencies" ? "dev dependency" : "dependency"} "${k}"`);
      }
    }
    if (found.length > 0) out.push(`  package.json: ${found.join(", ")}, as module "${m}" adds them; remove each one it added here`);
  }
  const gone = removals.filter((r) => r.action === "remove" || r.action === "gone").map((r) => r.path);
  const skillFolder = path.relative(repo, pkg).split(path.sep).join("/");
  for (const p of gone) {
    const managed = desired.map((d) => `:(exclude,literal)${d.path}`);
    const r = git(["grep", "-n", "-I", "-F", "-e", p, "--", ".", `:(exclude)${skillFolder}`, `:(exclude)${MANIFEST}`, ...managed], repo);
    for (const line of r.stdout.split("\n").filter(Boolean)) {
      const [file, n] = line.split(":", 2);
      out.push(`  ${file}:${n}: runs or names ${p}, which metastack removed`);
    }
  }
  const hooksPath = git(["config", "--get", "core.hooksPath"], repo).stdout.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  const hookGone = gone.find((p) => path.posix.dirname(p) === hooksPath);
  if (hookGone) {
    out.push(`  git config core.hooksPath is ${hooksPath}, the folder of ${hookGone}, which metastack removed: unset it with git config --unset core.hooksPath, and drop the script that sets it`);
  }
  return out;
}

function applyRemovals(/** @type {string} */ repo, /** @type {Removal[]} */ removals, /** @type {Record<string, Entry>} */ files) {
  for (const r of removals) {
    delete files[r.path];
    if (r.action !== "remove") continue;
    fs.unlinkSync(path.join(repo, r.path));
    removeEmptyParents(repo, r.path);
  }
}

/**
 * Decides every action before anything is written.
 * @param {string} repo @param {Desired[]} desired @param {Record<string, Entry>} recorded
 * @param {{ take: Set<string>, keep: Set<string> }} opts
 */
function plan(repo, desired, recorded, opts) {
  /** @type {Set<string>} */
  const resolved = new Set();
  /** @type {Step[]} */
  const steps = desired.map((d) => {
    const e = recorded[d.path];
    const disk = path.join(repo, d.path);
    if (e?.kind === "repo-owned") return { ...d, action: "left-alone" };
    if (!fs.existsSync(disk)) return { ...d, action: "write" };
    const current = fs.readFileSync(disk);
    if (current.equals(d.bytes)) return { ...d, action: "unchanged" };
    if (e?.kind === "managed" && fingerprint(current) === e.fingerprint) return { ...d, action: "replace" };
    // Edited since recorded, or a file metastack never recorded.
    const choice = opts.take.has(d.path) ? "replace" : opts.keep.has(d.path) ? "keep" : "conflict";
    if (choice !== "conflict") resolved.add(d.path);
    return { ...d, action: choice };
  });
  for (const p of [...opts.take, ...opts.keep]) {
    if (!resolved.has(p)) throw new Exit(1, `${p} has no conflict to resolve, so --take/--keep doesn't apply to it. Check the path.`);
  }
  return steps;
}

/**
 * @param {Record<string, unknown>} m
 */
function manifestText(m) {
  const { schema, revision, modules, environment, traits, choices, commands, files, proofs, ...rest } = m;
  const ours = isObject(proofs) && Object.keys(proofs).length > 0;
  const written = ours ? { proofs: Object.fromEntries(Object.keys(proofs).sort().map((k) => [k, proofs[k]])) } : {};
  const unknownKeys = isObject(proofs) ? rest : { ...rest, proofs };
  const ownCommands = isObject(commands) && Object.keys(commands).length > 0 ? { commands } : {};
  return JSON.stringify({ schema, revision, modules, environment, traits, choices, ...ownCommands, files, ...written, ...unknownKeys }, null, 2) + "\n";
}

/**
 * @param {Manifest | null} old
 * @param {{ revision: string, modules: string[], environment: string, traits: Traits, choices: Record<string, string>, commands: Record<string, string>, files: Record<string, Entry> }} next
 */
function serializeManifest(old, next) {
  const files = Object.fromEntries(Object.keys(next.files).sort().map((k) => [k, next.files[k]]));
  const kept = (/** @type {string} */ g) => next.modules.includes(g) && old?.commands?.[g] === next.commands[g];
  const proofs = isObject(old?.proofs) ? Object.fromEntries(Object.entries(old.proofs).filter(([g]) => kept(g))) : old?.proofs;
  return manifestText({ ...old, ...next, schema: 1, files, proofs });
}

/** Text --rules prints into the root map's table: one line, no cell break. */
const UNSAFE_IN_TABLE = /[\u0000-\u001f\u007f|]/;
const PLANTING = ".metastack/proof-in-progress.json";

const notEnforced = (/** @type {string} */ name) => `${name} is not enforced. Leave its row out of the root map and tell the maintainer.`;

/** A repository path from a Guardrail Proof, or a problem with it. @param {string} repo @param {unknown} file @param {string} label */
function proofPath(repo, file, label) {
  if (typeof file !== "string" || !file) return { problem: `${label} must name a file in the repository.` };
  const p = file.replaceAll("\\", "/");
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(file) || p.split("/").includes("..")) {
    return { problem: `${label} ${file} must be relative to the repository, with no "..".` };
  }
  const rel = path.posix.normalize(p);
  try {
    assertInside(repo, rel);
  } catch (e) {
    return { problem: `${label}: ${/** @type {Error} */ (e).message}` };
  }
  return { rel };
}

/** The commit HEAD names, or null on a branch with no commits yet. */
const headOf = (/** @type {string} */ repo) => git(["rev-parse", "-q", "--verify", "HEAD"], repo).stdout.trim() || null;

/** Why the repository can't take a planted violation right now, or null. @param {string} repo @param {string[]} files */
function cannotPlant(repo, files) {
  const problems = [];
  if (git(["diff", "--cached", "--quiet"], repo).status !== 0) {
    problems.push("the index has staged changes; commit or unstage them first, since a planted commit must hold only the planted file.");
  }
  for (const f of new Set(files)) {
    if (fs.lstatSync(path.join(repo, f), { throwIfNoEntry: false }) || git(["ls-files", "--", f], repo).stdout) {
      problems.push(`${f} already exists; plant the violation in a new file.`);
    }
  }
  return problems;
}

/** Removes a planted file, unstages it and undoes a commit it made. Also finishes a Proof that was killed. */
function undoPlant(/** @type {string} */ repo, /** @type {{ file: string, head: string | null, dirs: string[] }} */ planting) {
  const now = headOf(repo);
  if (now !== planting.head) {
    if (planting.head) git(["reset", "-q", "--soft", planting.head], repo);
    else git(["update-ref", "-d", "HEAD"], repo);
  }
  git(["rm", "-q", "--cached", "--ignore-unmatch", "--", planting.file], repo);
  fs.rmSync(path.join(repo, planting.file), { force: true });
  for (const d of planting.dirs) {
    if (fs.readdirSync(path.join(repo, d)).length === 0) fs.rmdirSync(path.join(repo, d));
  }
  fs.rmSync(path.join(repo, PLANTING), { force: true });
}

function recoverInterruptedProof(/** @type {string} */ repo) {
  const file = path.join(repo, PLANTING);
  if (!fs.existsSync(file)) return;
  const planting = JSON.parse(fs.readFileSync(file, "utf8"));
  undoPlant(repo, planting);
  console.error(`metastack: finished an interrupted Guardrail Proof: removed and unstaged ${planting.file}, and undid any commit it made.`);
}

/** The lines of a run's output worth keeping: those naming the file or the fix, and the last three. */
function keptOutput(/** @type {string} */ output, /** @type {string} */ file, /** @type {string} */ fix) {
  const lines = output.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const keep = new Set(lines.flatMap((l, i) => (l.includes(file) || l.includes(fix) || i >= lines.length - 3 ? [i] : [])));
  return lines.filter((_, i) => keep.has(i)).join("\n");
}

/**
 * Plants each violation in turn, runs the Guardrail's trigger, and undoes the plant whatever happens.
 * A signal waits until the plant is undone. @param {string} repo @param {string | null} command (null: a real git commit)
 * @param {{ kind: string, file: string, planted: string, fix: string }[]} violations
 */
function runPlanted(repo, command, violations) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Violation[]} */
  const recorded = [];
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => (process.exitCode = 130));
  for (const v of violations) {
    const disk = path.join(repo, v.file);
    const dirs = [];
    for (let d = path.posix.dirname(v.file); d !== "." && !fs.existsSync(path.join(repo, d)); d = path.posix.dirname(d)) dirs.push(d);
    const planting = { file: v.file, head: headOf(repo), dirs };
    fs.writeFileSync(path.join(repo, PLANTING), JSON.stringify(planting) + "\n");
    let r;
    try {
      fs.mkdirSync(path.dirname(disk), { recursive: true });
      fs.writeFileSync(disk, v.planted.endsWith("\n") ? v.planted : v.planted + "\n");
      if (command === null) {
        git(["add", "--", v.file], repo);
        r = spawnSync("git", ["commit", "-m", `metastack Guardrail Proof: planted ${v.kind}`], { cwd: repo, encoding: "utf8" });
      } else {
        r = spawnSync(command, { cwd: repo, encoding: "utf8", shell: true });
      }
    } finally {
      undoPlant(repo, planting);
    }
    const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.replace(/\u001b\[[0-9;]*m/g, "");
    const ran = command ?? "git commit";
    if (r.signal) {
      problems.push(`the run for ${v.file} was interrupted (${r.signal}); the planted file was removed.`);
      break;
    }
    if (r.status === 0) {
      problems.push(`${v.kind}: ${ran} let it through: it exited 0 with ${v.file} planted, so the Guardrail doesn't block ${v.kind}.`);
      continue;
    }
    const shown = output.split("\n").slice(-30).map((l) => `      ${l}`).join("\n");
    if (!output.includes(v.file)) problems.push(`${v.kind}: the output of ${ran} doesn't name ${v.file}. It printed:\n${shown}`);
    else if (!output.includes(v.fix)) {
      problems.push(`${v.kind}: the output of ${ran} doesn't contain the fix ${JSON.stringify(v.fix)}. Take the fix's words from what it printed:\n${shown}`);
    } else recorded.push({ kind: v.kind, file: v.file, planted: v.planted, fix: v.fix, exitCode: /** @type {number} */ (r.status), output: keptOutput(output, v.file, v.fix) });
  }
  return { problems, recorded };
}

/** The command a Guardrail runs: a real git commit (null), or the command the Manifest records for it. */
function triggerOf(/** @type {GuardrailDef} */ guardrail, /** @type {Manifest} */ manifest, /** @type {string} */ g) {
  return guardrail.trigger === "commit" ? null : (manifest.commands?.[g] ?? null);
}

/**
 * Checks one Guardrail Proof, runs every planted violation through the Guardrail, and records it
 * in the Manifest's proofs, or refuses it and removes any earlier proof for that Guardrail.
 * @param {string} repo @param {string} pkg @param {Manifest} manifest @param {string} raw
 */
function proveGuardrail(repo, pkg, manifest, raw) {
  let p;
  try {
    p = JSON.parse(raw);
  } catch (e) {
    throw new Exit(1, `the Guardrail Proof isn't valid JSON: ${/** @type {Error} */ (e).message}\n${notEnforced("This Guardrail")}`);
  }
  if (!isObject(p) || typeof p.guardrail !== "string" || !p.guardrail) {
    throw new Exit(1, `the Guardrail Proof must be one JSON object whose "guardrail" names a Guardrail module.\n${notEnforced("This Guardrail")}`);
  }
  const g = p.guardrail;
  const def = readGuardrail(pkg, g);
  const name = def?.name ?? g;
  const proofs = isObject(manifest.proofs) ? manifest.proofs : {};
  const refuse = (/** @type {string[]} */ problems) => {
    if (Object.hasOwn(proofs, g)) {
      delete proofs[g];
      fs.writeFileSync(path.join(repo, MANIFEST), manifestText({ ...manifest, proofs }));
      problems.push(`The earlier Guardrail Proof for ${name} was removed from ${MANIFEST}.`);
    }
    throw new Exit(1, `the Guardrail Proof for ${name} was refused:\n${problems.map((x) => `  - ${x}\n`).join("")}${notEnforced(name)}`);
  };
  if (!manifest.modules.includes(g)) {
    refuse([`"${g}" is not an enabled metastack Module; the Manifest enables ${manifest.modules.join(", ")}.`]);
  }
  if (!def) refuse([`"${g}" is not a Guardrail module, so it takes no Guardrail Proof.`]);
  const guardrail = /** @type {GuardrailDef} */ (def);
  const allowed = [...guardrail.kinds, ...guardrail.optionalKinds];

  /** @type {string[]} */
  const problems = [];
  if (Object.hasOwn(p, "command")) {
    problems.push(`a Guardrail Proof names no command: the Installer runs ${guardrail.trigger === "commit" ? "a real git commit" : "the command the Manifest records for it"}.`);
  }
  const violations = Array.isArray(p.violations) ? p.violations : [];
  if (violations.length === 0) problems.push("violations must list at least one violation to plant.");
  /** @type {{ kind: string, file: string, planted: string, fix: string }[]} */
  const toPlant = [];
  violations.forEach((v, i) => {
    const at = `violations[${i}]`;
    if (!isObject(v)) return problems.push(`${at} must be an object.`);
    if (typeof v.kind !== "string" || !allowed.includes(v.kind)) {
      problems.push(`${at}.kind ${JSON.stringify(v.kind)} isn't a kind ${name} checks; it checks ${allowed.join(", ")}.`);
    }
    if (typeof v.planted !== "string" || !v.planted.trim()) problems.push(`${at}.planted must hold the text to plant.`);
    if (typeof v.fix !== "string" || !v.fix.trim()) problems.push(`${at}.fix must hold the words the Guardrail's output must contain to name the fix.`);
    const { rel, problem } = proofPath(repo, v.file, `${at}.file`);
    if (problem) problems.push(problem);
    if (rel) toPlant.push({ kind: /** @type {string} */ (v.kind), file: rel, planted: /** @type {string} */ (v.planted), fix: /** @type {string} */ (v.fix) });
  });

  const unavailable = p.unavailable ?? [];
  if (!Array.isArray(unavailable)) problems.push("unavailable must be a list of { kind, reason }.");
  /** @type {{ kind: string, reason: string }[]} */
  const excused = [];
  for (const [i, u] of (Array.isArray(unavailable) ? unavailable : []).entries()) {
    if (!isObject(u) || typeof u.kind !== "string" || !allowed.includes(u.kind)) {
      problems.push(`unavailable[${i}].kind ${JSON.stringify(isObject(u) ? u.kind : u)} isn't a kind ${name} checks; it checks ${allowed.join(", ")}.`);
    } else if (typeof u.reason !== "string" || !u.reason.trim()) {
      problems.push(`unavailable[${i}] lists ${u.kind} with no reason; say why this repository can't check it.`);
    } else if (UNSAFE_IN_TABLE.test(u.reason)) {
      problems.push(`unavailable[${i}].reason ${JSON.stringify(u.reason)} is printed with the root map's table, so it must be one line with no "|".`);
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

  const command = triggerOf(guardrail, manifest, g);
  if (guardrail.trigger !== "commit" && command === null) problems.push(`the Manifest records no command for ${name}; give it in the answers' commands and run the Installer.`);
  if (problems.length === 0) problems.push(...cannotPlant(repo, toPlant.map((v) => v.file)));
  if (problems.length > 0) refuse(problems);

  const run = runPlanted(repo, command, toPlant);
  if (run.problems.length > 0) refuse(run.problems);

  /** @type {Proof} */
  const proof = { revision: manifest.revision, violations: run.recorded };
  if (excused.length > 0) proof.unavailable = excused;
  if (baselines.length > 0) proof.baselines = baselines;
  fs.writeFileSync(path.join(repo, MANIFEST), manifestText({ ...manifest, proofs: { ...proofs, [g]: proof } }));
  console.log(`${name} is proven: the Installer planted ${run.recorded.length} violations and ${command ?? "git commit"} refused each one. Recorded in ${MANIFEST}.`);
  for (const u of excused) console.log(`${name} does not check ${u.kind}: ${u.reason}.`);
  return 0;
}

/**
 * Runs every recorded Guardrail Proof again and drops each one whose Guardrail no longer blocks
 * what it planted. @param {string} repo @param {string} pkg @param {Manifest} manifest
 * @returns {{ lines: string[], failed: boolean }}
 */
function replayProofs(repo, pkg, manifest) {
  const proofs = isObject(manifest.proofs) ? { ...manifest.proofs } : {};
  /** @type {string[]} */
  const lines = [];
  let failed = false;
  for (const [g, raw] of Object.entries(proofs)) {
    const guardrail = readGuardrail(pkg, g);
    const proof = /** @type {Proof} */ (raw);
    if (!guardrail || !Array.isArray(proof?.violations)) continue;
    const blocked = cannotPlant(repo, proof.violations.map((v) => v.file));
    if (blocked.length > 0) {
      lines.push(`Couldn't replay the Guardrail Proof for ${guardrail.name}: ${blocked.join(" ")}`);
      failed = true;
      continue;
    }
    const run = runPlanted(repo, triggerOf(guardrail, manifest, g), proof.violations);
    if (run.problems.length > 0) {
      delete proofs[g];
      lines.push(...run.problems.map((x) => `${guardrail.name} no longer blocks ${x}`), notEnforced(guardrail.name));
      failed = true;
    } else {
      proofs[g] = { ...proof, revision: manifest.revision, violations: run.recorded };
      lines.push(`${guardrail.name} still blocks every planted violation.`);
    }
  }
  fs.writeFileSync(path.join(repo, MANIFEST), manifestText({ ...manifest, proofs }));
  return { lines, failed };
}

/** The first file the Manifest records for a module that is gone from the working tree, or null. */
function goneFileOf(/** @type {string} */ repo, /** @type {Manifest} */ manifest, /** @type {string} */ module) {
  return Object.keys(manifest.files).find((p) => manifest.files[p].module === module && !fs.existsSync(path.join(repo, p))) ?? null;
}

/** Prints the root map's rule rows for the enabled modules; a Guardrail's only while it is proven and its files are all there. */
function printRules(/** @type {string} */ repo, /** @type {string} */ pkg, /** @type {Manifest} */ manifest) {
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const notes = [];
  const proofs = isObject(manifest.proofs) ? manifest.proofs : {};
  for (const module of manifest.modules) {
    if (!isModule(pkg, module)) throw new Exit(1, `the Manifest enables module ${JSON.stringify(module)}, which this metastack revision doesn't ship.`);
    const def = readGuardrail(pkg, module);
    const proof = def && Object.hasOwn(proofs, module) ? /** @type {Proof} */ (proofs[module]) : null;
    if (def && !proof) continue;
    const gone = def ? goneFileOf(repo, manifest, module) : null;
    if (def && gone) {
      notes.push(`Not enforced: ${def.name}, because ${gone} is gone. Restore it and prove the Guardrail again; leave its row out of the root map and tell the maintainer.`);
      continue;
    }
    const file = path.join(pkg, "modules", module, "rules.md");
    const rows = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()) : [];
    const command = manifest.commands?.[module];
    for (const row of rows) lines.push(command ? row.replaceAll("{{command}}", command) : row);
    for (const u of proof?.unavailable ?? []) notes.push(`${def?.name} does not check ${u.kind}: ${u.reason}.`);
  }
  const missing = unproven(pkg, manifest.modules, proofs);
  if (missing.length > 0) {
    notes.unshift(`Not enforced, no Guardrail Proof recorded: ${missing.join(", ")}. Leave its row out of the root map and tell the maintainer.`);
  }
  if (notes.length > 0) lines.push("", ...notes);
  console.log(lines.join("\n"));
  return 0;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  const top = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (top.status !== 0) throw new Exit(1, "run the Installer from inside a git repository.");
  const repo = fs.realpathSync(top.stdout.trim());
  if (opts.answersFile !== null) opts.answers = takeAnswersFile(repo, opts.answersFile);

  const pkg = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  if (!pkg.startsWith(repo + path.sep)) {
    throw new Exit(
      1,
      `this copy of metastack is at ${pkg}, outside the repository ${repo}.\n` +
        "metastack never reads a global agent folder. Install it into this repository from its root with\n" +
        "  npx skills add NathanAB/metastack\n" +
        "(without -g), then run the Installer from that copy.",
    );
  }

  const changelog = readChangelog(pkg);
  const revision = changelog[0].revision;
  assertInside(repo, MANIFEST);
  const manifest = readManifest(repo);
  const applied = manifest?.revision;
  const appliedAt = changelog.findIndex((s) => s.revision === applied);
  if (manifest && appliedAt === -1) {
    throw new Exit(
      1,
      `this copy of metastack doesn't know revision ${applied}, which ${MANIFEST} records; ` +
        "update the metastack skill first: npx skills update metastack",
    );
  }
  recoverInterruptedProof(repo);
  if (opts.proof !== null || opts.rules) {
    if (!manifest) throw new Exit(1, `${MANIFEST} doesn't exist yet; run the Installer with --answers first.`);
    if (opts.rules) return printRules(repo, pkg, manifest);
    if (opts.proof) return proveGuardrail(repo, pkg, manifest, opts.proof);
    const replay = replayProofs(repo, pkg, manifest);
    for (const line of replay.lines) console.log(line);
    if (replay.lines.length === 0) console.log("No Guardrail Proof is recorded, so there is nothing to replay.");
    return replay.failed ? 1 : 0;
  }

  const answers = opts.answers === null ? null : parseAnswers(opts.answers);
  if (!answers && !manifest?.traits) {
    throw new Exit(
      1,
      `${manifest ? `${MANIFEST} records no traits` : "this is a first run"}, so the Installer needs the interview's answers: ` +
        "write them to .metastack/answers.json and pass --answers .metastack/answers.json, or pass them on stdin with --answers -.",
    );
  }
  const traits = answers?.traits ?? validateTraits(manifest?.traits);
  const environment = environmentOf(traits);
  const modules = resolveModules(pkg, manifest, answers);
  checkRequires(pkg, modules, traits);
  const commands = resolveCommands(pkg, modules, manifest?.commands, answers?.commands);
  const files = { ...(manifest?.files ?? {}) };
  const sources = desiredFiles(pkg, modules);
  const defs = readChoiceDefs(pkg, modules);
  const { choices, notes } = resolveChoices(defs, manifest?.choices ?? {}, answers?.choices ?? {});
  const sections = moduleSections(pkg, modules);
  const desired = sources.map((d) => ({ ...d, bytes: render(fs.readFileSync(d.source), defs, choices, sections) }));
  recordRepoOwned(repo, pkg, modules, answers?.repoOwned ?? [], desired, files);

  const dirty = dirtyPaths(repo, path.basename(pkg));
  if (dirty.length > 0) {
    throw new Exit(
      2,
      "the repository has uncommitted changes:\n" +
        dirty.map((p) => `  ${p}\n`).join("") +
        "Commit or stash them first, so the metastack change lands as one commit you can review and revert.",
    );
  }

  const changes = manifest && applied !== revision ? changelog.slice(0, appliedAt).map((s) => splitSuggestions(s.text)) : [];
  if (changes.length > 0) {
    console.log(`What changed since ${applied}:\n`);
    console.log(changes.map((s) => s.text).join("\n\n") + "\n");
  }

  for (const d of desired) assertInside(repo, d.path);
  const steps = plan(repo, desired, files, opts);
  const removals = planRemovals(repo, files, modules, desired);

  const conflicts = steps.filter((s) => s.action === "conflict");
  if (conflicts.length > 0) {
    console.log(
      "Nothing was written. These files were edited since metastack recorded them, or metastack never recorded them.\n" +
        "Each diff goes from your file to metastack's version:\n",
    );
    for (const c of conflicts) {
      const d = git(["diff", "--no-index", "--no-color", "--no-ext-diff", "--", c.path, "-"], repo, c.bytes.toString("utf8"));
      console.log(d.stdout);
    }
    console.log("For each file, run the Installer again with one of:");
    for (const c of conflicts) {
      console.log(`  --take ${c.path}   take metastack's version`);
      console.log(`  --keep ${c.path}   keep yours; it becomes a Repo-owned File and later Updates leave it alone`);
    }
    return 3;
  }

  applyRemovals(repo, removals, files);
  const leftovers = leftoversOf(repo, pkg, (manifest?.modules ?? []).filter((m) => !modules.includes(m)), removals, desired);
  for (const s of steps) {
    const dest = path.join(repo, s.path);
    if (s.action === "write" || s.action === "replace") {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, s.bytes);
      fs.chmodSync(dest, modeFromShebang(s.bytes));
    }
    if (s.action === "unchanged") fixMode(dest, s.bytes);
    if (s.action === "keep") files[s.path] = { kind: "repo-owned", module: s.module };
    else if (s.action !== "left-alone") {
      files[s.path] = { kind: "managed", module: s.module, fingerprint: fingerprint(s.bytes) };
    }
  }

  const manifestPath = path.join(repo, MANIFEST);
  const text = serializeManifest(manifest, { revision, modules, environment, traits, choices, commands, files });
  if (!fs.existsSync(manifestPath) || fs.readFileSync(manifestPath, "utf8") !== text) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, text);
  }

  /** @type {Record<Action, string>} */
  const labels = {
    write: "written",
    replace: "replaced",
    unchanged: "unchanged",
    keep: "kept as Repo-owned",
    "left-alone": "left alone, Repo-owned",
    conflict: "conflict",
  };
  console.log(`metastack ${revision} applied.`);
  console.log(`Engineering System: ${environment}`);
  const turnedOn = modules.filter((m) => m !== "core" && !(manifest?.modules ?? []).includes(m));
  if (turnedOn.length > 0) {
    console.log(`Modules turned on: ${turnedOn.join(", ")}. Set each one up with its guide.md, then rebuild the root map's table from --rules.`);
  }
  for (const note of notes) console.log(note);
  for (const s of steps) console.log(`  ${s.path}: ${labels[s.action]}`);
  const removed = { remove: "removed", gone: "removed from the Manifest; it was already gone" };
  for (const r of removals) {
    if (r.action === "remove" || r.action === "gone") console.log(`  ${r.path}: ${removed[r.action]} (module "${r.module}" is turned off)`);
  }
  const missing = unproven(pkg, modules, manifest?.proofs);
  if (missing.length > 0) console.log(`Guardrails with no Guardrail Proof yet: ${missing.join(", ")}`);
  const suggestions = changes.flatMap((s) => s.suggestions);
  if (leftovers.length > 0) {
    console.log("\nLeftovers of modules turned off. Remove each one the module added, then commit; the Manifest no longer lists them:");
    for (const line of leftovers) console.log(line);
  }
  if (suggestions.length > 0) {
    console.log("\nSuggestions for Repo-owned Files (metastack left these files as they are; apply any you want):");
    for (const line of suggestions) console.log(line);
  }
  const written = readManifest(repo);
  if (written && isObject(written.proofs) && Object.keys(written.proofs).length > 0) {
    console.log("\nReplaying the recorded Guardrail Proofs:");
    for (const line of replayProofs(repo, pkg, written).lines) console.log(`  ${line}`);
  }
  return 0;
}

try {
  process.exitCode = main();
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`metastack: ${e.message}`);
  process.exitCode = e.code;
}
