#!/usr/bin/env node
// Upstream Skills from the Catalog: offers packs by repository trait, installs
// the chosen skills at their pinned commits with the skills CLI, marks them in
// the Manifest, and on an Update moves pins and removes dropped skills. It never
// touches a skill the maintainer installed, and never commits or stages.
//
//   node <skill folder>/scripts/skills.mjs offer [--answers -] [--full] [--catalog <path>]
//   node <skill folder>/scripts/skills.mjs apply [--answers -] [--catalog <path>]
//   node <skill folder>/scripts/skills.mjs check [--catalog <path>]
//
// --answers - reads the interview's answers as one JSON object on stdin:
// { traits, skills?: { packs?, add?, drop? }, skillFolders?: "committed" | "ignored", ... }.
//
// Exit codes: 0 done, 1 error (or, for check, a Catalog entry that fails).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MANIFEST = ".metastack/manifest.json";
const LOCK = "skills-lock.json";
const FOLDERS = ["committed", "ignored"];

/**
 * @typedef {{ ui: null | { components?: unknown, [key: string]: unknown }, language?: unknown, database?: unknown, [key: string]: unknown }} Package
 * @typedef {{ repository: { infrastructure?: unknown, [key: string]: unknown }, packages: Record<string, Package> }} Traits
 * @typedef {{ name: string, path: string, why: string }} Skill
 * @typedef {{ name: string, why: string }} Excluded
 * @typedef {{ id: string, pack: string, source: string, revision: string, when: string, origin?: string, fallback?: string, setup?: string, skills: Skill[], excluded: Excluded[] }} Entry
 * @typedef {{ schema: 1, cli: string, packs: Record<string, { title: string, summary: string }>, sources: Entry[], declined?: { source: string, why: string }[] }} Catalog
 * @typedef {{ source?: string, ref?: string, commit?: string, [key: string]: unknown }} LockEntry
 * @typedef {{ packs?: string[], add?: string[], drop?: string[] }} SkillChoice
 * @typedef {"kept" | "unchanged" | "install" | "move" | "remove" | "unmark"} Action
 * @typedef {{ name: string, action: Action, source?: string, revision?: string, from?: string }} Step
 * @typedef {{ steps: Step[], commands: string[][], setup: string[], marks: string[] }} Plan
 * @typedef {(cmd: string, args: string[], opts: { cwd: string }) => { status: number | null, output: string }} Run
 * @typedef {{ repo(source: string): Promise<{ fullName: string, defaultBranch: string } | null> | { fullName: string, defaultBranch: string } | null,
 *   hasCommit(source: string, rev: string): Promise<boolean> | boolean,
 *   skillName(source: string, rev: string, path: string): Promise<string | null> | string | null,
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
const lower = (/** @type {unknown} */ v) => (typeof v === "string" ? v.trim().toLowerCase() : v);
const short = (/** @type {string} */ rev) => rev.slice(0, 7);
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
    throw new Exit(1, `the Catalog is invalid: ${msg}`);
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
    if (typeof e.source !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(e.source)) fail(`${at}.source must be a GitHub owner/repo, not ${JSON.stringify(e.source)}.`);
    if (typeof e.revision !== "string" || !/^[0-9a-f]{40}$/.test(e.revision)) fail(`${at}.revision must be a full 40-character commit SHA, not ${JSON.stringify(e.revision)}.`);
    if (!Object.hasOwn(TRAITS, e.when)) fail(`${at}.when is ${JSON.stringify(e.when)}; the trait tests are ${Object.keys(TRAITS).join(", ")}.`);
    for (const key of ["origin", "fallback"]) if (e[key] !== undefined && !isText(e[key])) fail(`${at}.${key} must be text.`);
    if (!Array.isArray(e.skills) || e.skills.length === 0) fail(`${at}.skills must list at least one chosen skill.`);
    e.excluded ??= [];
    if (!Array.isArray(e.excluded)) fail(`${at}.excluded must be a list.`);
    /** @type {Set<string>} */
    const own = new Set();
    for (const [list, fields] of /** @type {const} */ ([["skills", ["name", "path", "why"]], ["excluded", ["name", "why"]]])) {
      e[list].forEach((/** @type {any} */ s, /** @type {number} */ j) => {
        for (const f of fields) if (!isObject(s) || !isText(s[f])) fail(`${at}.${list}[${j}] needs a ${f}.`);
        if (own.has(s.name)) fail(`${at} lists the skill ${s.name} twice.`);
        own.add(s.name);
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
    if (!names.includes(n)) throw new Exit(1, `the Catalog has no skill named "${n}"; it has ${names.join(", ")}.`);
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

/**
 * What the Bootstrap Skill shows the maintainer: one line per pack whose trait
 * holds, then the packs available on request. `full` adds each skill and why.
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
  }
  const onRequest = Object.keys(c.packs).filter((id) => c.sources.some((e) => e.pack === id && e.when === "on-request"));
  if (onRequest.length > 0) {
    const entriesOf = (/** @type {string} */ id) => c.sources.filter((e) => e.pack === id);
    const packs = onRequest.map((id) => `${id} (${c.packs[id].title}, ${skillCount(entriesOf(id))})`);
    out.push(`On request, by the id to name in skills.packs: ${packs.join(", ")}.`);
    if (full) for (const id of onRequest) out.push(...skillLines(entriesOf(id)));
  }
  return out.join("\n") + "\n";
}

