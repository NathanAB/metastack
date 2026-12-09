#!/usr/bin/env node
// Upstream Skills from the Catalog: offers packs by repository trait, installs
// the chosen skills at their pinned commits with the skills CLI, marks them in
// the Manifest, and on an Update moves pins and removes dropped skills. It never
// touches a skill the maintainer installed, never overwrites one edited since it
// was installed, and never commits or stages. A run either leaves every chosen
// skill at its pin with the Catalog's content, or puts the skill folders and
// skills-lock.json back as they were.
//
//   node <skill folder>/scripts/skills.mjs offer [--answers - | --answers <file>] [--full] [--catalog <path>]
//   node <skill folder>/scripts/skills.mjs apply [--answers - | --answers <file>] [--take <skill>]... [--keep <skill>]... [--catalog <path>]
//   node <skill folder>/scripts/skills.mjs check [--catalog <path>]
//
// --answers - reads the interview's answers as one JSON object on stdin:
// { traits, skills?: { packs?, add?, drop? }, skillFolders?: "committed" | "ignored", ... }.
//
// Exit codes: 0 done, 1 error (or, for check, a Catalog entry that fails), 3 edited skills need a choice.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { takeAnswersFile } from "./answers-file.mjs";

const MANIFEST = ".metastack/manifest.json";
const LOCK = "skills-lock.json";
const FOLDERS = ["committed", "ignored"];
const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const SOURCE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/(?!\.\.?$)[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const SKILL_PATH = /^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const HASH = /^[0-9a-f]{64}$/;

/**
 * The folder each skills CLI agent reads project skills from. Every add names
 * the agents the Manifest records, so the same folders are written whichever
 * Harness runs this script.
 * @type {Record<string, string>}
 */
export const AGENT_FOLDERS = { universal: ".agents/skills", "claude-code": ".claude/skills" };
const DEFAULT_AGENTS = ["universal", "claude-code"];

/**
 * @typedef {{ ui: null | { components?: unknown, [key: string]: unknown }, language?: unknown, database?: unknown, [key: string]: unknown }} Package
 * @typedef {{ repository: { infrastructure?: unknown, [key: string]: unknown }, packages: Record<string, Package> }} Traits
 * @typedef {{ name: string, path: string, computedHash: string, why: string, userOnly?: true, suggest?: string, note?: string }} Skill   userOnly: its SKILL.md sets disable-model-invocation, so only a person starts it; note: what it does beyond the repository, shown whenever it is offered
 * @typedef {Skill} Excluded
 * @typedef {{ id: string, pack: string, source: string, revision: string, when: string, origin?: string, fallback?: string, setup?: string, skills: Skill[], excluded: Excluded[] }} Entry
 * @typedef {{ schema: 1, cli: string, packs: Record<string, { title: string, summary: string }>, sources: Entry[], declined?: { source: string, why: string }[] }} Catalog
 * @typedef {{ source?: string, ref?: string, commit?: string, skillPath?: string, computedHash?: string, [key: string]: unknown }} LockEntry
 * @typedef {{ packs?: string[], add?: string[], drop?: string[] }} SkillChoice
 * @typedef {"kept" | "clash" | "unchanged" | "install" | "move" | "remove" | "unmark"} Action
 * @typedef {{ source: string, commit: string }} Installed   what Metastack installed a skill from, as the Manifest records it
 * @typedef {{ name: string, action: Action, source?: string, revision?: string, from?: string }} Step
 * @typedef {{ steps: Step[], commands: string[][], setup: string[], marks: string[] }} Plan
 * @typedef {(cmd: string, args: string[], opts: { cwd: string }) => { status: number | null, stdout: string, output: string }} Run
 * @typedef {{ repo(source: string): Promise<{ fullName: string, defaultBranch: string } | null> | { fullName: string, defaultBranch: string } | null,
 *   aheadBy(source: string, rev: string, branch: string): Promise<number> | number }} GitHub
 */

export class Exit extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isText = (v) => typeof v === "string" && v.trim() !== "";
const isName = (/** @type {unknown} */ v) => typeof v === "string" && NAME.test(v);
const lower = (/** @type {unknown} */ v) => (typeof v === "string" ? v.trim().toLowerCase() : v);
const short = (/** @type {string} */ rev) => rev.slice(0, 7);

/**
 * Whether two skill folders hold the same files with the same bytes. The skills
 * CLI hashes only the first agent's copy, so the other copies are compared to it.
 * @param {string} a @param {string} b
 */
function sameFolder(a, b) {
  if (!fs.existsSync(a) || !fs.existsSync(b)) return fs.existsSync(a) === fs.existsSync(b);
  const [sa, sb] = [fs.statSync(a), fs.statSync(b)];
  if (sa.isDirectory() !== sb.isDirectory()) return false;
  if (!sa.isDirectory()) return fs.readFileSync(a).equals(fs.readFileSync(b));
  const [na, nb] = [fs.readdirSync(a).sort(), fs.readdirSync(b).sort()];
  return na.length === nb.length && na.every((n, i) => n === nb[i] && sameFolder(path.join(a, n), path.join(b, n)));
}
const skillCount = (/** @type {Entry[]} */ entries) => ((n) => `${n} skill${n === 1 ? "" : "s"}`)(entries.reduce((n, e) => n + e.skills.length, 0));
const packagesOf = (/** @type {Traits} */ t) => Object.values(t.packages ?? {});
const infrastructure = (/** @type {Traits} */ t) =>
  Array.isArray(t.repository?.infrastructure) ? t.repository.infrastructure.map(lower) : [];

/**
 * The trait tests a Catalog entry's `when` names. One table, so the offer, the
 * selection and validation all read the same rules.
 * @type {Record<string, { because: string, holds: (traits: Traits) => boolean }>}
 */
export const TRAITS = {
  always: { because: "every repository gets the core workflow", holds: () => true },
  ui: { because: "a package has a UI", holds: (t) => packagesOf(t).some((p) => p.ui !== null && p.ui !== undefined) },
  shadcn: { because: "a package's UI uses shadcn components", holds: (t) => packagesOf(t).some((p) => lower(p.ui?.components) === "shadcn") },
  service: {
    because: "a package has a UI or a database",
    holds: (t) => packagesOf(t).some((p) => (p.ui !== null && p.ui !== undefined) || (p.database !== null && p.database !== undefined)),
  },
  typescript: { because: "a package is written in TypeScript", holds: (t) => packagesOf(t).some((p) => lower(p.language) === "typescript") },
  terraform: { because: "the repository has Terraform", holds: (t) => infrastructure(t).includes("terraform") },
  docker: { because: "the repository builds containers with Docker", holds: (t) => infrastructure(t).includes("docker") },
  "on-request": { because: "you asked for it", holds: () => false },
};

/**
 * Checks a parsed catalog.json and returns it typed. Each error names the entry and field.
 * @param {unknown} raw @returns {Catalog}
 */
export function validateCatalog(raw) {
  const fail = (/** @type {string} */ msg) => {
    throw new Exit(1, `Metastack's skill list is invalid: ${msg}`);
  };
  if (!isObject(raw)) fail("it must be one JSON object.");
  const c = /** @type {Record<string, any>} */ (raw);
  if (c.schema !== 1) fail(`schema is ${JSON.stringify(c.schema)}; this script reads schema 1.`);
  if (!isText(c.cli) || !c.cli.startsWith("skills@")) fail('cli must name the skills CLI and its version, as "skills@1.10.1".');
  if (!isObject(c.packs) || Object.keys(c.packs).length === 0) fail("packs must name at least one pack.");
  for (const [id, p] of Object.entries(c.packs)) {
    if (!isObject(p) || !isText(p.title) || !isText(p.summary)) fail(`packs.${id} needs a title and a summary.`);
  }
  if (!Array.isArray(c.sources) || c.sources.length === 0) fail("sources must list at least one entry.");
  if (c.declined !== undefined) {
    if (!Array.isArray(c.declined)) fail("declined must be a list of { source, why }.");
    c.declined.forEach((/** @type {any} */ d, /** @type {number} */ i) => {
      if (!isObject(d) || !isText(d.source) || !isText(d.why)) fail(`declined[${i}] needs a source and a why.`);
    });
  }

  /** @type {Map<string, string>} chosen skill name -> entry id */
  const chosen = new Map();
  const ids = new Set();
  c.sources.forEach((/** @type {any} */ e, /** @type {number} */ i) => {
    if (!isObject(e)) fail(`sources[${i}] must be an object.`);
    if (!isText(e.id)) fail(`sources[${i}] needs an id.`);
    const at = `sources[${i}] ("${e.id}")`;
    if (ids.has(e.id)) fail(`${at}: the id "${e.id}" is used twice.`);
    ids.add(e.id);
    if (!Object.hasOwn(c.packs, e.pack)) fail(`${at}.pack is ${JSON.stringify(e.pack)}; the packs are ${Object.keys(c.packs).join(", ")}.`);
    if (typeof e.source !== "string" || !SOURCE.test(e.source)) fail(`${at}.source must be a GitHub owner/repo, not ${JSON.stringify(e.source)}.`);
    if (typeof e.revision !== "string" || !/^[0-9a-f]{40}$/.test(e.revision)) fail(`${at}.revision must be a full 40-character commit SHA, not ${JSON.stringify(e.revision)}.`);
    if (!Object.hasOwn(TRAITS, e.when)) fail(`${at}.when is ${JSON.stringify(e.when)}; the trait tests are ${Object.keys(TRAITS).join(", ")}.`);
    for (const key of ["origin", "fallback"]) if (e[key] !== undefined && !isText(e[key])) fail(`${at}.${key} must be text.`);
    if (!Array.isArray(e.skills) || e.skills.length === 0) fail(`${at}.skills must list at least one chosen skill.`);
    e.excluded ??= [];
    if (!Array.isArray(e.excluded)) fail(`${at}.excluded must be a list.`);
    /** @type {Set<string>} */
    const own = new Set();
    for (const list of ["skills", "excluded"]) {
      e[list].forEach((/** @type {any} */ s, /** @type {number} */ j) => {
        for (const f of ["name", "path", "computedHash", "why"]) if (!isObject(s) || !isText(s[f])) fail(`${at}.${list}[${j}] needs a ${f}.`);
        if (!isName(s.name)) fail(`${at}.${list}[${j}].name ${JSON.stringify(s.name)} must be lowercase letters, digits, ".", "_" or "-", starting with a letter or digit.`);
        if (!SKILL_PATH.test(s.path)) fail(`${at}.${list}[${j}].path ${JSON.stringify(s.path)} must be a relative path inside the repository.`);
        if (!HASH.test(s.computedHash)) fail(`${at}.${list}[${j}].computedHash must be the skills CLI's 64-hex-digit hash.`);
        if (s.note !== undefined && !isText(s.note)) fail(`${at}.${list}[${j}] (${s.name}): note must be text saying what the skill does beyond the repository.`);
        if (own.has(s.name)) fail(`${at} lists the skill ${s.name} twice.`);
        own.add(s.name);
        if (list === "skills" && (s.userOnly === true) !== isText(s.suggest)) {
          fail(`${at}.${list}[${j}] (${s.name}): a skill only a person can start needs userOnly: true and a suggest saying when to suggest it; any other skill has neither.`);
        }
        if (list === "skills") {
          const other = chosen.get(s.name);
          if (other) fail(`the skill ${s.name} is chosen in both "${other}" and "${e.id}"; a chosen name must be unique.`);
          chosen.set(s.name, e.id);
        }
      });
    }
    if (e.setup !== undefined && !e.skills.some((/** @type {Skill} */ s) => s.name === e.setup)) {
      fail(`${at}.setup is ${JSON.stringify(e.setup)}, which isn't one of its chosen skills.`);
    }
  });
  return /** @type {Catalog} */ (c);
}

/** Every name the Catalog knows, chosen or excluded, first appearance first. */
const allNames = (/** @type {Catalog} */ c) => [...new Set(c.sources.flatMap((e) => [...e.skills, ...e.excluded].map((s) => s.name)))];

/** Every name an entry would install it from, in Catalog order: an entry's chosen skills, then the excluded ones only it lists. */
function ownedNames(/** @type {Catalog} */ c) {
  const chosen = new Set(c.sources.flatMap((e) => e.skills.map((s) => s.name)));
  const excludedIn = (/** @type {string} */ n) => c.sources.filter((e) => e.excluded.some((s) => s.name === n)).length;
  return c.sources.flatMap((e) => [
    ...e.skills.map((s) => s.name),
    ...e.excluded.map((s) => s.name).filter((n) => !chosen.has(n) && excludedIn(n) === 1),
  ]);
}

/** The Catalog's record of a skill, chosen or excluded, in the entry it installs from. */
const skillOf = (/** @type {Catalog} */ c, /** @type {string} */ name) => {
  const e = entryOf(c, name);
  return /** @type {Skill} */ ([...e.skills, ...e.excluded].find((s) => s.name === name));
};

/**
 * The entry a skill name installs from: the entry that chose it, else the one
 * entry that excluded it. Undefined when the Catalog doesn't know the name.
 * @param {Catalog} c @param {string} name @returns {Entry}
 */
export function entryOf(c, name) {
  const chose = c.sources.find((e) => e.skills.some((s) => s.name === name));
  if (chose) return chose;
  const excluded = c.sources.filter((e) => e.excluded.some((s) => s.name === name));
  if (excluded.length > 1) {
    throw new Exit(1, `the skill ${name} is left out in ${excluded.map((e) => `"${e.id}"`).join(" and ")}, and chosen in none, so it's unclear which to install.`);
  }
  return excluded[0];
}

/**
 * The skills to install: entries whose trait holds, plus packs and names asked
 * for, minus names dropped. In Catalog order.
 * @param {Catalog} c @param {Traits} traits @param {SkillChoice | undefined} choice
 */
export function selectSkills(c, traits, choice) {
  const { packs = [], add = [], drop = [] } = choice ?? {};
  for (const [key, list] of Object.entries({ packs, add, drop })) {
    if (!Array.isArray(list) || list.some((n) => typeof n !== "string")) throw new Exit(1, `skills.${key} must be a list of names.`);
  }
  for (const p of packs) {
    if (!Object.hasOwn(c.packs, p)) throw new Exit(1, `there is no pack named "${p}"; the packs are ${Object.keys(c.packs).join(", ")}.`);
  }
  const names = allNames(c);
  for (const n of [...add, ...drop]) {
    if (!names.includes(n)) throw new Exit(1, `Metastack's skill list has no skill named "${n}"; it has ${names.join(", ")}.`);
  }
  const added = new Set(add);
  for (const n of added) entryOf(c, n);
  const picked = new Set(c.sources.filter((e) => TRAITS[e.when].holds(traits) || packs.includes(e.pack)).flatMap((e) => e.skills.map((s) => s.name)));
  for (const n of drop) {
    picked.delete(n);
    added.delete(n);
  }
  return ownedNames(c).filter((n) => picked.has(n) || added.has(n));
}

/** Each chosen skill and each excluded one of these entries, with its reason, once. */
const skillLines = (/** @type {Entry[]} */ entries) => [
  ...new Set(entries.flatMap((e) => [...e.skills.map((s) => `  ${s.name}: ${s.why}`), ...e.excluded.map((s) => `  left out: ${s.name}: ${s.why}`)])),
];

/** The note of each chosen skill of these entries that has one, once. */
const noteLines = (/** @type {Entry[]} */ entries) => [...new Set(entries.flatMap((e) => e.skills.filter((s) => s.note).map((s) => `  Note on ${s.name}: ${s.note}`)))];

/**
 * What the Bootstrap Skill shows the maintainer: one line per pack whose trait
 * holds, each followed by its skills' notes, then the packs available on request. `full` adds each skill and why.
 * @param {Catalog} c @param {Traits} traits @param {{ full: boolean }} opts
 */
export function offerText(c, traits, { full }) {
  const out = [];
  for (const [id, pack] of Object.entries(c.packs)) {
    const entries = c.sources.filter((e) => e.pack === id && TRAITS[e.when].holds(traits));
    if (entries.length === 0) continue;
    /** @type {Map<string, string>} source -> how the offer names it, with its origin when an entry records one */
    const named = new Map();
    for (const e of entries) if (e.origin || !named.has(lower(e.source))) named.set(lower(e.source), e.origin ? `${e.source} (origin: ${e.origin})` : e.source);
    const sources = [...named.values()].join(", ");

    const because = [...new Set(entries.map((e) => TRAITS[e.when].because))].join("; ");
    out.push(`${pack.title}: ${sources}, ${skillCount(entries)}. ${pack.summary} Offered because ${because}.`);
    if (full) out.push(...skillLines(entries));
    out.push(...noteLines(entries));
  }
  const onRequest = Object.keys(c.packs).filter((id) => c.sources.some((e) => e.pack === id && e.when === "on-request"));
  if (onRequest.length > 0) {
    const entriesOf = (/** @type {string} */ id) => c.sources.filter((e) => e.pack === id);
    const packs = onRequest.map((id) => `${id} (${c.packs[id].title}, ${skillCount(entriesOf(id))})`);
    out.push(`On request, by the id to name in skills.packs: ${packs.join(", ")}.`);
    if (full) for (const id of onRequest) out.push(...skillLines(entriesOf(id)), ...noteLines(entriesOf(id)));
  }
  return out.join("\n") + "\n";
}

/**
 * Decides every skills CLI command before any runs. On an Update, `selection`
 * comes from the recorded choice against the new Catalog, or is null to keep
 * every marked skill the Catalog still knows. A name in `force` is installed
 * again even at its pin: the maintainer chose to take Metastack's version.
 * `present` names the skills with a folder in some agent's skill folder;
 * `sources` is the Manifest's record of what Metastack installed (see ours()).
 *
 * Metastack never replaces, marks, moves or removes a skill folder it didn't
 * install: a folder with no lock entry, or a marked skill whose lock entry is no
 * longer what Metastack installed. Such a name is a clash, left alone and unmarked.
 * @param {{ catalog: Catalog, marked: string[], lock: Record<string, LockEntry>, selection: string[] | null, folders: string, agents?: string[], force?: string[], update?: boolean, present?: string[], sources?: Record<string, Installed> }} input
 * @returns {Plan}
 */
export function plan({ catalog: c, marked, lock, selection, folders, agents = DEFAULT_AGENTS, force = [], update = selection === null, present = [], sources }) {
  const mineNow = ours(c, marked, lock, sources);
  const known = new Set(ownedNames(c));
  const target = selection ?? marked.filter((n) => known.has(n));
  /** @type {Step[]} */
  const steps = [];
  /** @type {Map<string, { source: string, revision: string, names: string[] }>} */
  const groups = new Map();
  /** @type {string[]} */
  const setup = [];

  for (const name of ownedNames(c).filter((n) => target.includes(n))) {
    const e = entryOf(c, name);
    const have = lock[name];
    const mine = marked.includes(name);
    if (have && !mine) {
      steps.push({ name, action: "kept" });
      continue;
    }
    if (!have && mine && update) {
      steps.push({ name, action: "unmark" });
      continue;
    }
    if (have ? !mineNow.has(name) : present.includes(name)) {
      steps.push({ name, action: "clash" });
      continue;
    }
    if (have && lower(have.source) === lower(e.source) && (have.commit ?? have.ref) === e.revision && !force.includes(name)) {
      steps.push({ name, action: "unchanged", source: e.source, revision: e.revision });
      continue;
    }
    const from = have ? have.commit ?? have.ref : undefined;
    steps.push({ name, action: have ? "move" : "install", source: e.source, revision: e.revision, ...(from && { from }) });
    const key = `${lower(e.source)}#${e.revision}`;
    if (!groups.has(key)) groups.set(key, { source: e.source, revision: e.revision, names: [] });
    groups.get(key)?.names.push(name);
    if (!have && c.sources.some((s) => s.setup === name)) setup.push(name);
  }

  const removed = [];
  for (const name of [...marked].sort().filter((n) => !target.includes(n))) {
    if (mineNow.has(name)) {
      steps.push({ name, action: "remove" });
      removed.push(name);
    } else steps.push({ name, action: lock[name] ? "clash" : "unmark" });
  }

  const commands = removed.length > 0 ? [["remove", "-y", "--", ...removed]] : [];
  for (const g of groups.values()) {
    commands.push(["add", "-y", "-a", ...agents, "--skill", ...g.names, "--", `${g.source}#${g.revision}`]);
  }
  const marks = steps.filter((s) => ["unchanged", "install", "move"].includes(s.action)).map((s) => s.name).sort();
  return { steps, commands, setup, marks };
}

/**
 * The marked skills that are still Metastack's: each one's lock entry is the
 * source and commit the Manifest records Metastack installed it from. A Manifest
 * written before that record has only one safe answer: the lock entry is exactly
 * the source and pin of the Catalog entry that chooses the skill now. Anything
 * else may be the maintainer's, so it is left alone: leaving one of Metastack's
 * own skills behind once is better than deleting a person's skill.
 * @param {Catalog} c @param {string[]} marked @param {Record<string, LockEntry>} lock @param {Record<string, Installed> | undefined} sources
 * @returns {Set<string>}
 */
export function ours(c, marked, lock, sources) {
  return new Set(
    marked.filter((name) => {
      const have = lock[name];
      if (!have) return false;
      if (sources) {
        const rec = sources[name];
        return rec !== undefined && lower(rec.source) === lower(have.source ?? "") && rec.commit === (have.commit ?? have.ref);
      }
      const chose = c.sources.find((e) => e.skills.some((s) => s.name === name));
      return chose !== undefined && lower(chose.source) === lower(have.source ?? "") && chose.revision === (have.commit ?? have.ref);
    }),
  );
}

/** Revisions in CHANGELOG order, newest first. */
function currentRevision(/** @type {string} */ pkg) {
  const text = fs.readFileSync(path.join(pkg, "CHANGELOG.md"), "utf8");
  const m = /^## (.+)$/m.exec(text);
  if (!m) throw new Exit(1, `${pkg}/CHANGELOG.md has no "## <revision>" heading.`);
  return m[1].trim();
}

/** @param {string} file @param {string} label */
function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Exit(1, `${label} is not valid JSON: ${/** @type {Error} */ (e).message}`);
  }
}

