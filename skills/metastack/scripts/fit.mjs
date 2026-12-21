#!/usr/bin/env node
// Fits a Guardrail's tools to the code that is already in a repository, so the Bootstrap
// Skill reads one JSON answer instead of measuring, trying and counting by hand.
// Run from the repository:
//
//   node <skill folder>/scripts/fit.mjs style
//   node <skill folder>/scripts/fit.mjs format-size
//   node <skill folder>/scripts/fit.mjs baseline oxlint | knip
//   node <skill folder>/scripts/fit.mjs hook commit-gate | secret-safety
//
// style reads the tracked source files and prints the formatter settings most of the code
// already follows, the lines for the formatter's ignore file, and the folders that hold data.
// format-size asks the repository's own Prettier what a whole-repository format would change,
// in memory: it writes nothing, so there is no trial run to undo.
// baseline runs the repository's own oxlint or knip and prints its existing findings as the
// config that lets them pass, with the count a Proof's `baselines` records.
// hook prints a module's example commit check in the repository's package manager's
// commands, as the `checks` entry the Installer's answers take.
//
// Every command prints one JSON object on stdout, and none writes a file.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const USAGE = "usage: fit.mjs style  |  format-size  |  baseline oxlint|knip  |  hook commit-gate|secret-safety";
const PACKAGE = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

class Exit extends Error {
  constructor(/** @type {number} */ code, /** @type {string} */ message) {
    super(message);
    this.code = code;
  }
}

/** Source the width and style are measured on. Markup files count for width only: their quotes are HTML's. */
const SCRIPT = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"]);
const MARKUP = new Set(["astro", "vue", "svelte"]);
const DATA = new Set(["json", "jsonl", "ndjson", "csv", "tsv"]);
/** Read only to tell a generated file: a formatter would rewrite it, and the next build would undo that. */
const STYLES = new Set(["css", "scss", "less"]);
/** How much of a file is read to see whether it says it is generated. */
const HEAD_CHARS = 400;
/** Folders Metastack, its tools and the coding agents write: never the repository's own style. */
const NOT_THEIRS = [".metastack/", ".agents/", ".claude/", ".worktrees/", "node_modules/"];
const WIDTHS = [80, 100, 120];
/** A file larger than this is generated or data, whatever its extension. */
const MAX_BYTES = 1_000_000;
/** A folder is offered as data from this much of it: below, a config file or a fixture. */
const DATA_BYTES = 100_000;
const DATA_FILES = 20;
/** Past this share of extra lines, formatting changes how the code reads, not only how it is spaced. */
const GROWTH_LIMIT = 10;
/** Up to this many findings are fixed by hand instead of baselined. */
const FIX_LIMIT = 20;

/** The formatter plugin a kind of file needs before Prettier can read it. */
const PLUGINS = { astro: { plugin: "prettier-plugin-astro", parser: "astro" }, svelte: { plugin: "prettier-plugin-svelte", parser: "svelte" } };

function repoRoot() {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (r.status !== 0) throw new Exit(1, "run this from inside the repository: git found no working tree here.");
  return fs.realpathSync(r.stdout.trim());
}

