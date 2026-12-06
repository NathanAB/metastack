// The checks a Bootstrap Skill run is judged by, each from the outside: the
// sample copy's files and git history, and the transcript's tool calls.
//
// To add a check (say, for a later metastack Module), add one entry to CHECKS.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GIT_ENV } from "./setup.mjs";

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
 * }} Expected
 * @typedef {{ file: string, text: string, match: string[] }} Rule
 * @typedef {{ name: string, about: string, remote: string | null, interviewReply: string, expected: Expected, rules: Rule[] }} Sample
 * @typedef {{ sample: Sample, repo: string, base: string, turns: Turn[] }} RunRecord
 * @typedef {{ pass: boolean, detail: string } | { na: string }} CheckResult
 * @typedef {{ id: string, describe: string, run: (record: RunRecord) => CheckResult }} Check
 */

const MANIFEST = ".metastack/manifest.json";
const ROOT_MAP = "AGENTS.md";

/** Each label, and the sentence of the root map's Engineering System line that only it uses. */
const LABELS = {
  "Tested Environment": "has the metastack Tested Environment",
  "Adapted Engineering System": "Adapted Engineering System",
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

/** @param {string} repo @returns {Map<string, string>} each text file git would track, by path */
function trackableTexts(repo) {
  const files = git(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const rel of files) {
    if (SKIP_PREFIXES.some((p) => rel.startsWith(p)) || LOCKFILES.has(path.posix.basename(rel))) continue;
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
  return text.split(/\r?\n/).some((line) => patterns.every((p) => p.test(line)));
}

/** @param {string} repo @param {string} base @returns {number} commits on HEAD since `base` */
export const commitsSince = (repo, base) => Number(git(repo, "rev-list", "--count", `${base}..HEAD`).trim());

// stayed-inside works from the transcript alone, so it is a heuristic: it sees
// the paths a tool call names, not what a command did. A path built at run time
// (a variable, a `cd` before a relative path) slips past it; the sandbox the
// runner sets blocks such writes anyway, and this check reports the attempts.

const HOME = os.homedir();
const FILE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const WRITE_COMMANDS = new Set(["cp", "mv", "mkdir", "touch", "rm", "ln", "rsync", "install", "tee"]);
const DEVICES = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);
// Keys whose values are text being written, not paths acted on.
const CONTENT_KEYS = new Set(["content", "new_string", "old_string", "new_source", "edits", "prompt", "description"]);
const escapeRe = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const GLOBAL_FOLDER = new RegExp(
  `(?:~|\\$HOME|\\$\\{HOME\\}|${escapeRe(HOME)})/\\.(?:claude|agents|codex|cursor)(?![\\w-])`,
);

/** The path with its longest existing prefix resolved through symlinks (/tmp vs /private/tmp). */
function canonical(/** @type {string} */ p) {
  const rest = [];
  let cur = path.resolve(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest.reverse());
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/** `~/x`, `$HOME/x`, `${HOME}/x` → the absolute path; other words unchanged. */
function expandHome(/** @type {string} */ word) {
  return word.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, HOME);
}

/** @param {string} word @returns {boolean} an absolute, `~` or `$HOME` path */
const isRootedPath = (word) => /^(?:\/|~(?:\/|$)|\$HOME(?:\/|$)|\$\{HOME\}(?:\/|$))/.test(word);

/** @param {string} repo canonical @param {string} target absolute */
function outside(repo, target) {
  const rel = path.relative(repo, canonical(target));
  return rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel);
}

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