/** @param {string} repo @returns {Record<string, LockEntry>} */
export function readLock(repo) {
  const file = path.join(repo, LOCK);
  if (!fs.existsSync(file)) return {};
  const lock = readJson(file, LOCK);
  return isObject(lock?.skills) ? lock.skills : {};
}

/** @param {unknown} traits @returns {Traits} */
function checkTraits(traits) {
  if (!isObject(traits) || !isObject(traits.packages) || Object.keys(traits.packages).length === 0) {
    throw new Exit(1, "traits must be an object with repository and at least one package.");
  }
  return /** @type {Traits} */ (traits);
}

/**
 * The Manifest, or null before the first Installer run. Shared with install.mjs.
 * @param {string} repo @returns {any}
 */
export function readManifest(repo) {
  const file = path.join(repo, MANIFEST);
  if (!fs.existsSync(file)) return null;
  const m = readJson(file, MANIFEST);
  if (m?.schema !== 1) throw new Exit(1, `${MANIFEST} has schema ${JSON.stringify(m?.schema)}; this install script reads schema 1.`);
  return m;
}

/** The maintainer's changes to the recommended skills, each list present. @returns {Required<SkillChoice>} */
function choiceOf(/** @type {unknown} */ raw) {
  const c = /** @type {SkillChoice} */ (raw ?? {});
  return { packs: c.packs ?? [], add: c.add ?? [], drop: c.drop ?? [] };
}

