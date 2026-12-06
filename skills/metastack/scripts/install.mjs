#!/usr/bin/env node
// The metastack Installer: writes the metastack Managed Files into this
// repository, records them in the Manifest, and on an Update replaces them,
// but never overwrites a file someone edited. It holds no judgment: the same
// inputs always produce the same files. It never commits or stages, and never
// touches a path outside the repository.
//
//   node <skill folder>/scripts/install.mjs [--answers -] [--take <path>]... [--keep <path>]...
//
// --answers - reads the Bootstrap Skill's interview answers as one JSON object
// on stdin: { traits: { repository, packages }, choices?, repoOwned?, modules? }.
// `modules` lists the opt-in metastack Modules to switch on; core is always on.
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

/**
 * @typedef {{ kind: "managed", module: string, fingerprint: string } | { kind: "repo-owned", module: string }} Entry
 * @typedef {{ language: string, runtime: string | null, ui: null | { bundler?: string, components?: string, [key: string]: unknown }, [key: string]: unknown }} Package
 * @typedef {{ repository: { remote: string | null, [key: string]: unknown }, packages: Record<string, Package> }} Traits
 * @typedef {{ schema: 1, revision: string, modules: string[], environment?: string, traits?: Traits, choices?: Record<string, string>, files: Record<string, Entry>, [key: string]: unknown }} Manifest
 * @typedef {{ traits: Traits, choices: Record<string, string>, repoOwned: string[], modules: string[] | null }} Answers
 * @typedef {Map<string, { module: string, default: string, values: Record<string, string> }>} ChoiceDefs
 * @typedef {{ path: string, module: string, source: string }} Source   one file a module ships
 * @typedef {Source & { bytes: Buffer }} Desired   that file rendered from the recorded choices
 * @typedef {"write" | "replace" | "unchanged" | "keep" | "left-alone" | "conflict"} Action
 * @typedef {Desired & { action: Action }} Step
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
  /** @type {{ take: Set<string>, keep: Set<string>, answers: string | null }} */
  const opts = { take: new Set(), keep: new Set(), answers: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--answers" && value === "-" && opts.answers === null) {
      opts.answers = fs.readFileSync(0, "utf8");
    } else if ((flag !== "--take" && flag !== "--keep") || !value) {
      throw new Exit(
        1,
        `usage: install.mjs [--answers -] [--take <path>]... [--keep <path>]...  (got ${JSON.stringify(flag)})`,
      );
    } else {
      opts[flag === "--take" ? "take" : "keep"].add(path.posix.normalize(value.replaceAll("\\", "/")));
    }
    i++;
  }
  for (const p of opts.take) {
    if (opts.keep.has(p)) throw new Exit(1, `${p} is named in both --take and --keep; choose one.`);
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
  // Read by the worktree module's scripts, which pass the branch to git and run the command.
  const { defaultBranch: branch, installCommand: install } = repository;
  if (branch !== undefined && (typeof branch !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || branch.includes(".."))) {
    throw new Exit(1, "traits.repository.defaultBranch must be a plain branch name, such as main.");
  }
  if (install !== undefined && install !== null && (typeof install !== "string" || !install.trim())) {
    throw new Exit(1, "traits.repository.installCommand must be the command that installs the locked dependencies, or null.");
  }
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
  if (modules !== null && (!Array.isArray(modules) || modules.some((m) => typeof m !== "string" || !m))) {
    throw new Exit(1, "modules must be a list of metastack Module names.");
  }
  return /** @type {Answers} */ ({ traits: validateTraits(a.traits), choices, repoOwned, modules });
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
      if (name === SECTIONS) throw new Exit(1, `module "${module}" defines the choice "${SECTIONS}", a name the Installer keeps for module sections.`);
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
 * @param {string} repo @param {string[]} paths @param {Desired[]} desired @param {Record<string, Entry>} files
 */
function recordRepoOwned(repo, paths, desired, files) {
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
    files[rel] ??= { kind: "repo-owned", module: "core" };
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

/** The workflow guide sections of the enabled modules, in Manifest order, each ending in a blank line. */
function moduleSections(/** @type {string} */ pkg, /** @type {string[]} */ modules) {
  return modules
    .map((m) => path.join(pkg, "modules", m, "workflow.md"))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file, "utf8").trimEnd() + "\n\n")
    .join("");
}

/**
 * The modules to enable: core, then the answers' opt-in modules in their order, or the Manifest's
 * when the answers name none. Every module must ship here, and none may be switched off.
 * @param {string} pkg @param {string[] | null} given @param {string[] | null} recorded
 */
