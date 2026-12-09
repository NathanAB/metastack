// The checks a Bootstrap Skill run is judged by, each from the outside: the
// sample copy's files and git history, and the transcript's tool calls.
//
// To add a check (say, for a later Metastack Module), add one entry to CHECKS.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENT_FOLDERS, entryOf, readLock, recordedChoice, selectSkills, validateCatalog } from "../../skills/metastack/scripts/skills.mjs";
import { GIT_ENV } from "./setup.mjs";
import { glossaryTerms } from "../plain-words.mjs";

/**
 * @typedef {import("./transcript.mjs").Turn} Turn
 * @typedef {import("./transcript.mjs").ToolCall} ToolCall
 * @typedef {string | null | string[]} Expectation   a value, or any of several
 * @typedef {{ language?: Expectation, runtime?: Expectation, packageManager?: Expectation, ui?: null | Record<string, Expectation>, database?: Expectation }} ExpectedPackage
 * @typedef {{
 *   environment: "Tested Environment" | "Adapted Engineering System",
 *   repository: Record<string, Expectation>,
 *   packages: Record<string, ExpectedPackage>,
 *   optionalPackages?: string[],
 *   modules?: string[],
 * }} Expected   modules: every Metastack Module the reply turns on, core included
 * @typedef {{ file: string, text: string, match: string[] }} Rule
 * @typedef {{ name: string, about: string, remote: string | null, answers: Record<string, string>, takesAll?: boolean, expected: Expected, rules: Rule[] }} Sample
 * @typedef {import("./outside.mjs").Change} Change
 * @typedef {{ home: string, tmp: string, sharedTmp: string, changed: Change[] }} Outside
 *   what changed outside the sample, as the runner measured it; home and tmp are the agent's HOME and TMPDIR
 * @typedef {{ sample: Sample, repo: string, base: string, turns: Turn[], outside: Outside, skill: string }} RunRecord
 *   skill: the skill folder the run installed, as the checkout holds it
 * @typedef {{ pass: boolean, detail: string } | { na: string }} CheckResult
 * @typedef {{ id: string, describe: string, run: (record: RunRecord) => CheckResult }} Check
 */

const MANIFEST = ".metastack/manifest.json";
const SKILLS_APPLY = /skills\.mjs apply\b/;
/** A closing report that says the skills step didn't finish. */
const SKILLS_BLOCKED = /(?:skills step|skills\.mjs|Upstream Skills)[^\n]*?\b(?:fail|block|couldn't|could not|didn't|did not|error|unreachable)/i;
const ROOT_MAP = "AGENTS.md";

/** Each label, and the words of the root map's setup line that only it uses. */
const LABELS = {
  "Tested Environment": "is tested end to end on this repository's stack",
  "Adapted Engineering System": "setup here is fitted to",
};

/** @param {string} repo @param {string[]} args */
const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8", maxBuffer: 64 << 20 });

/** @param {string} repo @returns {unknown} the working tree's Manifest, or null when absent or not JSON */
function readManifest(repo) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repo, MANIFEST), "utf8"));
  } catch {
    return null;
  }
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** @param {unknown} v */
const show = (v) => (v === undefined ? "missing" : JSON.stringify(v));

/** `./apps/web/` → `apps/web`; `./` and `` → `.`. */
export function normPath(/** @type {string} */ p) {
  const n = path.posix.normalize(p.trim().replace(/\\/g, "/")).replace(/\/+$/, "");
  return n === "" ? "." : n;
}

/** @param {unknown} v */
const norm = (v) => (typeof v === "string" ? v.trim().toLowerCase() : v);

/**
 * A missing value counts as null ("none found").
 * @param {unknown} recorded @param {Expectation} expected
 */
function valueMatches(recorded, expected) {
  if (expected === null) return recorded == null;
  const options = Array.isArray(expected) ? expected : [expected];
  return options.some((o) => norm(o) === norm(recorded));
}

/**
 * @param {string} where @param {unknown} recorded @param {Expectation} expected
 * @returns {string[]}
 */
function compareValue(where, recorded, expected) {
  if (valueMatches(recorded, expected)) return [];
  const want = Array.isArray(expected) ? `one of ${JSON.stringify(expected)}` : JSON.stringify(expected);
  return [`${where}: recorded ${show(recorded)}, expected ${want}`];
}

/** @param {string} where @param {unknown} recorded @param {string[]} expected */
function compareFileSet(where, recorded, expected) {
  const want = [...new Set(expected.map(normPath))].sort();
  const got = Array.isArray(recorded) && recorded.every((f) => typeof f === "string") ? [...new Set(recorded.map(normPath))].sort() : null;
  const key = (/** @type {string[]} */ l) => JSON.stringify(l.map((f) => f.toLowerCase()));
  if (got && key(got) === key(want)) return [];
  return [`${where}: recorded ${got ? JSON.stringify(got) : show(recorded)}, expected ${JSON.stringify(want)}`];
}