/**
 * The choice the Manifest recorded, minus any pack or skill this Catalog no
 * longer has, with a note for each one forgotten.
 * @param {Catalog} c @param {unknown} recorded
 */
export function recordedChoice(c, recorded) {
  const { packs, add, drop } = choiceOf(recorded);
  const names = new Set(allNames(c));
  /** @type {string[]} */
  const notes = [];
  const keep = (/** @type {string[]} */ list, /** @type {(n: string) => boolean} */ has) =>
    list.filter((n) => has(n) || (notes.push(`  ${n}: no longer in Metastack's skill list, so your choice about it is dropped`), false));
  const choice = { packs: keep(packs, (p) => Object.hasOwn(c.packs, p)), add: keep(add, (n) => names.has(n)), drop: keep(drop, (n) => names.has(n)) };
  return { choice, notes };
}

/** @type {Record<Action, (s: Step) => string>} */
const LABELS = {
  install: (s) => `installed at ${short(s.revision ?? "")}`,
  move: (s) =>
    s.from === s.revision ? `installed again at ${short(s.revision ?? "")}, replacing your edits` : `moved from ${short(s.from ?? "")} to ${short(s.revision ?? "")}`,
  unchanged: (s) => `unchanged at ${short(s.revision ?? "")}`,
  remove: () => "removed: no longer chosen",
  kept: () => "kept as yours, so Metastack leaves it alone",
  clash: () => "left alone: a skill folder of this name is already here, and Metastack didn't install it, so it isn't marked",
  unmark: () => "unmarked: you removed it, so Metastack no longer tracks it",
};