function resolveModules(pkg, given, recorded) {
  const modules = given ? [...new Set(["core", ...given])] : (recorded ?? DEFAULT_MODULES);
  for (const m of modules) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(m) || !fs.existsSync(path.join(pkg, "modules", m, "files"))) {
      throw new Exit(1, `there is no metastack Module ${JSON.stringify(m)} in this revision.`);
    }
  }
  const dropped = (recorded ?? []).filter((m) => !modules.includes(m));
  if (dropped.length > 0) {
    throw new Exit(1, `the answers switch off ${dropped.join(", ")}, and this Installer can't switch a module off yet. List every enabled module in "modules".`);
  }
  return modules;
}

/** Each repository trait an enabled module reads, from its optional requires.json, must be recorded. */
function checkRequires(/** @type {string} */ pkg, /** @type {string[]} */ modules, /** @type {Traits} */ traits) {
  for (const m of modules) {
    const file = path.join(pkg, "modules", m, "requires.json");
    if (!fs.existsSync(file)) continue;
    for (const key of JSON.parse(fs.readFileSync(file, "utf8"))) {
      if (!Object.hasOwn(traits.repository, key)) {
        throw new Exit(1, `the ${m} module needs traits.repository.${key}; add it to the answers.`);
      }
    }
  }
}

/** Every file the enabled modules ship, by repo path. */
function desiredFiles(/** @type {string} */ pkg, /** @type {string[]} */ modules) {
  /** @type {Map<string, Source>} */
  const out = new Map();
  for (const module of modules) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(module)) {
      throw new Exit(1, `the Manifest enables module ${JSON.stringify(module)}, which isn't a plain module name.`);
    }
    const root = path.join(pkg, "modules", module, "files");
    if (!fs.existsSync(root)) throw new Exit(1, `the Manifest enables module "${module}", which this metastack revision doesn't ship.`);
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
 * @param {Manifest | null} old
 * @param {{ revision: string, modules: string[], environment: string, traits: Traits, choices: Record<string, string>, files: Record<string, Entry> }} next
 */
function serializeManifest(old, { revision, modules, environment, traits, choices, files }) {
  const sorted = Object.fromEntries(Object.keys(files).sort().map((k) => [k, files[k]]));
  const { schema: _s, revision: _r, modules: _m, environment: _e, traits: _t, choices: _c, files: _f, ...rest } = old ?? {};
  return JSON.stringify({ schema: 1, revision, modules, environment, traits, choices, files: sorted, ...rest }, null, 2) + "\n";
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  const top = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (top.status !== 0) throw new Exit(1, "run the Installer from inside a git repository.");
  const repo = fs.realpathSync(top.stdout.trim());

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

  const answers = opts.answers === null ? null : parseAnswers(opts.answers);
  if (!answers && !manifest?.traits) {
    throw new Exit(
      1,
      `${manifest ? `${MANIFEST} records no traits` : "this is a first run"}, so the Installer needs the interview's answers: ` +
        "pass them as JSON on stdin with --answers -.",
    );
  }
  const traits = answers?.traits ?? validateTraits(manifest?.traits);
  const environment = environmentOf(traits);
  const modules = resolveModules(pkg, answers?.modules ?? null, manifest?.modules ?? null);
  checkRequires(pkg, modules, traits);
  const files = { ...(manifest?.files ?? {}) };
  const sources = desiredFiles(pkg, modules);
  const defs = readChoiceDefs(pkg, modules);
  const { choices, notes } = resolveChoices(defs, manifest?.choices ?? {}, answers?.choices ?? {});
  const sections = moduleSections(pkg, modules);
  const desired = sources.map((d) => ({ ...d, bytes: render(fs.readFileSync(d.source), defs, choices, sections) }));
  recordRepoOwned(repo, answers?.repoOwned ?? [], desired, files);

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

  for (const s of steps) {
    if (s.action === "write" || s.action === "replace") {
      const dest = path.join(repo, s.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, s.bytes);
    }
    if (s.action === "keep") files[s.path] = { kind: "repo-owned", module: s.module };
    else if (s.action !== "left-alone") {
      files[s.path] = { kind: "managed", module: s.module, fingerprint: fingerprint(s.bytes) };
    }
  }

  const manifestPath = path.join(repo, MANIFEST);
  const text = serializeManifest(manifest, { revision, modules, environment, traits, choices, files });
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
  for (const note of notes) console.log(note);
  for (const s of steps) console.log(`  ${s.path}: ${labels[s.action]}`);
  const suggestions = changes.flatMap((s) => s.suggestions);
  if (suggestions.length > 0) {
    console.log("\nSuggestions for Repo-owned Files (metastack left these files as they are; apply any you want):");
    for (const line of suggestions) console.log(line);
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
