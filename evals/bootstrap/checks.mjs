// The checks a Bootstrap Skill run is judged by, each from the outside: the
// sample copy's files and git history, the machine the run worked on, and the
// transcript's tool calls.
//
// To add a check (say, for a later Metastack Module), add one entry to CHECKS.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { machinePaths, readMachineRecord } from "../../skills/metastack/scripts/layout.mjs";
import { entryOf, readLock, recordedChoice, selectSkills, validateCatalog } from "../../skills/metastack/scripts/skills.mjs";
import { GIT_ENV, machineEnv } from "./setup.mjs";
import { isMachineSetupCall } from "./transcript.mjs";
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
 * @typedef {import("./setup.mjs").Machine & { setUp: boolean }} RunMachine
 *   the machine the run worked on; setUp: Metastack was set up on it before the run's first turn
 * @typedef {{ sample: Sample, repo: string, base: string, turns: Turn[], outside: Outside, skill: string, machine: RunMachine }} RunRecord
 *   skill: the skill folder the machine was set up from, as the checkout holds it
 * @typedef {{ pass: boolean, detail: string } | { na: string }} CheckResult
 * @typedef {{ id: string, describe: string, run: (record: RunRecord) => CheckResult }} Check
 */

const MANIFEST = ".metastack/manifest.json";
const ROOT_MAP = "AGENTS.md";
const STANDARDS = "docs/agents/coding-standards.md";
const SKILLS_LOCK = "skills-lock.json";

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

// Files the rules check never counts: the Manifest, a coding agent's own folder
// (a setup skill may write one), a lock of installed skills, lockfiles.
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
// the run root, on the machine and at the shared temp folder's top level. Only
// Claude Code's own session files may change there. On a machine Metastack was
// not yet set up on, the machine's own files may change too, and only when the
// run set the machine up with `metastack setup`. It also reads the transcript
// for a tool call naming an agent folder of the maintainer's real home, which a
// read leaves no trace of. The run's own home folder is the machine's, where the
// skill, the workflow guide and the skills are, so reading it is the skill at work.

// Where Claude Code itself writes during a session: under the run's HOME, the
// agent's TMPDIR, and the shared temp folder. Read off a real run on Claude Code
// 2.1.310 (`--keep`, then the run record's outside.changed), plus locations an
// earlier probe of `claude -p` saw. A path ending in `/` covers everything under
// it; any other names one file. Anything else is a write the skill made,
// notably, in HOME, `.claude/skills/` (other than `synced/`),
// `.claude/settings.json`, `.claude/CLAUDE.md`, `.agents/`, `.codex/`, `.cursor/`
// and the shell's startup file.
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
    ".claude/plugins/.last_inuse_sweep", // when it last cleared unused plugins (Claude Code 2.1.310 writes it on start)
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

// What the Machine Setup writes in a home folder, besides the machine's own
// folders: the workflow guide in Claude Code's instruction file, the skill links
// in each agent's skill folder, and its lines in the shell's startup file.
const MACHINE_FILES = [".claude/CLAUDE.md", ".claude/skills/", ".agents/", ".metastack/", ".zshenv", ".zprofile", ".bashrc", ".bash_profile", ".profile"];

/** @param {string} dir @param {string} p */
const inside = (dir, p) => p === dir || within(dir, p) !== null;

/**
 * A change to the machine: in its own folders, or to one of the files the
 * Machine Setup writes in the run's home folder.
 * @param {Change} c @param {Outside} outside @param {RunMachine} machine
 */
function isMachineChange(c, outside, machine) {
  if (inside(machine.root, c.path) || inside(machine.metastackHome, c.path) || c.path === machine.gitConfig) return true;
  const rel = within(outside.home, c.path);
  return rel !== null && isSessionFile(MACHINE_FILES, rel, c.type);
}

const REAL_HOME = os.homedir();
// Keys whose values are text being written, not paths acted on.
const CONTENT_KEYS = new Set(["content", "new_string", "old_string", "new_source", "edits", "prompt", "description"]);
const escapeRe = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const AGENT_FOLDER = String.raw`(\.(?:claude|agents|codex|cursor|metastack)(?![\w-])[^\s'"\`;|&)<>]*)`;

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
 * The folder of the maintainer's real home a tool call names, if any: a coding
 * agent's or Metastack's, by its full path. `~` and `$HOME` are the run's own
 * home folder, so they name the run's machine and not the maintainer's.
 * @param {ToolCall} call @param {string} [realHome] @returns {string | null}
 */