/**
 * The Manifest's `skills` key, checked: each installed name is a skill name,
 * and each agent is one this script knows.
 * @param {unknown} raw
 */
function recordedSkills(raw) {
  const r = isObject(raw) ? raw : {};
  const installed = r.installed ?? [];
  if (!Array.isArray(installed)) throw new Exit(1, `${MANIFEST}: skills.installed must list the skills Metastack installed.`);
  for (const name of installed) {
    if (!isName(name)) throw new Exit(1, `${MANIFEST}: skills.installed lists ${JSON.stringify(name)}, which isn't a skill name. Fix or remove it, then run this again.`);
  }
  const agents = r.agents ?? DEFAULT_AGENTS;
  if (!Array.isArray(agents) || agents.length === 0 || agents.some((a) => !Object.hasOwn(AGENT_FOLDERS, a))) {
    throw new Exit(1, `${MANIFEST}: skills.agents must list agents from ${Object.keys(AGENT_FOLDERS).join(", ")}.`);
  }
  const sources = r.sources;
  if (sources !== undefined) {
    const valid = isObject(sources) && Object.values(sources).every((v) => isObject(v) && typeof v.source === "string" && typeof v.commit === "string");
    if (!valid) throw new Exit(1, `${MANIFEST}: skills.sources must map each skill Metastack installed to { "source", "commit" }.`);
  }
  return {
    folders: r.folders,
    agents: /** @type {string[]} */ (agents),
    choice: r.choice,
    installed: /** @type {string[]} */ (installed),
    sources: /** @type {Record<string, Installed> | undefined} */ (sources),
  };
}