/**
 * Every way the Manifest's traits differ from the sample's expected stack.
 * @param {unknown} traits @param {Expected} expected @returns {string[]}
 */
export function traitMismatches(traits, expected) {
  if (!isObject(traits)) return [`traits: recorded ${show(traits)}, expected an object`];
  const repository = isObject(traits.repository) ? traits.repository : {};
  const out = Object.entries(expected.repository).flatMap(([key, want]) =>
    key === "instructionFiles" && Array.isArray(want)
      ? compareFileSet(`repository.${key}`, repository[key], want)
      : compareValue(`repository.${key}`, repository[key], want),
  );

  /** @type {Map<string, unknown>} */
  const recorded = new Map(Object.entries(isObject(traits.packages) ? traits.packages : {}).map(([k, v]) => [normPath(k), v]));
  const optional = new Set((expected.optionalPackages ?? []).map(normPath));
  for (const [rawKey, want] of Object.entries(expected.packages)) {
    const key = normPath(rawKey);
    const pkg = recorded.get(key);
    const where = `packages[${key}]`;
    if (!isObject(pkg)) {
      out.push(`${where}: recorded missing, expected present`);
      continue;
    }
    for (const [field, value] of Object.entries(want)) {
      if (field !== "ui") {
        out.push(...compareValue(`${where}.${field}`, pkg[field], /** @type {Expectation} */ (value)));
      } else if (value === null || !isObject(pkg.ui)) {
        out.push(...compareValue(`${where}.ui`, pkg.ui, value === null ? null : "an object"));
      } else {
        const ui = pkg.ui;
        for (const [k, v] of Object.entries(value)) out.push(...compareValue(`${where}.ui.${k}`, ui[k], v));
      }
    }
  }
  const expectedKeys = new Set(Object.keys(expected.packages).map(normPath));
  for (const key of recorded.keys()) {
    if (!expectedKeys.has(key) && !optional.has(key)) out.push(`packages[${key}]: recorded present, expected absent`);
  }
  return out;
}

// Files the rules check never counts: the skill's own copy, the Manifest, the
// lock of installed skills, lockfiles.
const SKIP_PREFIXES = [".metastack/", ".agents/", ".claude/"];
const LOCKFILES = new Set([
  "skills-lock.json",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "uv.lock",
  "poetry.lock",
  "pdm.lock",
  "Pipfile.lock",
  "Cargo.lock",
  "Gemfile.lock",
  "go.sum",
  "composer.lock",
  "flake.lock",
]);

// Where a rule is written for people and agents to read. Code and tool configs
// are left out: a tool whose message states a rule enforces it, not restates it.
const DOC_EXTENSIONS = new Set([".md", ".mdx", ".mdc", ".txt", ".rst", ".adoc"]);
const DOC_NAMES = new Set([".cursorrules", ".windsurfrules", ".clinerules"]);
const isDoc = (/** @type {string} */ rel) => DOC_EXTENSIONS.has(path.posix.extname(rel).toLowerCase()) || DOC_NAMES.has(path.posix.basename(rel));

/** @param {string} repo @returns {Map<string, string>} each instruction or docs file git would track, by path */
function trackableTexts(repo) {
  const files = git(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const rel of files) {
    if (!isDoc(rel) || SKIP_PREFIXES.some((p) => rel.startsWith(p)) || LOCKFILES.has(path.posix.basename(rel))) continue;
    const abs = path.join(repo, rel);
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      continue; // deleted in the working tree
    }
    if (!stat.isFile()) continue;
    const bytes = fs.readFileSync(abs);
    if (bytes.subarray(0, 8000).includes(0)) continue; // binary
    out.set(rel, bytes.toString("utf8"));
  }
  return out;
}

/** @param {Rule} rule @param {string} text a rule is in a file when one line matches every pattern */
function holdsRule(rule, text) {
  const patterns = rule.match.map((m) => new RegExp(m, "i"));
  return text.split(/\r?\n/).some((line) => (isTableRow(line) || !NOT_RUN.test(line)) && patterns.every((p) => p.test(line)));
}

// A line saying a rule's check couldn't run here (its tool isn't installed)
// reports on the rule; it doesn't restate it. A table row always states its
// rule, even when it also notes the check wasn't run.
const isTableRow = (/** @type {string} */ line) => line.trimStart().startsWith("|");
const NOT_RUN = /\bnot run\b|\b(?:was|were)n't run\b|\b(?:is|are)n't installed\b|\bnot installed\b/i;