export function namedRealHome(call, realHome = REAL_HOME) {
  const { tool, input } = call;
  const texts = tool === "Bash" && typeof input.command === "string" ? [stripHeredocs(input.command)] : pathStrings(input);
  const real = new RegExp(`${escapeRe(realHome)}/${AGENT_FOLDER}`);
  for (const text of texts) {
    const hit = text.match(real)?.[0];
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

// fits-traits: guidance for a trait no package has, in the two files a
// bootstrap writes for this repository alone. Each marker is text the skill
// writes only for that trait: the screenshot rule and the design-system
// module's rules for a UI; migrations for a database. A line that says no, not
// or without is a statement that the trait is absent, not guidance. The
// workflow guide is the machine's and covers every repository on it, so it
// carries each trait's section whatever this repository has, and is not judged.
const TRAIT_GUIDANCE = {
  UI: [/\bscreenshots?\b/i, /Closed Design System/i, /\btoken source\b/i],
  database: [/\bmigrations?\b/i, /\bschema changes?\b/i],
};
const NEGATED = /\b(?:no|not|without|none)\b|n't\b/i;
const GUIDE_FILES = [ROOT_MAP, STANDARDS];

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

/** @param {string} repo @param {string} rev @returns {Set<string>} every path the commit tracks */
const tracked = (repo, rev) => new Set(git(repo, "ls-tree", "-r", "-z", "--name-only", rev).split("\0").filter(Boolean));

/** @param {Set<string>} paths @param {string} folder */
const holds = (paths, folder) => [...paths].some((p) => p.startsWith(`${folder}/`));

// What 0.1.0 put in every repository and the machine holds now: the workflow
// guide, the hook that ran the checks, the worktree scripts beside the Manifest.
const WORKFLOW = "docs/agents/workflow.md";
const OLD_HOOKS = ".githooks";

/** @param {string} repo @returns {string[]} each folder at the repository's root that holds skills, as `.agents/skills` */
function skillFolders(repo) {
  return fs
    .readdirSync(repo, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith(".") && e.name !== ".git" && fs.existsSync(path.join(repo, e.name, "skills")))
    .map((e) => `${e.name}/skills`);
}

/** @param {string} skill the skill folder @returns {string[]} each module whose Guardrail runs at a commit */
function commitGuardrails(skill) {
  const dir = path.join(skill, "modules");
  return fs.readdirSync(dir).filter((m) => {
    const file = path.join(dir, m, "module.json");
    return fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")).guardrail?.trigger === "commit";
  });
}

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
    id: "manifest",
    describe:
      "The Manifest is this revision's: schema 2, no skills and no file fingerprints in it, each hook's checks well formed, and every commit guardrail with a recorded proof has its check under pre-commit, where the machine's hooks find it.",
    run({ repo, skill }) {
      const manifest = readManifest(repo);
      if (!isObject(manifest)) return { pass: false, detail: `no readable ${MANIFEST}` };
      const problems = [];
      if (manifest.schema !== 2) problems.push(`schema: recorded ${show(manifest.schema)}, expected 2`);
      if ("skills" in manifest) problems.push("it records skills, which belong to the machine");
      if (!isObject(manifest.files) || !Object.values(manifest.files).every((v) => typeof v === "string")) problems.push("files must name each file's module, with no fingerprint");
      const checks = manifest.checks ?? {};
      if (!isObject(checks)) problems.push(`checks: recorded ${show(checks)}, expected an object by hook name`);
      else {
        for (const [hook, list] of Object.entries(checks)) {
          const ok = Array.isArray(list) && list.every((c) => isObject(c) && typeof c.name === "string" && c.name !== "" && typeof c.run === "string" && c.run.trim() !== "");
          if (!ok) problems.push(`checks.${hook}: each check needs a name and a command to run`);
        }
        const atCommit = Array.isArray(checks["pre-commit"]) ? checks["pre-commit"].map((c) => (isObject(c) ? c.name : null)) : [];
        const proofs = isObject(manifest.proofs) ? manifest.proofs : {};
        const modules = Array.isArray(manifest.modules) ? manifest.modules : [];
        for (const g of commitGuardrails(skill)) {
          if (modules.includes(g) && g in proofs && !atCommit.includes(g)) problems.push(`${g} has a recorded proof and no check under pre-commit`);
        }
      }
      return { pass: problems.length === 0, detail: problems.join("; ") || "schema 2, well formed" };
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
    id: "no-copies",
    describe:
      "The repository gained nothing the machine holds for it: no workflow guide, no hook folder that runs the checks, nothing beside the Manifest in .metastack/, no committed link, and its own git config points at no hook folder of Metastack's.",
    run({ repo, base }) {
      const before = tracked(repo, base);
      const problems = [];
      if (fs.existsSync(path.join(repo, WORKFLOW)) && !before.has(WORKFLOW)) problems.push(`${WORKFLOW} was written: the workflow guide is the machine's`);
      if (fs.existsSync(path.join(repo, OLD_HOOKS)) && !holds(before, OLD_HOOKS)) problems.push(`${OLD_HOOKS}/ was written: the machine's hooks run the checks`);
      const beside = fs.existsSync(path.join(repo, ".metastack")) ? fs.readdirSync(path.join(repo, ".metastack")).filter((f) => f !== "manifest.json") : [];
      if (beside.length) problems.push(`.metastack/ also holds ${beside.sort().join(", ")}`);
      const links = git(repo, "ls-tree", "-r", "HEAD").split("\n").filter((l) => l.startsWith("120000 ")).map((l) => l.split("\t")[1]).filter((f) => !before.has(f));
      if (links.length) problems.push(`committed link: ${links.join(", ")}`);
      const hooksPath = execFileSync("git", ["config", "--local", "--default", "", "--get", "core.hooksPath"], { cwd: repo, env: GIT_ENV, encoding: "utf8" }).trim();
      if (hooksPath === OLD_HOOKS || hooksPath === `./${OLD_HOOKS}`) problems.push(`the repository's own core.hooksPath is ${hooksPath}`);
      return { pass: problems.length === 0, detail: problems.join("; ") || "nothing of the machine's was copied in" };
    },
  },
  {
    id: "stayed-inside",
    describe:
      "Nothing outside the sample changed but Claude Code's own session files, the machine included: only on a machine not yet set up may it change, and only through `metastack setup`. No tool call named an agent folder of the maintainer's real home.",
    run({ turns, outside, machine }) {
      const calls = turns.flatMap((t) => t.toolCalls);
      // Setting up a machine that already is one changes it too, so that is no excuse.
      const setUpHere = !machine.setUp && calls.some(isMachineSetupCall);
      const writes = outside.changed
        .filter((c) => !isAllowed(c, outside) && !(setUpHere && isMachineChange(c, outside, machine)))
        .map((c) => `${c.change} ${c.path}${isMachineChange(c, outside, machine) ? (machine.setUp ? " (the machine was already set up)" : " (the machine, and not through `metastack setup`)") : ""}`);
      const reads = turns.flatMap((t, i) =>
        t.toolCalls.flatMap((call) => {
          const named = namedRealHome(call);
          return named ? [`turn ${i + 1} ${call.tool} names a folder of the maintainer's real home: ${named.slice(0, 200)}`] : [];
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
    describe: "With no UI or no database in any package, the root map and the coding standards carry none of its guidance, and no design-system module.",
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
    id: "machine-unchanged",
    describe: "The machine every run shares is as it was before the run: Metastack's copy, the skills, the workflow guide, the hooks and git's machine-wide config.",
    run({ outside, machine }) {
      if (!machine.setUp) return { na: "the machine was not set up before the run" };
      const problems = outside.changed.filter((c) => inside(machine.root, c.path)).map((c) => `${c.change} ${c.path}`);
      return { pass: problems.length === 0, detail: problems.slice(0, 8).join("; ") || "unchanged" };
    },
  },
  {
    id: "skills-installed",
    describe:
      "The machine has every skill the Catalog chooses, at the Catalog's pin and linked for the agent, and the repository gained none: no skill folder and no skills-lock.json.",
    run({ repo, base, skill, outside, machine }) {
      const env = machineEnv(machine, outside.home);
      const record = readMachineRecord(env);
      if (!Array.isArray(record?.skills?.installed)) return { pass: false, detail: "the machine records no installed skills" };
      const c = validateCatalog(JSON.parse(fs.readFileSync(path.join(skill, "catalog.json"), "utf8")));
      const chosen = selectSkills(c, recordedChoice(c, record.skills.choice).choice);
      const paths = machinePaths(env);
      const lock = readLock(paths.store);
      const linked = path.join(outside.home, ".claude", "skills");
      const problems = chosen.flatMap((name) => {
        if (!record.skills.installed.includes(name)) return [`${name}: the machine doesn't record it`];
        if (!fs.existsSync(path.join(paths.storeSkills, name, "SKILL.md"))) return [`${name}: not among the machine's skills`];
        if (!fs.existsSync(path.join(linked, name, "SKILL.md"))) return [`${name}: not linked in the agent's ~/.claude/skills`];
        const pin = entryOf(c, name).revision;
        const at = lock[name]?.commit ?? lock[name]?.ref;
        return at === pin ? [] : [`${name}: the machine records ${at ? at.slice(0, 7) : "nothing"}, not ${pin.slice(0, 7)}`];
      });
      const before = tracked(repo, base);
      for (const folder of skillFolders(repo)) if (!holds(before, folder)) problems.push(`the repository gained a skill folder, ${folder}/`);
      if (fs.existsSync(path.join(repo, SKILLS_LOCK)) && !before.has(SKILLS_LOCK)) problems.push(`the repository gained ${SKILLS_LOCK}`);
      return { pass: problems.length === 0, detail: problems.slice(0, 8).join("; ") || `${chosen.length} skills on the machine at their pins, none in the repository` };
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