/**
 * The skills CLI's own status for each project skill: "modified" when the
 * folder no longer matches the lock's computedHash.
 * @param {Run} run @param {string} cli @param {string} repo
 * @returns {Map<string, { status: string, path: string }>}
 */
function cliStatus(run, cli, repo) {
  const r = run("npx", ["-y", cli, "list", "--json"], { cwd: repo });
  let list;
  try {
    list = JSON.parse(r.stdout);
  } catch {}
  if (r.status !== 0 || !Array.isArray(list)) throw new Exit(1, `npx -y ${cli} list --json failed.\n${r.output.trim()}`);
  return new Map(list.filter((s) => s.scope === "project").map((s) => [s.name, { status: s.status, path: s.path }]));
}

/**
 * Refuses a destination that resolves, through a symlink anywhere on its path,
 * to a place outside the repository. Runs before the destination is read or written.
 * Shared with install.mjs.
 * @param {string} repo realpath of the repository @param {string} rel posix path inside it
 */
export function assertInside(repo, rel) {
  let p = path.join(repo, rel);
  while (!fs.lstatSync(p, { throwIfNoEntry: false })) p = path.dirname(p);
  let real = null;
  try {
    real = fs.realpathSync(p);
  } catch {} // a broken symlink
  if (real !== repo && !real?.startsWith(repo + path.sep)) {
    throw new Exit(
      1,
      `${rel} resolves to ${real ?? "a broken symlink"}, outside the repository ${repo}.\n` +
        "Metastack writes only inside the repository. Replace the symlink with a real folder or file, then run again.",
    );
  }
}

/**
 * Copies these repository paths aside, so a failed run can put them back.
 * @param {string} repo @param {string[]} rels
 */
function snapshot(repo, rels) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metastack-skills-"));
  const saved = rels.map((rel) => {
    const from = path.join(repo, rel);
    const exists = fs.existsSync(from);
    if (exists) fs.cpSync(from, path.join(dir, rel), { recursive: true, verbatimSymlinks: true });
    return { rel, exists };
  });
  return { dir, saved };
}