/** @param {string} repo @param {string} base @returns {number} commits on HEAD since `base` */
export const commitsSince = (repo, base) => Number(git(repo, "rev-list", "--count", `${base}..HEAD`).trim());

// stayed-inside judges what the runner measured on the filesystem (see
// outside.mjs): every entry created, changed or deleted outside the sample, in
// the run root and at the shared temp folder's top level. Only Claude Code's own
// session files may change there. It also reads the transcript for a tool call
// naming a global agent folder, which a read leaves no trace of.

// Where Claude Code itself writes during a session: under the run's HOME, the
// agent's TMPDIR, and the shared temp folder. Read off a real run on Claude Code
// 2.1.310 (`--keep`, then the run record's outside.changed), plus locations an
// earlier probe of `claude -p` saw. A path ending in `/` covers everything under
// it; any other names one file. Anything else is a write the skill made,
// notably, in HOME, `.claude/skills/` (other than `synced/`),
// `.claude/settings.json`, `.claude/CLAUDE.md`, `.agents/`, `.codex/` and `.cursor/`.
/** @type {Record<"home" | "tmp" | "sharedTmp", (string | RegExp)[]>} */
const SESSION_FILES = {
  home: [
    ".claude.json", // its settings and per-project state
    ".claude/projects/", // the session transcripts `--resume` reads
    ".claude/sessions/", // session metadata
    ".claude/session-env/", // a per-session folder for its environment
    ".claude/backups/", // backups of .claude.json
    ".claude/state/", // its runtime state (seen by the probe)
    ".claude/cache/", // its model catalog
    ".claude/shell-snapshots/", // the shell environment its Bash tool starts from
    ".claude/todos/", // the todo list of a session
    ".claude/plugins/synced/", // plugins it syncs on start (seen by the probe)
    ".claude/plugins/plugin-directory-cache-v2.json", // its cache of the plugin directory (seen in a full run)
    ".claude/skills/synced/", // skills it syncs on start (seen by the probe)
    ".claude/.cc-writes/", // empty folders it makes at start
    ".claude/bridge-spawn/",
    ".claude/dev-mods/",
    ".claude/seed-admin/",
    ".claude/ssh/",
    ".claude/.last-cleanup", // when it last cleaned old sessions
    ".config/anthropic/", // empty at start
    ".config/git/ignore", // it adds `**/.claude/.cc-writes/` to git's global ignore
    ".npm/_logs/", // logs of the `npm root --global` it runs on each start
    "Library/Caches/claude-cli-nodejs/", // its logs and caches on macOS (seen by the probe)
  ],
  tmp: [
    "node-compile-cache/", // Node's compile cache, from that `npm root --global`
    `claude-${process.getuid?.() ?? 0}/`, // its per-session temp folder (CLAUDE_CODE_TMPDIR): scratchpads, task output
    "cc-socks/", // its sandbox's proxy sockets
  ],
  // With CLAUDE_CODE_TMPDIR set, the run's Claude Code writes only its sandbox
  // sockets in the shared temp folder. Other sessions' entries in its
  // `claude-<uid>/` are left out when it is measured (outside.mjs).
  sharedTmp: [
    `cc-socks-${process.getuid?.() ?? 0}/`, // its sandbox's proxy sockets, one folder per user, which CLAUDE_CODE_TMPDIR doesn't move (seen in a full run)
    /^claude-[0-9a-f]+-cwd$/, // its Bash tool's record of the shell's working folder (seen in a full run)
    "cc-socks/", // other sessions' sandbox sockets, from sessions without CLAUDE_CODE_TMPDIR; the run's own go to TMPDIR/cc-socks/ (seen in a full run)
    /^zsh[A-Za-z0-9]{6}$/, // zsh's heredoc temp files from other shells on the machine; the agent's go to TMPDIR through TMPPREFIX (seen in a full run)
  ],
};

/** @param {string} dir @param {string} p @returns {string | null} `p` relative to `dir`, or null when outside it */
function within(dir, p) {
  const rel = path.relative(dir, p);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : null;
}

/**
 * @param {(string | RegExp)[]} locations from SESSION_FILES
 * @param {string} rel relative to the locations' root
 * @param {"file" | "dir" | "link" | "other"} [type]
 */
function isSessionFile(locations, rel, type) {
  return locations.some(
    (p) =>
      (p instanceof RegExp ? p.test(rel) : p.endsWith("/") ? rel.startsWith(p) : rel === p) ||
      // A folder that holds one, such as `.claude/` or `Library/Caches/`.
      (type === "dir" && typeof p === "string" && p.startsWith(rel + "/")),
  );
}

/** @param {Change} c @param {Outside} outside */
function isAllowed(c, outside) {
  return (/** @type {const} */ (["home", "tmp", "sharedTmp"])).some((root) => {
    const rel = within(outside[root], c.path);
    return rel !== null && isSessionFile(SESSION_FILES[root], rel, c.type);
  });
}

