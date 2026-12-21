#!/usr/bin/env node
// Upstream Skills from the Catalog, for the whole machine: offers the packs,
// installs the chosen skills at their pinned commits into the Skill Store with
// the skills CLI, links each one into every Harness's machine-wide skill
// folder, and records it in the Machine Record. A later run moves pins and
// removes dropped skills.
//
// The Skill Store is Metastack's alone, so a run brings it to the selection
// whatever it held: a run either leaves every chosen skill there at its pin
// with the Catalog's content, or puts the store back as it was. It never
// overwrites a skill edited since it was installed without being told to.
// In a Harness's skill folder only a link into the Skill Store is Metastack's.
// Anything else of the same name is the maintainer's own skill, and is never
// replaced or removed.
//
//   node <skill folder>/scripts/skills.mjs offer [--full] [--packs a,b] [--add x] [--drop y] [--catalog <path>]
//   node <skill folder>/scripts/skills.mjs apply [--packs a,b] [--add x] [--drop y] [--take <skill>]... [--keep <skill>]... [--catalog <path>]
//   node <skill folder>/scripts/skills.mjs check [--catalog <path>]
//
// --packs, --add and --drop together are the whole choice: a run that passes
// any of them replaces the recorded choice, and a run that passes none uses it.
//
// Exit codes: 0 done, 1 error (or, for check, a Catalog entry that fails), 3 edited skills need a choice.

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Exit, SELF, copiedSkillFolders, machinePaths, presentHarnesses, readMachineRecord, samePath, writeMachineRecord } from "./layout.mjs";