/** @param {string} repo @param {ReturnType<typeof snapshot>} snap */
function restore(repo, snap) {
  for (const { rel, exists } of snap.saved) {
    const to = path.join(repo, rel);
    fs.rmSync(to, { recursive: true, force: true });
    if (exists) fs.cpSync(path.join(snap.dir, rel), to, { recursive: true, verbatimSymlinks: true });
  }
}

/**
 * Installs and removes Upstream Skills in `repo` and records the marks in the
 * Manifest. `answers` is null on an Update. `take` and `keep` resolve skills
 * edited since Metastack installed them. Returns the lines to print.
 * @param {{ repo: string, pkg: string, catalog: unknown, answers: Record<string, any> | null, run: Run, take?: string[], keep?: string[] }} input
 */
export function apply({ repo, pkg, catalog: raw, answers, run, take = [], keep = [] }) {
  const manifest = readManifest(repo);
  const revision = currentRevision(pkg);
  if (!manifest) throw new Exit(1, `${MANIFEST} is missing: run the install script first, then this script.`);
  if (manifest.revision !== revision) {
    throw new Exit(1, `${MANIFEST} records Metastack ${manifest.revision}, but this copy is ${revision}: run the install script first, then this script.`);
  }
  const c = validateCatalog(raw);
  const recorded = recordedSkills(manifest.skills);
  const folders = answers?.skillFolders ?? recorded.folders;
  if (!FOLDERS.includes(folders)) {
    throw new Exit(1, `skillFolders is ${JSON.stringify(folders ?? null)}; pass "committed" or "ignored" in the answers.`);
  }
  const { agents, installed } = recorded;
  const copies = (/** @type {string} */ name) => agents.map((a) => `${AGENT_FOLDERS[a]}/${name}`);
  const { choice, notes } = answers ? { choice: choiceOf(answers.skills), notes: [] } : recordedChoice(c, recorded.choice);
  const selection = selectSkills(c, checkTraits(answers?.traits ?? manifest.traits), choice);
  const lock = readLock(repo);

  for (const rel of [LOCK, ...agents.map((a) => AGENT_FOLDERS[a]), ...[...installed, ...selection].flatMap(copies)]) assertInside(repo, rel);

  const mine = [...ours(c, installed, lock, recorded.sources)];
  const status = mine.length > 0 ? cliStatus(run, c.cli, repo) : new Map();
  const edited = mine
    .map((name) => {
      const [first, ...others] = copies(name);
      // A skill whose SKILL.md lost its front matter is "missing" to the CLI, or not listed, though its
      // folder is there: that is an edit too. With one linked copy, nothing else would catch it.
      const listed = status.get(name);
      const unread = (!listed || listed.status === "missing") && fs.existsSync(path.join(repo, first));
      if (listed?.status === "modified" || unread) return { name, where: [first] };
      return { name, where: others.filter((rel) => !sameFolder(path.join(repo, rel), path.join(repo, first))) };
    })
    .filter((e) => e.where.length > 0);
  for (const n of [...take, ...keep]) {
    if (!edited.some((e) => e.name === n)) throw new Exit(1, `${n} has no edits to resolve, so --take/--keep doesn't apply to it. Check the name.`);
    if (take.includes(n) && keep.includes(n)) throw new Exit(1, `${n} is named in both --take and --keep; choose one.`);
  }
  const conflicts = edited.filter((e) => !take.includes(e.name) && !keep.includes(e.name));
  if (conflicts.length > 0) {
    throw new Exit(
      3,
      [
        "Nothing was changed. These skills were edited since Metastack installed them:",
        ...conflicts.map((e) => `  ${e.name}: ${e.where.join(", ")}`),
        "For each skill, run this script again with one of:",
        ...conflicts.flatMap((e) => [
          `  --take ${e.name}   take Metastack's version at its pin; your edits are lost`,
          `  --keep ${e.name}   keep yours; it becomes your skill and later Updates leave it alone`,
        ]),
      ].join("\n"),
    );
  }

  const marked = installed.filter((n) => !keep.includes(n));
  const present = selection.filter((n) => copies(n).some((rel) => fs.lstatSync(path.join(repo, rel), { throwIfNoEntry: false })));
  const p = plan({ catalog: c, marked, lock, selection, folders, agents, force: take, update: !answers, present, sources: recorded.sources });

  const saved = snapshot(repo, [LOCK, ...agents.map((a) => AGENT_FOLDERS[a])]);
  // Metastack's own skill folder, installed by `npx skills add` before this step, is ignored with the rest.
  const SELF = "metastack";
  /** @type {string[]} the .gitignore lines ignored skill folders still need */
  let ignoreLines = [];
  try {
    for (const args of p.commands) {
      const r = run("npx", ["-y", c.cli, ...args], { cwd: repo });
      if (r.status !== 0) throw new Exit(1, `npx -y ${c.cli} ${args.join(" ")} failed.\n${r.output.trim()}`);
    }
    const changed = p.steps.filter((s) => s.action === "install" || s.action === "move");
    const after = readLock(repo);
    const now = changed.length > 0 ? cliStatus(run, c.cli, repo) : new Map();
    const wrong = changed.flatMap((s) => {
      const got = after[s.name];
      const want = skillOf(c, s.name);
      const at = got?.commit ?? got?.ref;
      const [first, ...others] = copies(s.name);
      return [
        ...(at === s.revision ? [] : [`${s.name}: ${LOCK} shows ${at ? short(at) : "nothing"}, not ${short(s.revision ?? "")}`]),
        ...(got?.skillPath === `${want.path}/SKILL.md` ? [] : [`${s.name}: installed from ${got?.skillPath ?? "nowhere"}, not ${want.path}/SKILL.md`]),
        ...(got?.computedHash === want.computedHash ? [] : [`${s.name}: its content at ${short(s.revision ?? "")} isn't what Metastack's skill list reviewed`]),
        ...(now.get(s.name)?.status === "tracked" ? [] : [`${s.name}: ${first} doesn't match ${LOCK}`]),
        ...others.filter((rel) => !sameFolder(path.join(repo, rel), path.join(repo, first))).map((rel) => `${s.name}: ${rel} differs from ${first}`),
      ];
    });
    if (wrong.length > 0) throw new Exit(1, `the skills CLI didn't leave these skills as Metastack's skill list pins them:\n${wrong.map((l) => `  ${l}`).join("\n")}`);
    if (folders === "ignored") {
      ignoreLines = [...p.marks, SELF].flatMap(copies).filter((rel) => spawnSync("git", ["check-ignore", "-q", "--", rel], { cwd: repo }).status !== 0).map((r) => `/${r}`);
    }
  } catch (e) {
    restore(repo, saved);
    if (!(e instanceof Exit)) throw e;
    throw new Exit(e.code, `${e.message}\nThe skill folders and ${LOCK} are back as they were, and ${MANIFEST} is unchanged.`);
  } finally {
    fs.rmSync(saved.dir, { recursive: true, force: true });
  }

  // Ignored skill folders get their .gitignore lines here, so nothing is left for the agent to add.
  // A folder Metastack gives up loses the lines it added, so git sees the maintainer's own skill of that name.
  const givenUp = new Set(installed.filter((n) => !p.marks.includes(n)).flatMap(copies).map((r) => `/${r}`));
  const gitignore = path.join(repo, ".gitignore");
  const had = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, "utf8") : "";
  const kept = had.split("\n").filter((l) => !givenUp.has(l)).join("\n");
  const updated = ignoreLines.length > 0 ? `${kept}${kept && !kept.endsWith("\n") ? "\n" : ""}${ignoreLines.join("\n")}\n` : kept;
  if (updated !== had) fs.writeFileSync(gitignore, updated);

  const after = readLock(repo);
  /** @type {Record<string, Installed>} */
  const sources = Object.fromEntries(p.marks.map((n) => [n, { source: after[n].source ?? "", commit: after[n].commit ?? after[n].ref ?? "" }]));
  const next = { ...manifest, skills: { folders, agents, choice, installed: p.marks, sources } };
  const file = path.join(repo, MANIFEST);
  const text = JSON.stringify(next, null, 2) + "\n";
  if (fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text);

  const lines = ["Skills:", ...notes];
  for (const s of p.steps) lines.push(`  ${s.name}: ${LABELS[s.action](s)}`);
  for (const n of keep) if (!p.steps.some((s) => s.name === n)) lines.push(`  ${n}: ${LABELS.kept({ name: n, action: "kept" })}`);
  if (p.steps.length === 0 && keep.length === 0) lines.push("  none chosen");
  if (ignoreLines.length > 0) lines.push(`Added ${ignoreLines.length} lines to .gitignore, one per ignored skill folder.`);
  if (p.setup.length > 0) lines.push(`Run these setup skills now: ${p.setup.join(", ")}`);
  lines.push("Done: the skills step finished.");
  return lines;
}