/** Every tracked file, with forward slashes, as git lists them. */
function tracked(/** @type {string} */ repo) {
  const r = spawnSync("git", ["ls-files", "-z"], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Exit(1, `git ls-files failed: ${r.stderr.trim()}`);
  return r.stdout.split("\0").filter((f) => f && !NOT_THEIRS.some((d) => f.startsWith(d) || f.includes("/" + d)));
}

const extOf = (/** @type {string} */ f) => path.extname(f).slice(1).toLowerCase();

/** A tracked file's text, or null for one that is missing, a symlink, too large or binary. */
function textOf(/** @type {string} */ repo, /** @type {string} */ rel) {
  const stat = fs.lstatSync(path.join(repo, rel), { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_BYTES) return null;
  const text = fs.readFileSync(path.join(repo, rel), "utf8");
  return text.includes("\0") ? null : text;
}

/** The first characters of a tracked file. */
function headOf(/** @type {string} */ repo, /** @type {string} */ rel) {
  const fd = fs.openSync(path.join(repo, rel), "r");
  try {
    const buf = Buffer.alloc(HEAD_CHARS);
    return buf.toString("utf8", 0, fs.readSync(fd, buf, 0, HEAD_CHARS, 0));
  } finally {
    fs.closeSync(fd);
  }
}

/** The larger of two counts, by name, with the first winning a tie: the formatter's own default goes first. */
const majority = (/** @type {[string, number]} */ a, /** @type {[string, number]} */ b) => (b[1] > a[1] ? b[0] : a[0]);

/**
 * Measures what most of the code already does. Each count is taken from lines where the habit
 * shows without parsing: a whole string literal, a one-line declaration, the line before a
 * closing bracket.
 * @param {string[]} texts the script files @param {string[]} markup the markup files, for width only
 */
export function measureStyle(texts, markup = []) {
  let lines = 0;
  const within = Object.fromEntries(WIDTHS.map((w) => [w, 0]));
  const quotes = { double: 0, single: 0 };
  const semi = { yes: 0, no: 0 };
  /** @type {Record<string, number>} */
  const indent = {};
  const closing = { comma: 0, bare: 0 };
  const call = { comma: 0, bare: 0 };
  const widthOf = (/** @type {string} */ line) => {
    if (!line.trim()) return;
    lines++;
    // A tab counts as one column here: a formatter measures it at the tab width, which isn't chosen yet.
    for (const w of WIDTHS) if (line.length <= w) within[w]++;
  };
  for (const text of markup) for (const line of text.split("\n")) widthOf(line);
  for (const text of texts) {
    const all = text.split("\n");
    let indented = false;
    for (let i = 0; i < all.length; i++) {
      const line = all[i];
      const t = line.trim();
      widthOf(line);
      if (!t || t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) continue;
      quotes.double += (t.match(/(?<![\w\\])"(?:[^"\\]|\\.)*"/g) ?? []).length;
      quotes.single += (t.match(/(?<![\w\\])'(?:[^'\\]|\\.)*'/g) ?? []).length;
      if (/^(import\s.*\sfrom\s|(export\s+)?(const|let|var)\s+[\w$]+\s*=\s*[^=].*[\w$)'"\]`];?$)/.test(t) && !/[{(\[,]$|=>$/.test(t)) {
        semi[t.endsWith(";") ? "yes" : "no"]++;
      }
      if (!indented && i > 0 && /[{(\[]$/.test(all[i - 1].trimEnd())) {
        const lead = line.match(/^[\t ]+/)?.[0];
        if (lead) {
          indented = true;
          const key = lead.includes("\t") ? "tab" : String(lead.length);
          indent[key] = (indent[key] ?? 0) + 1;
        }
      }
      const prev = i > 0 ? all[i - 1].trim() : "";
      // A bare `}` ends a block as often as a literal, so only a closing bracket that goes on
      // (`},` `};` `})` `]`) is read as the end of a literal, and never after a statement.
      if (prev && !/[{(\[;]$/.test(prev) && !prev.startsWith("//")) {
        if (/^(\]|\}[,;)\]])/.test(t)) closing[prev.endsWith(",") ? "comma" : "bare"]++;
        else if (/^\)/.test(t)) call[prev.endsWith(",") ? "comma" : "bare"]++;
      }
    }
  }
  const share = Object.fromEntries(WIDTHS.map((w) => [w, lines ? Math.round((1000 * within[w]) / lines) / 10 : 100]));
  const printWidth = WIDTHS.find((w) => share[w] >= 95) ?? WIDTHS[WIDTHS.length - 1];
  const top = Object.entries(indent).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "2";
  const trailingComma = closing.comma <= closing.bare ? "none" : call.comma > call.bare ? "all" : "es5";
  return {
    lines,
    fitsWithin: share,
    prettierrc: {
      printWidth,
      ...(top === "tab" ? { useTabs: true } : { tabWidth: Number(top) }),
      semi: majority(["yes", semi.yes], ["no", semi.no]) === "yes",
      singleQuote: majority(["double", quotes.double], ["single", quotes.single]) === "single",
      trailingComma,
    },
  };
}

/**
 * The folders whose data files would dwarf the code in a format run: the topmost folder that is nearly all
 * data, so a tree of season files is one line and a folder of scripts with data beside them is left to its subfolders.
 * @param {{ rel: string, bytes: number }[]} files the tracked data files @param {string[]} [others] every other tracked path
 */
export function dataFolders(files, others = []) {
  /** @type {Map<string, { files: number, bytes: number, others: number }>} */
  const by = new Map();
  const add = (/** @type {string} */ rel, /** @type {number | null} */ bytes) => {
    for (let dir = path.posix.dirname(rel); dir !== "."; dir = path.posix.dirname(dir)) {
      const at = by.get(dir) ?? { files: 0, bytes: 0, others: 0 };
      by.set(dir, bytes === null ? { ...at, others: at.others + 1 } : { ...at, files: at.files + 1, bytes: at.bytes + bytes });
    }
  };
  for (const f of files) add(f.rel, f.bytes);
  for (const rel of others) add(rel, null);
  const isData = (/** @type {{ files: number, bytes: number, others: number }} */ v) => (v.bytes >= DATA_BYTES || v.files >= DATA_FILES) && v.files >= 9 * v.others;
  const found = [...by].filter(([, v]) => isData(v)).map(([folder]) => folder);
  return found
    .filter((folder) => !found.some((up) => folder.startsWith(up + "/")))
    .map((folder) => ({ folder: folder + "/", files: /** @type {any} */ (by.get(folder)).files, bytes: /** @type {any} */ (by.get(folder)).bytes }))
    .sort((a, b) => a.folder.localeCompare(b.folder));
}

/** What a generated file says of itself in its first lines, or carries in its name. */
const GENERATED = /\bgenerated file\b|\bauto-?generated\b|\bdo not edit\b|"\$generated"/i;
const isGenerated = (/** @type {string} */ rel, /** @type {string} */ head) => /\.generated\./.test(rel) || GENERATED.test(head);

function style(/** @type {string} */ repo) {
  const files = tracked(repo);
  const texts = [];
  const markup = [];
  const data = [];
  /** @type {string[]} */
  const others = [];
  /** @type {string[]} */
  const generated = [];
  /** @type {Set<string>} */
  const kinds = new Set();
  for (const rel of files) {
    const ext = extOf(rel);
    if (DATA.has(ext)) {
      const stat = fs.lstatSync(path.join(repo, rel), { throwIfNoEntry: false });
      if (stat?.isFile()) data.push({ rel, bytes: stat.size });
      if (ext === "json" && stat?.isFile() && stat.size <= MAX_BYTES && isGenerated(rel, headOf(repo, rel))) generated.push(rel);
      continue;
    }
    others.push(rel);
    if (SCRIPT.has(ext) || MARKUP.has(ext) || STYLES.has(ext)) {
      const text = textOf(repo, rel);
      if (text === null) continue;
      if (isGenerated(rel, text.slice(0, HEAD_CHARS))) {
        generated.push(rel);
        continue;
      }
      if (STYLES.has(ext)) continue;
      (SCRIPT.has(ext) ? texts : markup).push(text);
      kinds.add(ext);
    }
  }
  const measured = measureStyle(texts, markup);
  const folders = dataFolders(data, others);
  const made = generated.filter((rel) => !folders.some((f) => rel.startsWith(f.folder))).sort();
  const plugins = Object.entries(PLUGINS).filter(([ext]) => kinds.has(ext));
  const notIgnored = (/** @type {string} */ rel) => fs.existsSync(path.join(repo, rel)) && spawnSync("git", ["check-ignore", "-q", "--", rel], { cwd: repo }).status !== 0;
  return {
    files: texts.length + markup.length,
    ...measured,
    prettierrc: {
      ...measured.prettierrc,
      ...(plugins.length > 0
        ? { plugins: plugins.map(([, p]) => p.plugin), overrides: plugins.map(([ext, p]) => ({ files: `*.${ext}`, options: { parser: p.parser } })) }
        : {}),
    },
    install: plugins.map(([, p]) => p.plugin),
    ignore: [
      ".metastack/",
      ...["skills-lock.json", ".agents/", ".claude/", ".worktrees/"].filter(notIgnored),
      "*.md",
      "*.mdx",
      ...folders.map((f) => f.folder),
      ...made,
    ],
    dataFolders: folders,
    generated: made,
    note: "Check each data folder before you ignore it: leave out one whose files a person edits by hand. A generated file is rewritten by its own build, so a formatter must leave it alone.",
  };
}

/** How many of the old lines are gone from the new text: the lines a diff would show as changed or removed. */
function linesChanged(/** @type {string[]} */ before, /** @type {string[]} */ after) {
  /** @type {Map<string, number>} */
  const left = new Map();
  for (const l of after) left.set(l, (left.get(l) ?? 0) + 1);
  let gone = 0;
  for (const l of before) {
    const n = left.get(l) ?? 0;
    if (n > 0) left.set(l, n - 1);
    else gone++;
  }
  return gone;
}

const count = (/** @type {number} */ n) => (n >= 1000 ? Math.round(n / 100) * 100 : n).toLocaleString("en-US");

/**
 * What to ask the maintainer about formatting the whole repository, from a format-size result.
 * Past the growth limit neither choice is recommended: the code is written more densely than
 * the formatter allows, and whether to change that is the maintainer's taste.
 * @param {{ unformatted: number, lines: number, linesAfter: number }} size
 */
export function formatQuestion(size) {
  const added = size.linesAfter - size.lines;
  const growthPercent = size.lines ? Math.round((1000 * added) / size.lines) / 10 : 0;
  if (size.unformatted === 0) return { growthPercent, question: null, recommended: null, message: null };
  const n = size.unformatted;
  const dense = growthPercent > GROWTH_LIMIT;
  const question = dense
    ? `Formatting would add ${count(added)} lines to the code. Format it all now?`
    : `${n.toLocaleString("en-US")} ${n === 1 ? "file isn't" : "files aren't"} formatted yet. Format ${n === 1 ? "it" : "them all"} now?`;
  const recommended = dense ? null : "Format them now";
  // The whole message to send: an agent given only the question adds a line of its own before it.
  const message = `${question}\n\n1. Format them now${dense ? "" : " (recommended)"}\n2. Leave them as they are`;
  return { growthPercent, question, recommended, message };
}

async function formatSize(/** @type {string} */ repo) {
  const entry = path.join(repo, "node_modules", "prettier", "index.mjs");
  if (!fs.existsSync(entry)) throw new Exit(1, "Prettier isn't installed in this repository yet: add it as a dev dependency and install, then run this again.");
  // Prettier resolves a config's plugins from the working directory.
  process.chdir(repo);
  const prettier = await import(pathToFileURL(entry).href);
  const ignorePath = [".gitignore", ".prettierignore"].map((f) => path.join(repo, f)).filter((f) => fs.existsSync(f));
  const size = { files: 0, unformatted: 0, lines: 0, linesAfter: 0, changed: 0 };
  /** @type {{ file: string, added: number }[]} */
  const grew = [];
  /** @type {{ file: string, error: string }[]} */
  const failed = [];
  for (const rel of tracked(repo)) {
    const file = path.join(repo, rel);
    const info = await prettier.getFileInfo(file, { ignorePath, resolveConfig: true });
    if (info.ignored || !info.inferredParser) continue;
    const text = textOf(repo, rel);
    if (text === null) continue;
    let out;
    try {
      out = await prettier.format(text, { ...(await prettier.resolveConfig(file)), filepath: file });
    } catch (e) {
      failed.push({ file: rel, error: String(/** @type {Error} */ (e).message).split("\n")[0] });
      continue;
    }
    const before = text.split("\n");
    const after = out.split("\n");
    size.files++;
    size.lines += before.length;
    size.linesAfter += after.length;
    if (out !== text) {
      size.unformatted++;
      size.changed += linesChanged(before, after);
      grew.push({ file: rel, added: after.length - before.length });
    }
  }
  return {
    ...size,
    added: size.linesAfter - size.lines,
    ...formatQuestion(size),
    largest: grew.sort((a, b) => b.added - a.added).slice(0, 10),
    ...(failed.length > 0 ? { failed } : {}),
  };
}

/** A path as a glob that matches it: a framework's `[param]` would otherwise be read as a set of characters. */
export const globOf = (/** @type {string} */ file) => file.replace(/\[[^\]/]*\]/g, "*");

/**
 * oxlint's existing findings as the `overrides` that turn each rule off in the files that hold it.
 * @param {{ diagnostics?: { code?: string, filename?: string }[] }} report oxlint --format json
 */
export function oxlintBaseline(report) {
  /** @type {Map<string, Set<string>>} */
  const byRule = new Map();
  let n = 0;
  for (const d of report.diagnostics ?? []) {
    // "eslint(no-debugger)" is the rule oxlint's config calls "eslint/no-debugger".
    const m = d.code?.match(/^([\w-]+)\(([^)]+)\)$/);
    if (!m || !d.filename) continue;
    n++;
    const rule = `${m[1]}/${m[2]}`;
    byRule.set(rule, (byRule.get(rule) ?? new Set()).add(globOf(d.filename.replace(/^\.\//, ""))));
  }
  return {
    count: n,
    fix: n <= FIX_LIMIT,
    overrides: [...byRule].sort((a, b) => a[0].localeCompare(b[0])).map(([rule, files]) => ({ files: [...files].sort(), rules: { [rule]: "off" } })),
  };
}

/** knip issue types that name a package or a command, and the config list that lets each pass. */
const KNIP_LISTS = { dependencies: "ignoreDependencies", devDependencies: "ignoreDependencies", unlisted: "ignoreDependencies", binaries: "ignoreBinaries" };

/**
 * knip's existing findings as the config that lets them pass. Unused files are listed apart:
 * a script run by hand is an entry point, which only someone who knows the repository can tell from dead code.
 * @param {{ issues?: Record<string, unknown>[] }} report knip --reporter json
 */
export function knipBaseline(report) {
  /** @type {Record<string, string[]>} */
  const ignoreIssues = {};
  /** @type {Record<string, Set<string>>} */
  const lists = { ignoreDependencies: new Set(), ignoreBinaries: new Set() };
  /** @type {string[]} */
  const unusedFiles = [];
  let n = 0;
  for (const issue of report.issues ?? []) {
    const file = typeof issue.file === "string" ? issue.file : null;
    if (!file) continue;
    for (const [type, found] of Object.entries(issue)) {
      if (!Array.isArray(found) || found.length === 0 || type === "owners") continue;
      if (type === "files") unusedFiles.push(file);
      else if (Object.hasOwn(KNIP_LISTS, type)) {
        for (const f of found) lists[KNIP_LISTS[/** @type {keyof typeof KNIP_LISTS} */ (type)]].add(String(f?.name));
        n += found.length;
      } else {
        (ignoreIssues[globOf(file)] ??= []).push(type);
        n += found.length;
      }
    }
  }
  return {
    count: n,
    fix: n + unusedFiles.length <= FIX_LIMIT,
    config: {
      ...(Object.keys(ignoreIssues).length > 0 ? { ignoreIssues: Object.fromEntries(Object.entries(ignoreIssues).sort()) } : {}),
      ...Object.fromEntries(Object.entries(lists).filter(([, v]) => v.size > 0).map(([k, v]) => [k, [...v].sort()])),
    },
    unusedFiles: unusedFiles.sort(),
    note: unusedFiles.length > 0 ? "Each unused file is either a script someone runs by hand, which goes in knip's entry list, or dead code, which goes in ignoreFiles or is deleted." : undefined,
  };
}

const TOOLS = {
  oxlint: { args: ["--format", "json"], read: oxlintBaseline },
  knip: { args: ["--reporter", "json"], read: knipBaseline },
};

function baseline(/** @type {string} */ repo, /** @type {string | undefined} */ tool) {
  if (!tool || !Object.hasOwn(TOOLS, tool)) throw new Exit(1, USAGE);
  const { args, read } = TOOLS[/** @type {keyof typeof TOOLS} */ (tool)];
  const bin = path.join(repo, "node_modules", ".bin", tool);
  if (!fs.existsSync(bin)) throw new Exit(1, `${tool} isn't installed in this repository yet: add it as a dev dependency and install, then run this again.`);
  // Both tools exit non-zero when they find something: the report on stdout is what counts.
  const r = spawnSync(bin, args, { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, DO_NOT_TRACK: "1" } });
  let report;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    throw new Exit(1, `${tool} ${args.join(" ")} didn't print JSON. It printed:\n${(r.stdout + r.stderr).trim().split("\n").slice(-20).join("\n")}`);
  }
  return { tool, ...read(report) };
}

/** The package manager, from the lockfile it wrote. */
function packageManager(/** @type {string} */ repo) {
  const locks = { "bun.lock": "bun", "bun.lockb": "bun", "pnpm-lock.yaml": "pnpm", "yarn.lock": "yarn", "package-lock.json": "npm" };
  const found = [...new Set(Object.entries(locks).filter(([f]) => fs.existsSync(path.join(repo, f))).map(([, m]) => m))];
  if (found.length !== 1) {
    throw new Exit(1, found.length === 0 ? "no lockfile found, so the package manager isn't known. Install the dependencies once, then run this again." : `lockfiles of ${found.join(" and ")} found. Keep one package manager's lockfile, then run this again.`);
  }
  return /** @type {"bun" | "npm" | "pnpm" | "yarn"} */ (found[0]);
}

/** Each starter is written for Bun. Longest phrase first, so `bun install --frozen-lockfile` isn't read as `bun install`. */
const COMMANDS = {
  npm: [["bun install --frozen-lockfile", "npm ci"], ["bunx --no-install", "npx --no-install"], ["bun install", "npm install"], ["bun run", "npm run"]],
  pnpm: [["bun install --frozen-lockfile", "pnpm install --frozen-lockfile"], ["bunx --no-install", "pnpm exec"], ["bun install", "pnpm install"], ["bun run", "pnpm run"]],
  yarn: [["bun install --frozen-lockfile", "yarn install --immutable"], ["bunx --no-install", "yarn run"], ["bun install", "yarn install"], ["bun run", "yarn run"]],
  bun: [],
};

/** A Bun starter's text in another package manager's commands. */
export function forManager(/** @type {string} */ text, /** @type {keyof typeof COMMANDS} */ manager) {
  return COMMANDS[manager].reduce((t, [from, to]) => t.replaceAll(from, to), text);
}

/**
 * The example check a commit Guardrail's module ships, in the repository's package manager's commands.
 * It is printed and not written: the Bootstrap Skill fits it and hands it to the Installer in the answers' checks.
 */
function hook(/** @type {string} */ repo, /** @type {string | undefined} */ module) {
  const file = path.join(PACKAGE, "modules", /^[a-z0-9-]+$/.test(module ?? "") ? /** @type {string} */ (module) : "-", "module.json");
  const example = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).check : undefined;
  if (!example) throw new Exit(1, USAGE);
  const manager = packageManager(repo);
  const { hook: name, ...check } = example;
  return { checks: { [name]: [JSON.parse(forManager(JSON.stringify({ name: module, ...check }), manager))] }, packageManager: manager };
}

async function main() {
  const [command, arg, ...rest] = process.argv.slice(2);
  if (rest.length > 0) throw new Exit(1, USAGE);
  const repo = repoRoot();
  const started = Date.now();
  /** @type {Record<string, unknown>} */
  let result;
  if (command === "style" && arg === undefined) result = style(repo);
  else if (command === "format-size" && arg === undefined) result = await formatSize(repo);
  else if (command === "baseline") result = baseline(repo, arg);
  else if (command === "hook") result = hook(repo, arg);
  else throw new Exit(1, USAGE);
  console.log(JSON.stringify({ ...result, seconds: Math.round((Date.now() - started) / 100) / 10 }, null, 2));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    if (!(e instanceof Exit)) throw e;
    console.error(`metastack: ${e.message}`);
    process.exit(e.code);
  });
}