/**
 * Decides every skills CLI command before any runs. On an Update, `selection`
 * comes from the recorded choice against the new Catalog, or is null to keep
 * every marked skill the Catalog still knows.
 * @param {{ catalog: Catalog, marked: string[], lock: Record<string, LockEntry>, selection: string[] | null, folders: string, update?: boolean }} input
 * @returns {Plan}
 */
export function plan({ catalog: c, marked, lock, selection, folders, update = selection === null }) {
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
    if (have && lower(have.source) === lower(e.source) && (have.commit ?? have.ref) === e.revision) {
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
    if (lock[name]) {
      steps.push({ name, action: "remove" });
      removed.push(name);
    } else steps.push({ name, action: "unmark" });
  }

  const commands = removed.length > 0 ? [["remove", ...removed, "-y"]] : [];
  for (const g of groups.values()) {
    commands.push(["add", `${g.source}#${g.revision}`, "-y", ...(folders === "committed" ? ["--copy"] : []), "--skill", ...g.names]);
  }
  const marks = steps.filter((s) => ["unchanged", "install", "move"].includes(s.action)).map((s) => s.name).sort();
  return { steps, commands, setup, marks };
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
function readLock(repo) {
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

/** @param {string} repo */
function readManifest(repo) {
  const file = path.join(repo, MANIFEST);
  return fs.existsSync(file) ? readJson(file, MANIFEST) : null;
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
function recordedChoice(c, recorded) {
  const { packs, add, drop } = choiceOf(recorded);
  const names = new Set(allNames(c));
  /** @type {string[]} */
  const notes = [];
  const keep = (/** @type {string[]} */ list, /** @type {(n: string) => boolean} */ has) =>
    list.filter((n) => has(n) || (notes.push(`  ${n}: no longer in the Catalog, so your choice about it is dropped`), false));
  const choice = { packs: keep(packs, (p) => Object.hasOwn(c.packs, p)), add: keep(add, (n) => names.has(n)), drop: keep(drop, (n) => names.has(n)) };
  return { choice, notes };
}

/** @type {Record<Action, (s: Step) => string>} */
const LABELS = {
  install: (s) => `installed at ${short(s.revision ?? "")}`,
  move: (s) => `moved from ${short(s.from ?? "")} to ${short(s.revision ?? "")}`,
  unchanged: (s) => `unchanged at ${short(s.revision ?? "")}`,
  remove: () => "removed: no longer chosen",
  kept: () => "kept as yours: you installed it, so metastack leaves it alone",
  unmark: () => "unmarked: you removed it, so metastack no longer tracks it",
};

/**
 * Installs and removes Upstream Skills in `repo` and records the marks in the
 * Manifest. `answers` is null on an Update. Returns the lines to print.
 * @param {{ repo: string, pkg: string, catalog: unknown, answers: Record<string, any> | null, run: Run }} input
 */
export function apply({ repo, pkg, catalog: raw, answers, run }) {
  const manifest = readManifest(repo);
  const revision = currentRevision(pkg);
  if (!manifest) throw new Exit(1, `${MANIFEST} is missing: run the Installer first, then this script.`);
  if (manifest.revision !== revision) {
    throw new Exit(1, `${MANIFEST} records metastack ${manifest.revision}, but this copy is ${revision}: run the Installer first, then this script.`);
  }
  const c = validateCatalog(raw);
  const folders = answers?.skillFolders ?? manifest.skills?.folders;
  if (!FOLDERS.includes(folders)) {
    throw new Exit(1, `skillFolders is ${JSON.stringify(folders ?? null)}; pass "committed" or "ignored" in the answers.`);
  }
  const { choice, notes } = answers ? { choice: choiceOf(answers.skills), notes: [] } : recordedChoice(c, manifest.skills?.choice);
  const selection = selectSkills(c, checkTraits(answers?.traits ?? manifest.traits), choice);
  const marked = Array.isArray(manifest.skills?.installed) ? manifest.skills.installed : [];
  const p = plan({ catalog: c, marked, lock: readLock(repo), selection, folders, update: !answers });

  for (const args of p.commands) {
    const r = run("npx", ["-y", c.cli, ...args], { cwd: repo });
    if (r.status !== 0) {
      throw new Exit(1, `npx -y ${c.cli} ${args.join(" ")} failed; the Manifest is unchanged.\n${r.output.trim()}`);
    }
  }
  const lock = readLock(repo);
  const missing = p.steps.filter((s) => (s.action === "install" || s.action === "move") && (lock[s.name]?.commit ?? lock[s.name]?.ref) !== s.revision);
  if (missing.length > 0) {
    throw new Exit(1, `${LOCK} doesn't show ${missing.map((s) => s.name).join(", ")} at the pinned commit after the skills CLI ran; the Manifest is unchanged.`);
  }

  const next = { ...manifest, skills: { folders, choice, installed: p.marks } };
  const file = path.join(repo, MANIFEST);
  const text = JSON.stringify(next, null, 2) + "\n";
  if (fs.readFileSync(file, "utf8") !== text) fs.writeFileSync(file, text);

  const lines = ["Upstream Skills:", ...notes];
  for (const s of p.steps) lines.push(`  ${s.name}: ${LABELS[s.action](s)}`);
  if (p.steps.length === 0) lines.push("  none chosen");
  if (p.setup.length > 0) lines.push(`Run these setup skills now: ${p.setup.join(", ")}`);
  return lines;
}

/** The `name` in a SKILL.md's frontmatter, or null. */
export function frontmatterName(/** @type {string} */ text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const line = m?.[1].split(/\r?\n/).find((l) => /^name:/.test(l));
  return line ? line.slice(5).trim().replace(/^(["'])(.*)\1$/, "$2") : null;
}

/**
 * Checks each Catalog entry upstream. Fails on a removed or renamed repository,
 * a pin that does not resolve, or a chosen skill missing or misnamed at its pin.
 * @param {Catalog} c @param {GitHub} gh
 */
export async function check(c, gh) {
  const lines = [];
  let failed = false;
  for (const e of c.sources) {
    const problems = [];
    let note = "";
    const repo = await gh.repo(e.source);
    if (!repo) problems.push(`removed: ${e.source} no longer exists`);
    else if (lower(repo.fullName) !== lower(e.source)) problems.push(`renamed to ${repo.fullName}; fix the Catalog`);
    else if (!(await gh.hasCommit(e.source, e.revision))) problems.push(`pin ${e.revision} does not resolve in ${e.source}`);
    else {
      for (const s of e.skills) {
        const name = await gh.skillName(e.source, e.revision, s.path);
        if (name === null) problems.push(`skill ${s.name} missing at ${s.path}/SKILL.md`);
        else if (name !== s.name) problems.push(`skill ${s.name} misnamed: ${s.path}/SKILL.md names ${name}`);
      }
      const ahead = await gh.aheadBy(e.source, e.revision, repo.defaultBranch);
      note = ahead > 0 ? `moved ahead by ${ahead} commits on ${repo.defaultBranch}` : `at the tip of ${repo.defaultBranch}`;
    }
    if (problems.length > 0) failed = true;
    for (const p of problems) lines.push(`FAIL ${e.id}: ${p}`);
    if (problems.length === 0) lines.push(`ok   ${e.id}: ${note}`);
  }
  return { lines, failed };
}

/** The GitHub reader `check` uses: api.github.com and raw.githubusercontent.com. */
function liveGitHub() {
  /** @type {Record<string, string>} */
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "metastack-catalog-check" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  /** @param {string} url @param {number[]} absent statuses that mean "not there" */
  const get = async (url, absent = [404]) => {
    const r = await fetch(url, { headers });
    if (absent.includes(r.status)) return null;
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
    hasCommit: async (s, rev) => (await get(api(`${s}/commits/${rev}`), [404, 422])) !== null,
    skillName: async (s, rev, p) => {
      const r = await get(`https://raw.githubusercontent.com/${s}/${rev}/${p}/SKILL.md`);
      return r ? frontmatterName(await r.text()) : null;
    },
    aheadBy: async (s, rev, branch) => {
      const r = await get(api(`${s}/compare/${rev}...${encodeURIComponent(branch)}`));
      return r ? (await r.json()).ahead_by : 0;
    },
  });
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const usage = "usage: skills.mjs offer|apply|check [--answers -] [--full] [--catalog <path>]";
  const [command, ...rest] = argv;
  if (!["offer", "apply", "check"].includes(command)) throw new Exit(1, usage);
  /** @type {{ command: string, answers: string | null, full: boolean, catalog: string | null }} */
  const opts = { command, answers: null, full: false, catalog: null };
  for (let i = 0; i < rest.length; i++) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (flag === "--full" && command === "offer") opts.full = true;
    else if (flag === "--answers" && value === "-" && command !== "check") (opts.answers = fs.readFileSync(0, "utf8")), i++;
    else if (flag === "--catalog" && value) (opts.catalog = value), i++;
    else throw new Exit(1, `${usage}  (got ${JSON.stringify(flag)})`);
  }
  return opts;
}

/** @type {Run} */
function runCommand(cmd, args, { cwd }) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, CI: "1" } });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error ? r.error.message : "") };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const catalogFile = opts.catalog ? path.resolve(opts.catalog) : path.join(pkg, "catalog.json");
  const raw = readJson(catalogFile, catalogFile);

  if (opts.command === "check") {
    const r = await check(validateCatalog(raw), liveGitHub());
    console.log(r.lines.join("\n"));
    return r.failed ? 1 : 0;
  }

  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) throw new Exit(1, "run this from inside a git repository.");
  const repo = fs.realpathSync(top.stdout.trim());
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
    if (!traits) throw new Exit(1, "no traits to offer from: pass the interview's answers with --answers -, or run the Installer first.");
    process.stdout.write(offerText(validateCatalog(raw), checkTraits(traits), { full: opts.full }));
    return 0;
  }
  console.log(apply({ repo, pkg, catalog: raw, answers, run: runCommand }).join("\n"));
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