const MANIFEST = ".metastack/manifest.json";
const LOCK = "skills-lock.json";
/** Where the skills CLI puts the universal agent's skills, inside the folder it runs in. */
const SKILLS = ".agents/skills";
const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const SOURCE = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/(?!\.\.?$)[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const SKILL_PATH = /^(?!(?:.*\/)?\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const HASH = /^[0-9a-f]{64}$/;

/**
 * @typedef {{ ui: null | { components?: unknown, [key: string]: unknown }, language?: unknown, database?: unknown, [key: string]: unknown }} Package
 * @typedef {{ repository: { infrastructure?: unknown, [key: string]: unknown }, packages: Record<string, Package> }} Traits
 * @typedef {{ name: string, path: string, computedHash: string, why: string, userOnly?: true, suggest?: string, note?: string }} Skill   userOnly: its SKILL.md sets disable-model-invocation, so only a person starts it; note: what it does beyond the repository, shown whenever it is offered
 * @typedef {Skill} Excluded
 * @typedef {{ id: string, pack: string, source: string, revision: string, when: string, origin?: string, fallback?: string, setup?: string, skills: Skill[], excluded: Excluded[] }} Entry
 * @typedef {{ schema: 1, cli: string, packs: Record<string, { title: string, summary: string }>, sources: Entry[], declined?: { source: string, why: string }[] }} Catalog
 * @typedef {{ source?: string, ref?: string, commit?: string, skillPath?: string, computedHash?: string, [key: string]: unknown }} LockEntry
 * @typedef {{ packs?: string[], add?: string[], drop?: string[] }} SkillChoice
 * @typedef {"unchanged" | "install" | "move" | "remove"} Action
 * @typedef {{ source: string, commit: string }} Installed   what Metastack installed a skill from, as the Machine Record keeps it
 * @typedef {{ choice: Required<SkillChoice>, installed: string[], sources: Record<string, Installed>, links: Record<string, string[]> }} SkillsRecord   the Machine Record's `skills` key; `links` maps each Harness skill folder to the names linked there
 * @typedef {{ name: string, action: Action, source?: string, revision?: string, from?: string }} Step
 * @typedef {{ steps: Step[], commands: string[][], setup: string[], marks: string[] }} Plan
 * @typedef {(cmd: string, args: string[], opts: { cwd: string }) => { status: number | null, stdout: string, output: string }} Run
 * @typedef {{ repo(source: string): Promise<{ fullName: string, defaultBranch: string } | null> | { fullName: string, defaultBranch: string } | null,
 *   aheadBy(source: string, rev: string, branch: string): Promise<number> | number }} GitHub
 */

export { Exit };

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @param {unknown} v @returns {v is string} */
const isText = (v) => typeof v === "string" && v.trim() !== "";
const isName = (/** @type {unknown} */ v) => typeof v === "string" && NAME.test(v);
const lower = (/** @type {unknown} */ v) => (typeof v === "string" ? v.trim().toLowerCase() : v);
const short = (/** @type {string} */ rev) => rev.slice(0, 7);

const count = (/** @type {number} */ n) => `${n} skill${n === 1 ? "" : "s"}`;
const skillCount = (/** @type {Entry[]} */ entries) => count(entries.reduce((n, e) => n + e.skills.length, 0));
const packagesOf = (/** @type {Traits} */ t) => Object.values(t.packages ?? {});
const infrastructure = (/** @type {Traits} */ t) =>
  Array.isArray(t.repository?.infrastructure) ? t.repository.infrastructure.map(lower) : [];
/** A path as a person writes it: under the home folder, with `~`. */
const tilde = (/** @type {string} */ p, /** @type {string} */ home) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

/**
 * The trait a Catalog entry's `when` names: `fits` is how the offer says which
 * repositories its skills are for, and `holds` tests one repository's traits.
 * The machine gets every entry but the on-request ones, whatever its
 * repositories hold, so `holds` decides only what the workflow guide says.
 * @type {Record<string, { fits: string, holds: (traits: Traits) => boolean }>}
 */
export const TRAITS = {
  always: { fits: "every repository", holds: () => true },
  ui: { fits: "repositories with a UI", holds: (t) => packagesOf(t).some((p) => p.ui !== null && p.ui !== undefined) },
  shadcn: { fits: "repositories whose UI uses shadcn components", holds: (t) => packagesOf(t).some((p) => lower(p.ui?.components) === "shadcn") },
  service: {
    fits: "repositories with a UI or a database",
    holds: (t) => packagesOf(t).some((p) => (p.ui !== null && p.ui !== undefined) || (p.database !== null && p.database !== undefined)),
  },
  typescript: { fits: "repositories written in TypeScript", holds: (t) => packagesOf(t).some((p) => lower(p.language) === "typescript") },
  terraform: { fits: "repositories with Terraform", holds: (t) => infrastructure(t).includes("terraform") },
  docker: { fits: "repositories that build containers with Docker", holds: (t) => infrastructure(t).includes("docker") },
  "on-request": { fits: "any repository, once you ask for it", holds: () => false },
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
 * The skills this machine gets: every entry that isn't on request, plus the
 * packs and names asked for, minus the names dropped. In Catalog order. One
 * repository's traits play no part: the skills are installed once for all of them.
 * @param {Catalog} c @param {SkillChoice | null} [choice]
 * @returns {string[]}
 */
export function selectSkills(c, choice) {
  const { packs, add, drop } = choiceOf(choice);
  for (const p of packs) {
    if (!Object.hasOwn(c.packs, p)) throw new Exit(1, `there is no pack named "${p}"; the packs are ${Object.keys(c.packs).join(", ")}.`);
  }
  const names = allNames(c);
  for (const n of [...add, ...drop]) {
    if (!names.includes(n)) throw new Exit(1, `Metastack's skill list has no skill named "${n}"; it has ${names.join(", ")}.`);
  }
  const added = new Set(add);
  for (const n of added) entryOf(c, n);
  const picked = new Set(c.sources.filter((e) => e.when !== "on-request" || packs.includes(e.pack)).flatMap((e) => e.skills.map((s) => s.name)));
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
 * What the maintainer is shown before the skills are installed: one line per
 * pack the machine gets, saying which repositories it fits, each followed by
 * its skills' notes, then the packs available on request and the total.
 * `full` adds each skill and why.
 * @param {Catalog} c @param {{ full?: boolean, choice?: SkillChoice | null }} [opts]
 */
export function offerText(c, { full = false, choice } = {}) {
  const selection = selectSkills(c, choice);
  const { packs, add, drop } = choiceOf(choice);
  const wanted = (/** @type {Entry} */ e) => e.when !== "on-request" || packs.includes(e.pack);
  const out = [];
  for (const [id, pack] of Object.entries(c.packs)) {
    const entries = c.sources.filter((e) => e.pack === id && wanted(e));
    if (entries.length === 0) continue;
    /** @type {Map<string, string>} source -> how the offer names it, with its origin when an entry records one */
    const named = new Map();
    for (const e of entries) if (e.origin || !named.has(lower(e.source))) named.set(lower(e.source), e.origin ? `${e.source} (origin: ${e.origin})` : e.source);
    const sources = [...named.values()].join(", ");

    const fits = [...new Set(entries.map((e) => TRAITS[e.when].fits))].join("; ");
    out.push(`${pack.title}: ${sources}, ${skillCount(entries)}. ${pack.summary} Fits ${fits}.`);
    if (full) out.push(...skillLines(entries));
    out.push(...noteLines(entries));
  }
  const entriesOf = (/** @type {string} */ id) => c.sources.filter((e) => e.pack === id && !wanted(e));
  const onRequest = Object.keys(c.packs).filter((id) => entriesOf(id).length > 0);
  if (onRequest.length > 0) {
    out.push(`On request, by the name to pass with --packs: ${onRequest.map((id) => `${id} (${c.packs[id].title}, ${skillCount(entriesOf(id))})`).join(", ")}.`);
    if (full) for (const id of onRequest) out.push(...skillLines(entriesOf(id)), ...noteLines(entriesOf(id)));
  }
  const changes = [add.length > 0 && `added: ${add.join(", ")}`, drop.length > 0 && `dropped: ${drop.join(", ")}`].filter(Boolean).join("; ");
  out.push(`In all: ${count(selection.length)}${changes ? ` (${changes})` : ""}, installed once for every repository on this machine.`);
  return out.join("\n") + "\n";
}

/**
 * Decides every skills CLI command before any runs: what brings the Skill
 * Store to `selection`. `marked` names the skills the Machine Record lists and
 * `lock` is the store's lockfile. A lock entry the record doesn't list was
 * left by a run that never finished, so it counts as absent: the skill is
 * installed again and checked like a new one. A name in `force` is installed
 * again even at its pin.
 * @param {{ catalog: Catalog, marked: string[], lock: Record<string, LockEntry>, selection: string[], force?: string[] }} input
 * @returns {Plan}
 */
export function plan({ catalog: c, marked, lock, selection, force = [] }) {
  /** @type {Step[]} */
  const steps = [];
  /** @type {Map<string, { source: string, revision: string, names: string[] }>} */
  const groups = new Map();
  /** @type {string[]} */
  const setup = [];

  for (const name of ownedNames(c).filter((n) => selection.includes(n))) {
    const e = entryOf(c, name);
    const have = marked.includes(name) ? lock[name] : undefined;
    const from = have?.commit ?? have?.ref;
    if (have && lower(have.source) === lower(e.source) && from === e.revision && !force.includes(name)) {
      steps.push({ name, action: "unchanged", source: e.source, revision: e.revision });
      continue;
    }
    steps.push({ name, action: have ? "move" : "install", source: e.source, revision: e.revision, ...(from && { from }) });
    const key = `${lower(e.source)}#${e.revision}`;
    if (!groups.has(key)) groups.set(key, { source: e.source, revision: e.revision, names: [] });
    groups.get(key)?.names.push(name);
    if (!have && c.sources.some((s) => s.setup === name)) setup.push(name);
  }

  const removed = [...new Set([...marked, ...Object.keys(lock)])].sort().filter((n) => !selection.includes(n));
  for (const name of removed) steps.push({ name, action: "remove" });
  // The CLI can only remove what its lockfile lists; a recorded name it has already lost just leaves the record.
  const listed = removed.filter((n) => lock[n]);

  const commands = listed.length > 0 ? [["remove", "-y", "--", ...listed]] : [];
  for (const g of groups.values()) {
    commands.push(["add", "-y", "-a", "universal", "--skill", ...g.names, "--", `${g.source}#${g.revision}`]);
  }
  const marks = steps.filter((s) => s.action !== "remove").map((s) => s.name).sort();
  return { steps, commands, setup, marks };
}

/** @param {string} file @param {string} label */
function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Exit(1, `${label} is not valid JSON: ${/** @type {Error} */ (e).message}`);
  }
}

/** @param {string} dir the folder the skills CLI ran in @returns {Record<string, LockEntry>} */
export function readLock(dir) {
  const file = path.join(dir, LOCK);
  if (!fs.existsSync(file)) return {};
  const lock = readJson(file, file);
  return isObject(lock?.skills) ? lock.skills : {};
}

/**
 * The maintainer's changes to the recommended skills, each list present. An
 * unknown key is refused, so nothing passed here by mistake is read as "no changes".
 * @param {unknown} raw @returns {Required<SkillChoice>}
 */
function choiceOf(raw) {
  if (raw !== undefined && raw !== null && !isObject(raw)) throw new Exit(1, "the skills choice must be an object with packs, add and drop.");
  const c = /** @type {Record<string, unknown>} */ (raw ?? {});
  for (const key of Object.keys(c)) {
    if (!["packs", "add", "drop"].includes(key)) throw new Exit(1, `the skills choice has "${key}"; it takes packs, add and drop.`);
  }
  const list = (/** @type {string} */ key) => {
    const v = c[key] ?? [];
    if (!Array.isArray(v) || v.some((n) => typeof n !== "string")) throw new Exit(1, `the skills choice's ${key} must be a list of names.`);
    return /** @type {string[]} */ (v);
  };
  return { packs: list("packs"), add: list("add"), drop: list("drop") };
}

/**
 * The choice the Machine Record keeps, minus any pack or skill this Catalog no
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
  move: (s) => `moved from ${short(s.from ?? "")} to ${short(s.revision ?? "")}`,
  unchanged: (s) => `unchanged at ${short(s.revision ?? "")}`,
  remove: () => "removed: no longer chosen",
};

/**
 * What the Machine Record's `skills` key says of an earlier run, checked: the
 * choice, the installed names and the folders linked into. Empty on a first run.
 * @param {unknown} raw @param {string} file the record's path, for errors
 */
function recordedSkills(raw, file) {
  const r = isObject(raw) ? raw : {};
  const installed = r.installed ?? [];
  if (!Array.isArray(installed)) throw new Exit(1, `${file}: skills.installed must list the skills Metastack installed.`);
  for (const name of installed) {
    if (!isName(name)) throw new Exit(1, `${file}: skills.installed lists ${JSON.stringify(name)}, which isn't a skill name. Fix or remove it, then run this again.`);
  }
  const links = r.links ?? {};
  if (!isObject(links) || Object.keys(links).some((folder) => !path.isAbsolute(folder))) {
    throw new Exit(1, `${file}: skills.links must map each skill folder Metastack linked into, as a full path, to the skills linked there.`);
  }
  return { choice: r.choice, installed: /** @type {string[]} */ (installed), links: /** @type {Record<string, string[]>} */ (links) };
}

/**
 * The skills CLI's own status for each skill in the Skill Store: "modified"
 * when the folder no longer matches the lock's computedHash.
 * @param {Run} run @param {string} cli @param {string} store
 * @returns {Map<string, { status: string, path: string }>}
 */
function cliStatus(run, cli, store) {
  const r = run("npx", ["-y", cli, "list", "--json"], { cwd: store });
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
 * Copies these paths of the Skill Store aside, so a failed run can put them back.
 * @param {string} store @param {string[]} rels
 */
function snapshot(store, rels) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metastack-skills-"));
  const saved = rels.map((rel) => {
    const from = path.join(store, rel);
    const exists = fs.existsSync(from);
    if (exists) fs.cpSync(from, path.join(dir, rel), { recursive: true, verbatimSymlinks: true });
    return { rel, exists };
  });
  return { dir, saved };
}

/** @param {string} store @param {ReturnType<typeof snapshot>} snap */
function restore(store, snap) {
  for (const { rel, exists } of snap.saved) {
    const to = path.join(store, rel);
    fs.rmSync(to, { recursive: true, force: true });
    if (exists) fs.cpSync(path.join(snap.dir, rel), to, { recursive: true, verbatimSymlinks: true });
  }
}

/**
 * Whether `p` is a link into the Skill Store, dangling or not. That is the
 * whole test of whether Metastack put it there: a real folder, or a link to
 * anywhere else, is the maintainer's.
 * @param {string} p @param {string} storeSkills
 */
function linksIntoStore(p, storeSkills) {
  if (!fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  return samePath(path.dirname(path.resolve(path.dirname(p), fs.readlinkSync(p))), storeSkills);
}

/** Inside a skill folder Metastack copied: what it was copied from, and the hash of the copy. */
const COPY_MARK = ".metastack-copy";

/** A copy still being made. One left behind by a run that died is removed by the next. */
const COPYING = ".metastack-copying-";

/**
 * Every file a copy of `dir` holds, as its path under `dir`, in a fixed order.
 * A link to a file counts as that file, so the copy holds no link. A link to a
 * folder, or to nothing, is left out, and so are the copy mark and Finder's
 * `.DS_Store`, which opening the folder adds.
 * @param {string} dir @returns {string[]}
 */
function copiedFiles(dir) {
  /** @type {string[]} */
  const files = [];
  const walk = (/** @type {string} */ rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = path.join(rel, entry.name);
      if (at === COPY_MARK || entry.name === ".DS_Store") continue;
      if (entry.isDirectory()) walk(at);
      else if (fs.statSync(path.join(dir, at), { throwIfNoEntry: false })?.isFile()) files.push(at);
    }
  };
  walk("");
  return files;
}

/** @param {string} dir @returns {string} a hash of every file a copy of `dir` holds */
function treeHash(dir) {
  const hash = crypto.createHash("sha256");
  for (const at of copiedFiles(dir)) hash.update(`${at}\0`).update(fs.readFileSync(path.join(dir, at))).update("\0");
  return hash.digest("hex");
}

/** Copies the files of `from` into the new folder `to`. */
function copyFiles(/** @type {string} */ from, /** @type {string} */ to) {
  fs.mkdirSync(to, { recursive: true });
  for (const at of copiedFiles(from)) {
    fs.mkdirSync(path.dirname(path.join(to, at)), { recursive: true });
    fs.copyFileSync(path.join(from, at), path.join(to, at));
  }
}

/**
 * What a real folder Metastack copied was copied from, or null when `p` isn't
 * one: a link, a folder with no mark, or a copy changed since, which is the
 * maintainer's from then on.
 * @param {string} p @returns {{ from: string, hash: string } | null}
 */
export function ownCopy(p) {
  try {
    if (!fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory()) return null;
    const mark = JSON.parse(fs.readFileSync(path.join(p, COPY_MARK), "utf8"));
    return typeof mark?.from === "string" && mark.hash === treeHash(p) ? mark : null;
  } catch {
    return null;
  }
}

/**
 * Puts a real copy of `from` at `to`, marked as Metastack's, in place of
 * whatever Metastack had there. The copy is made beside `to` and moved in
 * whole, so a run that dies partway leaves `to` as it was.
 */
function copyTo(/** @type {string} */ from, /** @type {string} */ to) {
  const making = path.join(path.dirname(to), `${COPYING}${path.basename(to)}`);
  fs.rmSync(making, { recursive: true, force: true });
  copyFiles(from, making);
  fs.writeFileSync(path.join(making, COPY_MARK), `${JSON.stringify({ from, hash: treeHash(making) })}\n`);
  fs.rmSync(to, { recursive: true, force: true });
  fs.renameSync(making, to);
}

/** Whether Metastack's copy of the skill `name` in `folder` is there and still matches `from`. */
export const copyCurrent = (/** @type {string} */ folder, /** @type {string} */ name, /** @type {string} */ from) => {
  try {
    const mark = ownCopy(path.join(folder, name));
    return !!mark && mark.hash === treeHash(from);
  } catch {
    return false;
  }
};

/** Whether Metastack put `<folder>/<name>` there from the Skill Store: its link, or its unchanged copy. */
const fromStore = (/** @type {string} */ at, /** @type {string} */ storeSkills) => {
  if (linksIntoStore(at, storeSkills)) return true;
  const mark = ownCopy(at);
  // A copy of a copy under another name is the maintainer's: the name is part of what Metastack put there.
  return !!mark && samePath(path.dirname(mark.from), storeSkills) && path.basename(mark.from) === path.basename(at);
};

/** Whether Metastack may write `<folder>/<name>`: nothing is there, or what it put there is. */
const free = (/** @type {string} */ folder, /** @type {string} */ name, /** @type {string} */ storeSkills) =>
  !fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false }) || fromStore(path.join(folder, name), storeSkills);