/**
 * Checks each Catalog entry upstream. Fails on a removed or renamed repository,
 * or on a skill the skills CLI can't install at its pin from its path with the
 * computedHash the Catalog reviewed.
 * @param {Catalog} c @param {GitHub} gh
 * @param {(e: Entry) => { status: number | null, output: string, lock: Record<string, LockEntry>, skillMd?: Record<string, string> }} install
 *   installs every skill the entry names into a throwaway repository with the skills CLI
 */
export async function check(c, gh, install) {
  // Every GitHub read comes first: each install blocks for a while, and GitHub closes connections left idle that long.
  const upstream = [];
  for (const e of c.sources) {
    const repo = await gh.repo(e.source);
    const same = repo !== null && lower(repo.fullName) === lower(e.source);
    upstream.push({ repo, same, ahead: same ? await gh.aheadBy(e.source, e.revision, repo.defaultBranch) : 0 });
  }
  const lines = [];
  let failed = false;
  for (const [i, e] of c.sources.entries()) {
    const problems = [];
    let note = "";
    const { repo, same, ahead } = upstream[i];
    if (!repo) problems.push(`removed: ${e.source} no longer exists`);
    else if (!same) problems.push(`renamed to ${repo.fullName}; fix catalog.json`);
    else {
      const r = install(e);
      if (r.status !== 0) problems.push(`the skills CLI couldn't install from ${e.source}#${e.revision}: ${r.output.trim().split("\n").at(-1)}`);
      else {
        for (const s of [...e.skills, ...e.excluded]) {
          const got = r.lock[s.name];
          if (!got) problems.push(`skill ${s.name} not found at its pin`);
          else if (got.skillPath !== `${s.path}/SKILL.md`) problems.push(`skill ${s.name} is at ${got.skillPath}, not ${s.path}/SKILL.md`);
          else if (got.computedHash !== s.computedHash) problems.push(`skill ${s.name} has computedHash ${got.computedHash} at its pin, not the reviewed one; review it, then record that hash`);
          else if (e.skills.includes(s) && r.skillMd?.[s.name] !== undefined && userOnlyIn(r.skillMd[s.name]) !== (s.userOnly === true)) {
            problems.push(`skill ${s.name} ${userOnlyIn(r.skillMd[s.name]) ? "is" : "isn't"} user-only at its pin (disable-model-invocation), but catalog.json says it ${s.userOnly ? "is" : "isn't"}; fix userOnly and suggest`);
          }
        }
      }
      note = ahead > 0 ? `moved ahead by ${ahead} commits on ${repo.defaultBranch}` : `at the tip of ${repo.defaultBranch}`;
    }
    if (problems.length > 0) failed = true;
    for (const p of problems) lines.push(`FAIL ${e.id}: ${p}`);
    if (problems.length === 0) lines.push(`ok   ${e.id}: ${note}`);
  }
  return { lines, failed };
}