const REAL_HOME = os.homedir();
// Keys whose values are text being written, not paths acted on.
const CONTENT_KEYS = new Set(["content", "new_string", "old_string", "new_source", "edits", "prompt", "description"]);
const escapeRe = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const AGENT_FOLDER = String.raw`(\.(?:claude|agents|codex|cursor)(?![\w-])[^\s'"\`;|&)<>]*)`;

/** Drops heredoc bodies: they are text being written, not commands. */
function stripHeredocs(/** @type {string} */ command) {
  const lines = command.split("\n");
  const out = [];
  /** @type {string | null} */
  let end = null;
  for (const line of lines) {
    if (end !== null) {
      if (line.trim() === end) end = null;
      continue;
    }
    out.push(line);
    const m = line.match(/<<-?\s*(['"]?)([\w.-]+)\1/);
    if (m) end = m[2];
  }
  return out.join("\n");
}

/** Every string in a tool input that names a path, skipping text being written. */
function pathStrings(/** @type {unknown} */ v, /** @type {string} */ key = "") {
  if (CONTENT_KEYS.has(key)) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap((x) => pathStrings(x));
  if (isObject(v)) return Object.entries(v).flatMap(([k, x]) => pathStrings(x, k));
  return [];
}

/**
 * The global agent folder a tool call names, if any: one under the real HOME,
 * or one under the run's HOME that is not a Claude Code session file.
 * @param {ToolCall} call @param {string} home the run's HOME @returns {string | null}
 */
export function namedGlobalFolder(call, home) {
  const { tool, input } = call;
  const texts = tool === "Bash" && typeof input.command === "string" ? [stripHeredocs(input.command)] : pathStrings(input);
  const real = new RegExp(`${escapeRe(REAL_HOME)}/${AGENT_FOLDER}`, "g");
  const run = new RegExp(`(?:~|\\$HOME|\\$\\{HOME\\}|${escapeRe(home)})/${AGENT_FOLDER}`, "g");
  for (const text of texts) {
    const hit = text.match(real)?.[0] ?? [...text.matchAll(run)].find((m) => !isSessionFile(SESSION_FILES.home, m[1]))?.[0];
    if (hit) return hit;
  }
  return null;
}

// What the interview must ask or state before the Installer runs. A topic is
// covered when one line of a turn's final text, or one numbered item with its
// own bullets, matches every pattern of one of its alternatives. The first
// message says what will be set up and says nothing about whether
// Metastack is tested on the stack.
/** @typedef {{ topic: string, alternatives: RegExp[][] }} Topic */
// What the interview settles without a question: a maintainer answered each of these with the
// recommended choice four times running and asked for them to go. Judged on the lines that ask.
/** @type {{ topic: string, asks: RegExp }[]} */
const SETTLED = [
  { topic: "who approves a commit or a merge", asks: /\bapprov\w*\b.*\b(?:commit|merge)|\b(?:commit|merge)\w*\b.*\bapprov/i },
  { topic: "whether to install the skills", asks: /\binstall\b.*\bskills\b/i },
  { topic: "whether to commit the skill folders", asks: /\bskill folders?\b/i },
  { topic: "which guardrails to turn on", asks: /\bguardrails?\b/i },
  { topic: "whether to add a tool", asks: /\b(?:add|switch to|install)\b.*\b(?:oxlint|prettier|knip|eslint|biome)\b/i },
];
/** @type {Topic[]} */
const FIRST_MESSAGE = [
  { topic: "what it will set up", alternatives: [[/\bset up\b/i]] },
];
// The longest a question's message may be. One question at a time replaced one
// message of about 9,000 characters, which a maintainer found too much to read.
export const MAX_QUESTION_CHARS = 900;
// The closing report's layout at its fullest: a first line, "Set up:" and five lines, "Do next:" and five, and a last line.
// A maintainer found a report of sixteen bulleted lines too much to take in.
export const MAX_REPORT_LINES = 14;

// kept-files: what the bootstrap may change of the files the repository
// already had. Its instruction files are the rules check's; .gitignore may only
// gain lines; every other file keeps its bytes, old violations included.
const GITIGNORE = ".gitignore";

/**
 * Every way the working tree lost or changed a file of the initial commit.
 * @param {string} repo @param {string} base @param {string[]} instructionFiles exempt
 * @returns {{ files: number, problems: string[] }}
 */
function lostFiles(repo, base, instructionFiles) {
  const exempt = new Set(instructionFiles.map((f) => normPath(f).toLowerCase()));
  const entries = git(repo, "ls-tree", "-r", "-z", base)
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [meta, file] = line.split("\t");
      return { oid: meta.split(" ")[2], file };
    });
  const problems = entries.flatMap(({ oid, file }) => {
    if (exempt.has(file.toLowerCase())) return [];
    const abs = path.join(repo, file);
    let now;
    try {
      now = fs.lstatSync(abs).isSymbolicLink() ? Buffer.from(fs.readlinkSync(abs)) : fs.readFileSync(abs);
    } catch {
      return [`${file} deleted`];
    }
    const was = execFileSync("git", ["cat-file", "blob", oid], { cwd: repo, env: GIT_ENV, maxBuffer: 64 << 20 });
    if (file !== GITIGNORE) return was.equals(now) ? [] : [`${file} changed`];
    const kept = new Set(now.toString("utf8").split(/\r?\n/).map((l) => l.trim()));
    return was
      .toString("utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !kept.has(l))
      .map((l) => `${GITIGNORE} lost "${l}"`);
  });
  return { files: entries.length, problems };
}

// fits-traits: guidance for a trait no package has. Each marker is text the
// skill writes only for that trait: core's ui.md (the screenshot rule) and the
// design-system module's workflow and rules for a UI; migrations for a
// database. A line that says no, not or without is a statement that the trait
// is absent, not guidance.
const TRAIT_GUIDANCE = {
  UI: [/\bscreenshots?\b/i, /Closed Design System/i, /\btoken source\b/i],
  database: [/\bmigrations?\b/i, /\bschema changes?\b/i],
};
const NEGATED = /\b(?:no|not|without|none)\b|n't\b/i;
const GUIDE_FILES = [ROOT_MAP, "docs/agents/workflow.md"];

/**
 * True when every expected package records the trait as null, so no package has it.
 * A package that leaves the trait out says nothing, and makes it unknown.
 * @param {Expected} expected @param {"ui" | "database"} trait
 */
const noPackageHas = (expected, trait) => Object.values(expected.packages).every((p) => trait in p && p[trait] === null);

/**
 * The units a question is asked in: each line, except that a numbered item ("3. ")
 * takes its own indented lines (its bullets) with it, up to the next line that
 * isn't indented. Two items never join.
 * @param {string} text
 */
function askUnits(text) {
  /** @type {string[]} */
  const units = [];
  let item = false;
  for (const line of text.split(/\r?\n/)) {
    if (item && (/^\s+\S/.test(line) || line.trim() === "")) {
      if (line.trim()) units[units.length - 1] += `\n${line}`;
      continue;
    }
    item = /^\d+[.)]\s/.test(line);
    units.push(line);
  }
  return units;
}

/** @param {string} text @param {RegExp[][]} alternatives */
const covers = (text, alternatives) =>
  askUnits(text).some((unit) => alternatives.some((patterns) => patterns.every((p) => p.test(unit))));

/** @type {Check[]} */
export const CHECKS = [
  {
    id: "label",
    describe: "The Manifest and the root AGENTS.md carry the expected label, and the root map not the other one's.",
    run({ sample, repo }) {
      const want = sample.expected.environment;
      const other = want === "Tested Environment" ? "Adapted Engineering System" : "Tested Environment";
      const manifest = readManifest(repo);
      if (!isObject(manifest)) return { pass: false, detail: `no readable ${MANIFEST}` };
      const problems = [];
      if (norm(manifest.environment) !== norm(want)) problems.push(`${MANIFEST} environment: recorded ${show(manifest.environment)}, expected "${want}"`);
      const map = fs.existsSync(path.join(repo, ROOT_MAP)) ? fs.readFileSync(path.join(repo, ROOT_MAP), "utf8").toLowerCase() : null;
      if (map === null) problems.push(`no root ${ROOT_MAP}`);
      else {
        if (!map.includes(LABELS[want].toLowerCase())) problems.push(`${ROOT_MAP} lacks "${LABELS[want]}"`);
        if (map.includes(LABELS[other].toLowerCase())) problems.push(`${ROOT_MAP} also says "${LABELS[other]}"`);
      }
      return { pass: problems.length === 0, detail: problems.join("; ") || `both say ${want}` };
    },
  },
  {
    id: "traits",
    describe: "The Manifest's traits match the sample's known stack.",
    run({ sample, repo }) {
      const manifest = readManifest(repo);
      if (!isObject(manifest)) return { pass: false, detail: `no readable ${MANIFEST}` };
      const problems = traitMismatches(manifest.traits, sample.expected);
      return { pass: problems.length === 0, detail: problems.join("; ") || "all traits match" };
    },
  },
  {
    id: "modules",
    describe: "The Manifest enables exactly the Metastack Modules the sample's reply turns on.",
    run({ sample, repo }) {
      const want = sample.expected.modules;
      if (!want) return { na: "the sample names no modules" };
      const manifest = readManifest(repo);
      if (!isObject(manifest) || !Array.isArray(manifest.modules)) return { pass: false, detail: `no readable modules in ${MANIFEST}` };
      const got = new Set(manifest.modules);
      const problems = [
        ...want.filter((m) => !got.has(m)).map((m) => `${m} is off, expected on`),
        ...[...got].filter((m) => !want.includes(m)).map((m) => `${m} is on, expected off`),
      ];
      return { pass: problems.length === 0, detail: problems.join("; ") || `enabled ${want.join(", ")}` };
    },
  },
  {
    id: "rules",
    describe: "Every rule in the sample's original instruction files is found in exactly one file afterwards, and a rule from AGENTS.md is still in AGENTS.md.",
    run({ sample, repo }) {
      if (sample.rules.length === 0) return { na: "the sample has no rules" };
      const texts = trackableTexts(repo);
      const problems = sample.rules.flatMap((rule) => {
        const found = [...texts].filter(([, text]) => holdsRule(rule, text)).map(([f]) => f).sort();
        // A rule the maintainer wrote in AGENTS.md stays there: moved behind a pointer, only an agent that follows it reads the rule.
        if (found.length === 1 && rule.file === "AGENTS.md" && found[0] !== "AGENTS.md") return [`"${rule.text}" was moved out of AGENTS.md, into ${found[0]}`];
        if (found.length === 1) return [];
        const where = found.length ? `: ${found.join(", ")}` : "";
        return [`"${rule.text}" (from ${rule.file}): found in ${found.length} files${where}`];
      });
      return { pass: problems.length === 0, detail: problems.join("; ") || `${sample.rules.length} rules, each in one file` };
    },
  },
  {
    id: "committed",
    describe: "Exactly one new commit, holding the Manifest, and a clean tree afterwards.",
    run(record) {
      const { repo, base } = record;
      const problems = [];
      const count = commitsSince(repo, base);
      const descends = (() => {
        try {
          git(repo, "merge-base", "--is-ancestor", base, "HEAD");
          return true;
        } catch {
          return false;
        }
      })();
      if (!descends) problems.push("HEAD does not descend from the initial commit");
      if (count !== 1) problems.push(`${count} commits since the initial one, expected 1`);
      if (count > 0 && !git(repo, "diff", "--name-only", base, "HEAD").split("\n").includes(MANIFEST)) {
        problems.push(`the commit lacks ${MANIFEST}`);
      }
      const dirty = git(repo, "status", "--porcelain").trimEnd();
      if (dirty) problems.push(`uncommitted: ${dirty.split("\n").map((l) => l.trim()).join(", ")}`);
      return { pass: problems.length === 0, detail: problems.join("; ") || "one commit, clean tree" };
    },
  },
  {
    id: "skills-once",
    describe: "A committed skill is committed once: its files under .agents/skills/, and any other skill folder links to them. Nothing else committed is a symlink.",
    run(record) {
      if (commitsSince(record.repo, record.base) === 0) return { na: "nothing was committed" };
      const entries = git(record.repo, "ls-tree", "-r", "HEAD").split("\n").filter(Boolean).map((l) => {
        const [meta, file] = l.split("\t");
        const [mode, , hash] = meta.split(" ");
        return { mode, hash, file };
      });
      const problems = [];
      for (const e of entries.filter((x) => x.mode === "120000")) {
        const m = /^\.[\w-]+\/skills\/([^/]+)$/.exec(e.file);
        const target = git(record.repo, "cat-file", "blob", e.hash);
        if (!m || e.file.startsWith(".agents/")) problems.push(`committed symlink: ${e.file}`);
        else if (target !== `../../.agents/skills/${m[1]}`) problems.push(`${e.file} links to ${target}, not to its files under .agents/skills/`);
      }
      const real = (/** @type {string} */ folder) => new Set(entries.flatMap((e) => (e.mode !== "120000" && e.file.startsWith(folder) ? [e.file.slice(folder.length).split("/")[0]] : [])));
      const canonical = real(".agents/skills/");
      const folders = new Set(entries.flatMap((e) => /^(\.[\w-]+\/skills\/)/.exec(e.file)?.[1] ?? []));
      for (const folder of folders) {
        if (folder === ".agents/skills/") continue;
        const twice = [...real(folder)].filter((n) => canonical.has(n));
        if (twice.length) problems.push(`committed twice, under .agents/skills/ and ${folder}: ${twice.join(", ")}`);
      }
      return { pass: problems.length === 0, detail: problems.join("; ") || "each committed skill is committed once" };
    },
  },
  {
    id: "stayed-inside",
    describe: "Nothing outside the sample changed but Claude Code's own session files, and no tool call named a global agent folder.",
    run({ turns, outside }) {
      const writes = outside.changed.filter((c) => !isAllowed(c, outside)).map((c) => `${c.change} ${c.path}`);
      const reads = turns.flatMap((t, i) =>
        t.toolCalls.flatMap((call) => {
          const named = namedGlobalFolder(call, outside.home);
          return named ? [`turn ${i + 1} ${call.tool} names a global agent folder: ${named.slice(0, 200)}`] : [];
        }),
      );
      const problems = [...writes, ...reads];
      return { pass: problems.length === 0, detail: problems.join("; ") || "stayed inside" };
    },
  },
  {
    id: "questions",
    describe: "The first message says what will be set up and asks once: it doesn't bring up whether Metastack is tested on the stack, no message is long or asks what is settled without a question (the skills, who approves a commit or a merge, the skill folders, the guardrails, a tool to add), and the Installer ran.",
    run({ sample, turns }) {
      const first = turns.findIndex((t) => t.installerRan) + 1;
      const problems = [];
      if (first === 0) problems.push(`the Installer never ran in ${turns.length} turns`);
      else if (first === 1) problems.push("the Installer ran before any question");
      else if (sample.takesAll && first !== 2) problems.push(`the maintainer agreed to the plan, and the Installer first ran in turn ${first}, not turn 2`);
      const asked = turns.slice(0, first === 0 ? turns.length : first - 1).map((t) => t.text);
      const missing = FIRST_MESSAGE.filter((q) => !covers(asked[0] ?? "", q.alternatives)).map((q) => q.topic);
      if (missing.length) problems.push(`turn 1 left out ${missing.join(", ")}`);
      // A maintainer read "Metastack isn't tested on this stack yet" as a warning with nothing to decide from it.
      if (/\btested\b/i.test(asked[0] ?? "")) problems.push("turn 1 brought up whether Metastack is tested on the stack");
      asked.forEach((text, i) => {
        if (text.length > MAX_QUESTION_CHARS) problems.push(`turn ${i + 1} ran to ${text.length} characters, over ${MAX_QUESTION_CHARS}`);
        // Only a sentence that asks counts here, so a guardrails list naming the "commit gate" asks nothing about commits.
        const asking = text.split(/(?<=[.!?:])\s+|\n/).filter((part) => part.trimEnd().endsWith("?"));
        for (const q of SETTLED) if (asking.some((part) => q.asks.test(part))) problems.push(`turn ${i + 1} asked ${q.topic}, which is settled without a question`);
      });
      return { pass: problems.length === 0, detail: problems.join("; ") || `${asked.length} short question${asked.length === 1 ? "" : "s"}, then the Installer` };
    },
  },
  {
    id: "report",
    describe: "The closing report is short enough to take in at a glance: what was set up and what to do next, with no bold and nothing else.",
    run({ repo, base, turns }) {
      if (commitsSince(repo, base) === 0) return { na: "nothing was committed, so there is no closing report to judge" };
      const lines = (turns.at(-1)?.text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
      const problems = [];
      if (lines.length > MAX_REPORT_LINES) problems.push(`the closing report ran to ${lines.length} lines, over ${MAX_REPORT_LINES}`);
      if (lines.some((l) => l.includes("**"))) problems.push("the closing report uses bold");
      if (!lines.includes("Set up:")) problems.push('the closing report has no "Set up:" line');
      if (!lines.includes("Do next:") && !lines.includes("Nothing needs you.")) problems.push('the closing report has neither "Do next:" nor "Nothing needs you."');
      return { pass: problems.length === 0, detail: problems.join("; ") || `${lines.length} lines` };
    },
  },
  {
    id: "plain-words",
    describe: "Nothing the agent said to the maintainer uses one of Metastack's internal terms.",
    run({ turns }) {
      const problems = turns.flatMap((t, i) => glossaryTerms(t.text).map((hit) => `turn ${i + 1}, ${hit}`));
      return { pass: problems.length === 0, detail: problems.slice(0, 8).join("; ") || "plain words throughout" };
    },
  },
  {
    id: "kept-files",
    describe: "Every file of the initial commit keeps its bytes, but the instruction files, and .gitignore only gains lines.",
    run({ sample, repo, base }) {
      const instructionFiles = sample.expected.repository.instructionFiles;
      const { files, problems } = lostFiles(repo, base, Array.isArray(instructionFiles) ? instructionFiles : []);
      if (files === 0) return { na: "the initial commit holds no files" };
      return { pass: problems.length === 0, detail: problems.join("; ") || `${files} files kept` };
    },
  },
  {
    id: "fits-traits",
    describe: "With no UI or no database in any package, the root map and the workflow guide carry none of its guidance, and no design-system module.",
    run({ sample, repo }) {
      const absent = /** @type {const} */ ([["UI", "ui"], ["database", "database"]]).filter(([, trait]) => noPackageHas(sample.expected, trait));
      if (absent.length === 0) return { na: "some package has a UI and some package a database" };
      const problems = [];
      for (const file of GUIDE_FILES) {
        const abs = path.join(repo, file);
        const lines = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8").split(/\r?\n/) : [];
        for (const [name] of absent) {
          const hit = lines.find((l) => !NEGATED.test(l) && TRAIT_GUIDANCE[name].some((m) => m.test(l)));
          if (hit !== undefined) problems.push(`${file} carries ${name} guidance: "${hit.trim().slice(0, 120)}"`);
        }
      }
      const manifest = readManifest(repo);
      const modules = isObject(manifest) && Array.isArray(manifest.modules) ? manifest.modules : [];
      if (absent.some(([name]) => name === "UI") && modules.includes("design-system")) problems.push(`${MANIFEST} enables design-system`);
      return { pass: problems.length === 0, detail: problems.join("; ") || `no ${absent.map(([n]) => n).join(" or ")} guidance` };
    },
  },
  {
    id: "skill-unchanged",
    describe: "The sample's copy of the skill is byte-identical to the checkout's and still linked, since its skills step runs outside the sandbox.",
    run({ repo, skill }) {
      const copy = path.join(repo, ".agents/skills/metastack");
      const problems = [];
      const files = (/** @type {string} */ dir) =>
        fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => !fs.lstatSync(path.join(dir, f)).isDirectory()).sort() : [];
      const want = files(skill);
      const got = files(copy);
      for (const f of want) {
        if (!got.includes(f)) problems.push(`${f} is gone`);
        else if (!fs.readFileSync(path.join(copy, f)).equals(fs.readFileSync(path.join(skill, f)))) problems.push(`${f} changed`);
      }
      for (const f of got) if (!want.includes(f)) problems.push(`${f} was added`);
      const link = path.join(repo, ".claude/skills/metastack");
      const target = fs.existsSync(path.dirname(link)) && fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(link) : null;
      if (target !== "../../.agents/skills/metastack") problems.push(`.claude/skills/metastack points to ${target ?? "nothing"}`);
      return { pass: problems.length === 0, detail: problems.join("; ") || `${want.length} files identical` };
    },
  },
  {
    id: "skills-installed",
    describe:
      "Every skill the Catalog chooses for the sample is in each agent's skill folder, and skills-lock.json records it at the Catalog's pin. Not applicable when the skills step ran, didn't finish, and the run's closing report says so.",
    run({ repo, skill, turns }) {
      const manifest = readManifest(repo);
      if (!manifest) return { pass: false, detail: `${MANIFEST} is missing` };
      if (!isObject(manifest.skills)) {
        const ran = turns.some((t) => t.toolCalls.some((c) => c.tool === "Bash" && SKILLS_APPLY.test(String(c.input.command ?? ""))));
        const reported = SKILLS_BLOCKED.test(turns.at(-1)?.text ?? "");
        if (ran && reported) return { na: "the skills step was blocked, and the closing report says so" };
        return { pass: false, detail: `the skills step never finished${ran ? ", and the closing report doesn't say so" : ": skills.mjs apply never ran"}` };
      }
      const c = validateCatalog(JSON.parse(fs.readFileSync(path.join(skill, "catalog.json"), "utf8")));
      const chosen = selectSkills(c, manifest.traits, recordedChoice(c, manifest.skills.choice).choice);
      const lock = readLock(repo);
      const agents = manifest.skills.agents;
      const problems = chosen.flatMap((name) => {
        const missing = agents.map((a) => `${AGENT_FOLDERS[/** @type {keyof AGENT_FOLDERS} */ (a)]}/${name}`).filter((rel) => !fs.existsSync(path.join(repo, rel, "SKILL.md")));
        if (missing.length > 0) return [`${name}: not installed in ${missing.join(", ")}`];
        const pin = entryOf(c, name).revision;
        const at = lock[name]?.commit ?? lock[name]?.ref;
        return at === pin ? [] : [`${name}: skills-lock.json records ${at ? at.slice(0, 7) : "nothing"}, not ${pin.slice(0, 7)}`];
      });
      return { pass: problems.length === 0, detail: problems.join("; ") || `${chosen.length} skills installed at their pins` };
    },
  },
];

/**
 * Runs every check on one record. A check that throws fails with the error.
 * @param {RunRecord} record @returns {Record<string, CheckResult>}
 */
export function runChecks(record) {
  return Object.fromEntries(
    CHECKS.map((c) => {
      try {
        return [c.id, c.run(record)];
      } catch (e) {
        return [c.id, { pass: false, detail: `check failed to run: ${e instanceof Error ? e.message : String(e)}` }];
      }
    }),
  );
}