/**
 * Makes one Harness skill folder hold each of `names` from the Skill Store, as
 * a link or, with `copy`, a real copy, and nothing else of Metastack's from
 * the store. An entry already right is left untouched.
 * @param {string} folder @param {string[]} names @param {string} storeSkills @param {boolean} [copy]
 * @returns {{ linked: string[], theirs: string[] }} `theirs`: names the maintainer's own skill holds there
 */
function syncLinks(folder, names, storeSkills, copy = false) {
  if (names.length > 0) fs.mkdirSync(folder, { recursive: true });
  if (!fs.existsSync(folder)) return { linked: [], theirs: [] };
  for (const entry of fs.readdirSync(folder)) {
    if (entry.startsWith(COPYING) || (!names.includes(entry) && fromStore(path.join(folder, entry), storeSkills))) fs.rmSync(path.join(folder, entry), { recursive: true, force: true });
  }
  const linked = [];
  const theirs = [];
  for (const name of names) {
    const at = path.join(folder, name);
    const to = path.join(storeSkills, name);
    if (!free(folder, name, storeSkills)) {
      theirs.push(name);
      continue;
    }
    const there = fs.lstatSync(at, { throwIfNoEntry: false });
    if (copy) {
      if (!copyCurrent(folder, name, to)) copyTo(to, at);
    } else if (!there?.isSymbolicLink() || fs.readlinkSync(at) !== to) {
      if (there) fs.rmSync(at, { recursive: true });
      fs.symlinkSync(to, at, "dir");
    }
    linked.push(name);
  }
  return { linked, theirs };
}