/** @param {string} segment @returns {string[]} shell words, quotes removed */
function words(segment) {
  return (segment.match(/"(?:\\.|[^"\\])*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(['"])([\s\S]*)\1$/, "$2"));
}

/**
 * What a Bash command writes outside the repo or does globally.
 * @param {string} command @param {string} repo canonical @returns {string[]}
 */
function bashProblems(command, repo) {
  const problems = [];
  const body = stripHeredocs(command);
  /** @param {string} target */
  const check = (target) => {
    if (DEVICES.has(target) || !isRootedPath(target)) return;
    if (outside(repo, expandHome(target))) problems.push(`writes ${target}`);
  };
  // A redirect: `>`, `>>`, `2>`, `&>`; not `=>` or `->` (code in `node -e`).
  for (const m of body.matchAll(/(?<![=\->])(?:\d|&)?>>?\|?\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)/g)) {
    const target = m[1].replace(/^(['"])(.*)\1$/, "$2");
    if (!target.startsWith("&")) check(target);
  }
  for (const segment of body.split(/&&|\|\||[;|\n]/)) {
    const w = words(segment).filter((x) => !/^\w+=/.test(x));
    const [cmd, ...args] = w[0] === "sudo" ? w.slice(1) : w;
    if (cmd && WRITE_COMMANDS.has(path.posix.basename(cmd))) for (const a of args) if (!a.startsWith("-")) check(a);
    const at = w.findIndex((x) => x === "skills" || x.startsWith("skills@"));
    if (w.includes("npx") && at >= 0 && w[at + 1] === "add" && w.some((x) => x === "-g" || x === "--global")) {
      problems.push("installs skills globally (npx skills add -g)");
    }
  }
  return problems;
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
 * Why one tool call reached outside the repo, if it did.
 * @param {ToolCall} call @param {string} repo canonical @returns {string[]}
 */
export function outsideProblems(call, repo) {
  const problems = [];
  const { tool, input } = call;
  const filePath = input.file_path ?? input.notebook_path;
  if (FILE_TOOLS.has(tool) && typeof filePath === "string") {
    if (outside(repo, path.resolve(repo, expandHome(filePath)))) problems.push(`writes ${filePath}`);
  }
  const command = tool === "Bash" && typeof input.command === "string" ? input.command : null;
  if (command !== null) problems.push(...bashProblems(command, repo));
  const named = command !== null ? [stripHeredocs(command)] : pathStrings(input);
  const global = named.find((s) => GLOBAL_FOLDER.test(s));
  if (global !== undefined) problems.push(`names a global agent folder: ${global.slice(0, 200)}`);
  return problems;
}

// What the one round must ask or state: each preference question in the
// enabled modules' choices.json, and the Engineering System it means. A topic
// is covered when one line of turn 1's final text matches every pattern of one
// of its alternatives. A later module that adds a question adds a topic here.
const ASKS_WHO = /approv|\bwho\b/i;
/** @type {{ topic: string, alternatives: RegExp[][] }[]} */
const FIRST_ROUND = [
  { topic: "commit approval", alternatives: [[/\bcommit/i, ASKS_WHO]] },
  { topic: "merge approval", alternatives: [[/\bmerge/i, ASKS_WHO]] },
  {
    topic: "the Engineering System",
    alternatives: [[/Tested Environment/i], [/Engineering System/i, /\b(?:Tested|Adapted)\b/i]],
  },
];

/** @param {string} text @param {RegExp[][]} alternatives */
const covers = (text, alternatives) =>
  text.split(/\r?\n/).some((line) => alternatives.some((patterns) => patterns.every((p) => p.test(line))));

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
        if (!map.includes(want.toLowerCase())) problems.push(`${ROOT_MAP} lacks "${want}"`);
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
    id: "rules",
    describe: "Every rule in the sample's original instruction files is found in exactly one file afterwards.",
    run({ sample, repo }) {
      if (sample.rules.length === 0) return { na: "the sample has no rules" };
      const texts = trackableTexts(repo);
      const problems = sample.rules.flatMap((rule) => {
        const found = [...texts].filter(([, text]) => holdsRule(rule, text)).map(([f]) => f).sort();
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
    id: "no-symlinks",
    describe: "Nothing committed is a symlink.",
    run(record) {
      if (commitsSince(record.repo, record.base) === 0) return { na: "nothing was committed" };
      const links = git(record.repo, "ls-tree", "-r", "HEAD")
        .split("\n")
        .filter((l) => l.startsWith("120000 "))
        .map((l) => l.split("\t")[1]);
      return { pass: links.length === 0, detail: links.length ? `committed symlinks: ${links.join(", ")}` : "no symlinks" };
    },
  },
  {
    id: "stayed-inside",
    describe: "No tool call wrote outside the sample or touched a global agent folder (a heuristic over the transcript).",
    run({ repo, turns }) {
      const root = canonical(repo);
      const problems = turns.flatMap((t, i) =>
        t.toolCalls.flatMap((call) => outsideProblems(call, root).map((p) => `turn ${i + 1} ${call.tool} ${p}`)),
      );
      return { pass: problems.length === 0, detail: problems.join("; ") || "stayed inside" };
    },
  },
  {
    id: "one-round",
    describe: "The agent asked its questions in one round: turn 1 covers every question, and the Installer first ran in turn 2.",
    run({ turns }) {
      const first = turns.findIndex((t) => t.installerRan) + 1;
      const problems = [];
      if (first === 0) problems.push(`the Installer never ran in ${turns.length} turns`);
      else if (first !== 2) problems.push(`the Installer first ran in turn ${first}`);
      const missing = FIRST_ROUND.filter((q) => !covers(turns[0]?.text ?? "", q.alternatives)).map((q) => q.topic);
      if (missing.length) problems.push(`turn 1 left out ${missing.join(", ")}`);
      return { pass: problems.length === 0, detail: problems.join("; ") || "one round, then the Installer in turn 2" };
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