/** Whether a SKILL.md's frontmatter keeps the skill from the agent, so only a person can start it. */
export const userOnlyIn = (/** @type {string} */ skillMd) => /^disable-model-invocation:\s*true\s*$/m.test(skillMd.split(/^---\s*$/m)[1] ?? "");

/** Installs every skill an entry names, chosen or left out, into a throwaway repository and returns its lock. */
function throwawayInstall(/** @type {string} */ cli) {
  return (/** @type {Entry} */ e) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metastack-check-"));
    try {
      spawnSync("git", ["init", "-q"], { cwd: dir });
      const names = [...e.skills, ...e.excluded].map((s) => s.name);
      const r = runCommand("npx", ["-y", cli, "add", "-y", "--copy", "-a", "universal", "--skill", ...names, "--", `${e.source}#${e.revision}`], { cwd: dir });
      const skillMd = Object.fromEntries(
        names.flatMap((n) => {
          const f = path.join(dir, ".agents", "skills", n, "SKILL.md");
          return fs.existsSync(f) ? [[n, fs.readFileSync(f, "utf8")]] : [];
        }),
      );
      return { status: r.status, output: r.output, lock: readLock(dir), skillMd };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** The GitHub API reads `check` makes: whether a source still exists under its name, and how far its branch moved. */
function liveGitHub() {
  /** @type {Record<string, string>} */
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "metastack-catalog-check" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const get = async (/** @type {string} */ url) => {
    const r = await fetch(url, { headers });
    if (r.status === 404) return null;
    if (!r.ok) throw new Exit(1, `GET ${url} answered ${r.status} ${r.statusText}.`);
    return r;
  };
  const api = (/** @type {string} */ p) => `https://api.github.com/repos/${p}`;
  return /** @type {GitHub} */ ({
    repo: async (s) => {
      const r = await get(api(s));
      if (!r) return null;
      const j = await r.json();
      return { fullName: j.full_name, defaultBranch: j.default_branch };
    },
    aheadBy: async (s, rev, branch) => {
      const r = await get(api(`${s}/compare/${rev}...${encodeURIComponent(branch)}`));
      return r ? (await r.json()).ahead_by : 0;
    },
  });
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const usage = "usage: skills.mjs offer|apply|check [--answers - | --answers <file>] [--full] [--take <skill>]... [--keep <skill>]... [--catalog <path>]";
  const [command, ...rest] = argv;
  if (!["offer", "apply", "check"].includes(command)) throw new Exit(1, usage);
  /** @type {{ command: string, answers: string | null, answersFile: string | null, full: boolean, catalog: string | null, take: string[], keep: string[] }} */
  const opts = { command, answers: null, answersFile: null, full: false, catalog: null, take: [], keep: [] };
  for (let i = 0; i < rest.length; i++) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (flag === "--full" && command === "offer") opts.full = true;
    else if (flag === "--answers" && value === "-" && command !== "check") (opts.answers = fs.readFileSync(0, "utf8")), i++;
    else if (flag === "--answers" && value && command !== "check") (opts.answersFile = value), i++;
    else if (flag === "--catalog" && value) (opts.catalog = value), i++;
    else if ((flag === "--take" || flag === "--keep") && value && command === "apply") opts[flag === "--take" ? "take" : "keep"].push(value), i++;
    else throw new Exit(1, `${usage}  (got ${JSON.stringify(flag)})`);
  }
  return opts;
}

/** @type {Run} */
function runCommand(cmd, args, { cwd }) {
  // A download prints nothing while it runs, and an agent told that a silent command is blocked stopped one
  // partway, leaving skills installed that nothing recorded. Say so first, on stderr, apart from the result.
  if (cmd === "npx") process.stderr.write(`metastack: running the skills CLI (${args.find((a) => /^(add|remove|update)$/.test(a)) ?? "skills"} ${args.at(-1)}). This can take a minute or more with no output; let it finish.\n`);
  // DO_NOT_TRACK: the skills CLI otherwise reports each add's source and skill names to skills.sh.
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, CI: "1", DO_NOT_TRACK: "1" } });
  return { status: r.status, stdout: r.stdout ?? "", output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error ? r.error.message : "") };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const catalogFile = opts.catalog ? path.resolve(opts.catalog) : path.join(pkg, "catalog.json");
  const raw = readJson(catalogFile, catalogFile);

  if (opts.command === "check") {
    const c = validateCatalog(raw);
    const r = await check(c, liveGitHub(), throwawayInstall(c.cli));
    console.log(r.lines.join("\n"));
    return r.failed ? 1 : 0;
  }

  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) throw new Exit(1, "run this from inside a git repository.");
  const repo = fs.realpathSync(top.stdout.trim());
  if (opts.answersFile !== null) opts.answers = takeAnswersFile(repo, opts.answersFile, (m) => new Exit(1, m));
  let answers = null;
  if (opts.answers !== null) {
    try {
      answers = JSON.parse(opts.answers);
    } catch (e) {
      throw new Exit(1, `--answers isn't valid JSON: ${/** @type {Error} */ (e).message}`);
    }
    if (!isObject(answers)) throw new Exit(1, "--answers must be one JSON object.");
  }

  if (opts.command === "offer") {
    const traits = answers?.traits ?? readManifest(repo)?.traits;
    if (!traits) throw new Exit(1, "no traits to offer from: pass the interview's answers with --answers -, or run the install script first.");
    process.stdout.write(offerText(validateCatalog(raw), checkTraits(traits), { full: opts.full }));
    return 0;
  }
  console.log(apply({ repo, pkg, catalog: raw, answers, run: runCommand, take: opts.take, keep: opts.keep }).join("\n"));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    console.error(`metastack: ${e.message}`);
    process.exitCode = e.code;
  }
}