/**
 * Gives a Harness that needs real copies its own copy of Metastack itself, in
 * place of the link the skills CLI makes there. A skill of that name that
 * isn't Metastack's is left alone.
 * @param {string} folder @param {string} pkg
 */
function copySelf(folder, pkg) {
  const at = path.join(folder, SELF);
  const there = fs.lstatSync(at, { throwIfNoEntry: false });
  const mark = ownCopy(at);
  const mine = !there || (there.isSymbolicLink() ? fs.existsSync(at) && samePath(fs.realpathSync(at), fs.realpathSync(pkg)) : !!mark && samePath(mark.from, pkg));
  if (!mine || copyCurrent(folder, SELF, pkg)) return;
  fs.mkdirSync(folder, { recursive: true });
  copyTo(pkg, at);
}

/**
 * Hands an edited skill over to the maintainer: in each folder where Metastack
 * may write the name, a real copy of the store's folder takes the link's place.
 * @param {string} name @param {string[]} folders @param {string} storeSkills @returns {string[]} the folders that got a copy
 */
function handOver(name, folders, storeSkills) {
  return folders.filter((folder) => {
    // Asked again for each folder: two of them can be one folder under two names, and the first copy fills both.
    if (!free(folder, name, storeSkills)) return false;
    const at = path.join(folder, name);
    fs.rmSync(at, { recursive: true, force: true });
    copyFiles(path.join(storeSkills, name), at);
    return true;
  });
}

/**
 * Brings the Skill Store to the chosen skills, links them into every Harness's
 * skill folder and records it in the Machine Record. `env` decides every path.
 * `choice` is the maintainer's new choice; without one the recorded choice
 * stands, and a machine with no record gets the recommended skills. `catalog`
 * defaults to the one in `pkg`. `take` and `keep` resolve skills edited since
 * Metastack installed them.
 * @param {{ env?: NodeJS.ProcessEnv, pkg?: string, catalog?: unknown, choice?: SkillChoice | null, run: Run, take?: string[], keep?: string[] }} input
 * @returns {{ lines: string[], installed: string[], setup: string[] }} the lines to print, the skills now installed, and the setup skills installed for the first time
 */
export function apply({ env = process.env, pkg, catalog: raw, choice: given, run, take = [], keep = [] }) {
  const at = machinePaths(env);
  const c = validateCatalog(raw ?? readJson(path.join(/** @type {string} */ (pkg), "catalog.json"), "catalog.json"));
  const record = readMachineRecord(env);
  const recorded = recordedSkills(record?.skills, at.record);
  const { choice: asked, notes } = given ? { choice: choiceOf(given), notes: [] } : recordedChoice(c, recorded.choice);
  const wanted = selectSkills(c, asked);

  fs.mkdirSync(at.store, { recursive: true });
  const lock = readLock(at.store);
  const inStore = (/** @type {string} */ name) => path.join(at.storeSkills, name);
  const shown = (/** @type {string} */ p) => tilde(p, at.home);
  const folders = [...new Set(presentHarnesses(env).flatMap((h) => (h.skills ? [h.skills(at.home, env)] : [])))];
  // Asked by what a folder is, not by its name: a coding agent's skill folder can be a link to another's.
  const copiedFolders = copiedSkillFolders(at.home, env);
  const copied = (/** @type {string} */ folder) => copiedFolders.some((c) => samePath(c, folder));

  const mine = recorded.installed.filter((n) => lock[n]);
  const status = mine.length > 0 ? cliStatus(run, c.cli, at.store) : new Map();
  // A skill whose SKILL.md lost its front matter is "missing" to the CLI, or not listed, though its
  // folder is there: that is an edit too.
  const edited = mine.filter((name) => {
    const listed = status.get(name);
    return listed?.status === "modified" || ((!listed || listed.status === "missing") && fs.existsSync(inStore(name)));
  });
  // A skill whose files were deleted from the store holds no edit to keep, and every link to it dangles: install it again.
  const gone = mine.filter((name) => !edited.includes(name) && status.get(name)?.status !== "tracked");

  for (const n of [...take, ...keep]) {
    if (!edited.includes(n)) throw new Exit(1, `${n} has no edits to resolve, so --take/--keep doesn't apply to it. Check the name.`);
    if (take.includes(n) && keep.includes(n)) throw new Exit(1, `${n} is named in both --take and --keep; choose one.`);
  }
  const conflicts = edited.filter((n) => !take.includes(n) && !keep.includes(n));
  if (conflicts.length > 0) {
    throw new Exit(
      3,
      [
        "Nothing was changed. These skills were edited since Metastack installed them:",
        ...conflicts.map((n) => `  ${n}: ${shown(inStore(n))}`),
        "For each skill, run this script again with one of:",
        ...conflicts.flatMap((n) => [
          `  --take ${n}   take Metastack's version at its pin; your edits are lost`,
          `  --keep ${n}   keep yours; it becomes your own skill in each coding agent's skill folder, and Metastack stops installing it`,
        ]),
      ].join("\n"),
    );
  }
  for (const n of keep) {
    if (!folders.some((f) => free(f, n, at.storeSkills))) {
      throw new Exit(1, `--keep ${n} has nowhere to put your edited copy: every skill folder already holds a ${n} of your own. Copy ${shown(inStore(n))} wherever you want it, then run this again with --take ${n}.`);
    }
  }

  // A kept skill is dropped from the choice, so no later run installs Metastack's version of it beside the maintainer's.
  const choice = { ...asked, drop: [...new Set([...asked.drop, ...keep.filter((n) => allNames(c).includes(n))])] };
  const p = plan({ catalog: c, marked: recorded.installed, lock, selection: wanted.filter((n) => !keep.includes(n)), force: [...take, ...gone] });

  // Before the CLI removes a kept skill from the store, its edited files go to the maintainer's folders.
  const handed = new Map(keep.map((n) => [n, handOver(n, folders, at.storeSkills)]));

  const saved = snapshot(at.store, [LOCK, SKILLS]);
  try {
    for (const args of p.commands) {
      const r = run("npx", ["-y", c.cli, ...args], { cwd: at.store });
      if (r.status !== 0) throw new Exit(1, `npx -y ${c.cli} ${args.join(" ")} failed.\n${r.output.trim()}`);
    }
    const changed = p.steps.filter((s) => s.action === "install" || s.action === "move");
    const after = readLock(at.store);
    const now = changed.length > 0 ? cliStatus(run, c.cli, at.store) : new Map();
    const wrong = changed.flatMap((s) => {
      const got = after[s.name];
      const want = skillOf(c, s.name);
      const rev = got?.commit ?? got?.ref;
      return [
        ...(rev === s.revision ? [] : [`${s.name}: ${LOCK} shows ${rev ? short(rev) : "nothing"}, not ${short(s.revision ?? "")}`]),
        ...(got?.skillPath === `${want.path}/SKILL.md` ? [] : [`${s.name}: installed from ${got?.skillPath ?? "nowhere"}, not ${want.path}/SKILL.md`]),
        ...(got?.computedHash === want.computedHash ? [] : [`${s.name}: its content at ${short(s.revision ?? "")} isn't what Metastack's skill list reviewed`]),
        ...(now.get(s.name)?.status === "tracked" ? [] : [`${s.name}: its files don't match ${LOCK}`]),
      ];
    });
    if (wrong.length > 0) throw new Exit(1, `the skills CLI didn't leave these skills as Metastack's skill list pins them:\n${wrong.map((l) => `  ${l}`).join("\n")}`);
  } catch (e) {
    restore(at.store, saved);
    if (!(e instanceof Exit)) throw e;
    throw new Exit(e.code, `${e.message}\nMetastack's own copy of the skills, in ${shown(at.store)}, is back as it was, and its record is unchanged.`);
  } finally {
    fs.rmSync(saved.dir, { recursive: true, force: true });
  }

  // The store is right. A folder that can't be linked keeps what the record said of it and fails the run,
  // but only after the record is written: a store the record doesn't describe would be installed all over again.
  /** @type {Record<string, string[]>} */
  const links = {};
  /** @type {Map<string, string[]>} skill -> the folders where the maintainer's own skill of that name is */
  const theirs = new Map();
  /** @type {string[]} */
  const failed = [];
  for (const folder of new Set([...folders, ...Object.keys(recorded.links)])) {
    try {
      // A folder of a Harness no longer on the machine loses its links.
      const r = syncLinks(folder, folders.includes(folder) ? p.marks : [], at.storeSkills, copied(folder));
      if (pkg && copied(folder) && folders.includes(folder)) copySelf(folder, pkg);
      if (r.linked.length > 0) links[folder] = r.linked;
      for (const n of r.theirs) theirs.set(n, [...(theirs.get(n) ?? []), folder]);
    } catch (e) {
      if (recorded.links[folder]) links[folder] = recorded.links[folder];
      failed.push(`  ${shown(folder)}: ${/** @type {Error} */ (e).message}`);
    }
  }

  const after = readLock(at.store);
  /** @type {SkillsRecord} */
  const skills = {
    choice,
    installed: p.marks,
    sources: Object.fromEntries(p.marks.map((n) => [n, { source: after[n].source ?? "", commit: after[n].commit ?? after[n].ref ?? "" }])),
    links,
  };
  writeMachineRecord({ ...record, skills }, env);
  if (failed.length > 0) {
    throw new Exit(1, `the skills are installed in ${shown(at.store)}, but these folders couldn't be linked:\n${failed.join("\n")}\nFix them, then run this again.`);
  }

  const lines = ["Skills:", ...notes];
  for (const s of p.steps) {
    const again = s.action === "move" && s.from === s.revision;
    if (keep.includes(s.name)) {
      lines.push(`  ${s.name}: kept as yours: your edited copy is now your own folder in ${(handed.get(s.name) ?? []).map(shown).join(", ")}, and Metastack no longer installs it`);
    } else if (again) {
      lines.push(`  ${s.name}: installed again at ${short(s.revision ?? "")}${take.includes(s.name) ? ", replacing your edits" : ": its files were missing"}`);
    } else lines.push(`  ${s.name}: ${LABELS[s.action](s)}`);
  }
  if (p.steps.length === 0) lines.push("  none chosen");
  for (const [name, where] of theirs) {
    lines.push(`  ${name}: kept as yours in ${where.map(shown).join(", ")}: a skill of this name is already there, so Metastack's isn't linked there`);
  }
  const linkedIn = Object.keys(links).filter((f) => !copied(f));
  const copiedIn = Object.keys(links).filter((f) => copied(f));
  if (linkedIn.length > 0) lines.push(`Linked for your coding agents in ${linkedIn.map(shown).join(", ")}.`);
  if (copiedIn.length > 0) lines.push(`Copied into ${copiedIn.map(shown).join(", ")}, whose coding agent doesn't read a skill through a link.`);
  if (p.setup.length > 0) lines.push(`Run these setup skills now: ${p.setup.join(", ")}`);
  lines.push("Done: the skills step finished.");
  return { lines, installed: p.marks, setup: p.setup };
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
  const usage =
    "usage: skills.mjs offer [--full] [--packs a,b] [--add x] [--drop y] [--catalog <path>]\n" +
    "       skills.mjs apply [--packs a,b] [--add x] [--drop y] [--take <skill>]... [--keep <skill>]... [--catalog <path>]\n" +
    "       skills.mjs check [--catalog <path>]";
  const [command, ...rest] = argv;
  if (!["offer", "apply", "check"].includes(command)) throw new Exit(1, usage);
  /** @type {{ command: string, full: boolean, catalog: string | null, choice: Required<SkillChoice> | null, take: string[], keep: string[] }} */
  const opts = { command, full: false, catalog: null, choice: null, take: [], keep: [] };
  for (let i = 0; i < rest.length; i++) {
    const [flag, value] = [rest[i], rest[i + 1]];
    const key = /** @type {"packs" | "add" | "drop"} */ (flag.slice(2));
    if (flag === "--full" && command === "offer") opts.full = true;
    else if (["--packs", "--add", "--drop"].includes(flag) && value && command !== "check") {
      opts.choice ??= { packs: [], add: [], drop: [] };
      opts.choice[key].push(...value.split(",").map((n) => n.trim()).filter(Boolean));
      i++;
    } else if (flag === "--catalog" && value) (opts.catalog = value), i++;
    else if ((flag === "--take" || flag === "--keep") && value && command === "apply") opts[flag === "--take" ? "take" : "keep"].push(value), i++;
    else throw new Exit(1, `${usage}\n(got ${JSON.stringify(flag)})`);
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

  if (opts.command === "offer") {
    const c = validateCatalog(raw);
    // With no choice passed, the offer is what a plain `apply` would install: the recorded choice.
    const choice = opts.choice ?? recordedChoice(c, readMachineRecord()?.skills?.choice).choice;
    process.stdout.write(offerText(c, { full: opts.full, choice }));
    return 0;
  }
  console.log(apply({ pkg, catalog: raw, choice: opts.choice, run: runCommand, take: opts.take, keep: opts.keep }).lines.join("\n"));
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
