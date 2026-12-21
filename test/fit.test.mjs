// The fitting script: what it measures in a repository's code, and what it prints for
// the tools a guardrail runs. The tools themselves are stand-ins here, written to print what
// their docs say (oxlint --format json, knip --reporter json, Prettier's Node API).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { dataFolders, forManager, formatQuestion, globOf, knipBaseline, measureStyle, oxlintBaseline } from "../skills/metastack/scripts/fit.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

const FIT = path.join(PACKAGE, "scripts", "fit.mjs");

/** A git repository holding `files`, all tracked. @param {import("node:test").TestContext} t @param {Record<string, string>} files */
function repoWith(t, files) {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  }
  spawnSync("git", ["init", "-q"], { cwd: repo, env });
  spawnSync("git", ["add", "-A", "."], { cwd: repo, env });
  return { repo, env };
}

/** @param {string} repo @param {NodeJS.ProcessEnv} env @param {string[]} args */
function fit(repo, env, ...args) {
  const r = spawnSync("node", [FIT, ...args], { cwd: repo, env, encoding: "utf8" });
  return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
}

test("style picks the narrowest width that 95 in 100 code lines fit within", () => {
  const narrow = Array.from({ length: 100 }, (_, i) => `const a${i} = ${i};`).join("\n");
  assert.equal(measureStyle([narrow]).prettierrc.printWidth, 80);
  const wide = Array.from({ length: 100 }, (_, i) => (i < 10 ? `const a${i} = "${"x".repeat(95)}";` : `const a${i} = ${i};`)).join("\n");
  assert.equal(measureStyle([wide]).prettierrc.printWidth, 120);
  const widest = Array.from({ length: 100 }, (_, i) => (i < 10 ? `const a${i} = "${"x".repeat(150)}";` : `const a${i} = ${i};`)).join("\n");
  assert.equal(measureStyle([widest]).prettierrc.printWidth, 120, "never wider than 120");
});

test("style reads quotes, semicolons, indentation and trailing commas from what most of the code does", () => {
  const theirs = ["import a from 'a'", "const list = [", "\t'one',", "\t'two'", "]", "export const b = a(list)", "function f() {", "\treturn 'x'", "}"].join("\n");
  assert.deepEqual(measureStyle([theirs]).prettierrc, { printWidth: 80, useTabs: true, semi: false, singleQuote: true, trailingComma: "none" });
  const formatted = ['import a from "a";', "const list = [", '    "one",', '    "two",', "];", "export const b = a(", "    list,", ");"].join("\n");
  assert.deepEqual(measureStyle([formatted]).prettierrc, { printWidth: 80, tabWidth: 4, semi: true, singleQuote: false, trailingComma: "all" });
});

test("a block's closing brace doesn't count as a literal with no trailing comma", () => {
  const blocks = ["function f() {", "  g();", "}", "if (a) {", "  h()", "}", "const o = {", "  a: 1,", "};"].join("\n");
  assert.equal(measureStyle([blocks]).prettierrc.trailingComma, "es5");
});

test("a folder is offered as data only when its data files are many or large", () => {
  const files = [
    { rel: "package.json", bytes: 900_000 },
    { rel: "src/data/a.json", bytes: 60_000 },
    { rel: "src/data/b.json", bytes: 60_000 },
    { rel: "src/fixtures/one.json", bytes: 200 },
  ];
  assert.deepEqual(dataFolders(files, ["src/a.ts", "src/b.ts"]), [{ folder: "src/data/", files: 2, bytes: 120_000 }]);
});

test("a tree of data is offered as its topmost folder, and a folder of code with data beside it is not", () => {
  const files = [
    { rel: "src/data/games/2024.json", bytes: 90_000 },
    { rel: "src/data/odds/2024.json", bytes: 90_000 },
    { rel: "src/data/players.json", bytes: 500 },
    { rel: "scripts/vegas/2024.json", bytes: 150_000 },
  ];
  assert.deepEqual(dataFolders(files, ["scripts/vegas.ts", "scripts/run.ts", "src/a.ts"]).map((f) => f.folder), ["scripts/vegas/", "src/data/"]);
});

test("the format question gives the file count, or the lines added once the code would grow past one line in ten", () => {
  assert.deepEqual(formatQuestion({ unformatted: 337, lines: 10_000, linesAfter: 10_400 }), {
    growthPercent: 4,
    question: "337 files aren't formatted yet. Format them all now?",
    recommended: "Format them now",
    message: "337 files aren't formatted yet. Format them all now?\n\n1. Format them now (recommended)\n2. Leave them as they are",
  });
  const dense = formatQuestion({ unformatted: 274, lines: 47_795, linesAfter: 61_101 });
  assert.equal(dense.question, "Formatting would add 13,300 lines to the code. Format it all now?");
  assert.equal(dense.recommended, null, "neither choice is recommended");
  assert.equal(dense.message, "Formatting would add 13,300 lines to the code. Format it all now?\n\n1. Format them now\n2. Leave them as they are", "the whole message, with neither choice marked");
  assert.equal(formatQuestion({ unformatted: 0, lines: 10, linesAfter: 10 }).question, null);
});

test("a path with a framework's [param] becomes a glob that matches it", () => {
  assert.equal(globOf("src/pages/share/[image].png.ts"), "src/pages/share/*.png.ts");
  assert.equal(globOf("app/[id]/[...rest]/page.tsx"), "app/*/*/page.tsx");
});

test("oxlint's findings become one override per rule, naming the files that hold it", () => {
  const report = {
    diagnostics: [
      { code: "eslint(no-unused-vars)", filename: "src/b.ts" },
      { code: "eslint(no-unused-vars)", filename: "./src/a.ts" },
      { code: "eslint(no-unused-vars)", filename: "src/a.ts" },
      { code: "unicorn(no-new-array)", filename: "src/pages/[id].ts" },
    ],
  };
  assert.deepEqual(oxlintBaseline(report), {
    count: 4,
    fix: true,
    overrides: [
      { files: ["src/a.ts", "src/b.ts"], rules: { "eslint/no-unused-vars": "off" } },
      { files: ["src/pages/*.ts"], rules: { "unicorn/no-new-array": "off" } },
    ],
  });
  const many = { diagnostics: Array.from({ length: 21 }, (_, i) => ({ code: "eslint(no-debugger)", filename: `src/${i}.ts` })) };
  assert.equal(oxlintBaseline(many).fix, false, "past 20 findings they are baselined, not fixed");
});

test("knip's findings become config, with unused files kept apart for a person to sort", () => {
  const report = {
    issues: [
      { file: "scripts/run-once.ts", files: [{ name: "scripts/run-once.ts" }], exports: [], types: [] },
      { file: "src/math.ts", files: [], exports: [{ name: "factorial" }, { name: "gcd" }], types: [{ name: "Radians" }] },
      { file: "package.json", files: [], exports: [], types: [], dependencies: [{ name: "lodash" }], binaries: [{ name: "pdftotext" }] },
    ],
  };
  const b = knipBaseline(report);
  assert.equal(b.count, 5);
  assert.deepEqual(b.config, { ignoreIssues: { "src/math.ts": ["exports", "types"] }, ignoreDependencies: ["lodash"], ignoreBinaries: ["pdftotext"] });
  assert.deepEqual(b.unusedFiles, ["scripts/run-once.ts"]);
});

test("a Bun starter is rewritten in the repository's package manager's commands", () => {
  const starter = "bun run check:staged\nbunx --no-install lint-staged\nRun `bun install`.\nbun install --frozen-lockfile\n";
  assert.equal(forManager(starter, "npm"), "npm run check:staged\nnpx --no-install lint-staged\nRun `npm install`.\nnpm ci\n");
  assert.equal(forManager(starter, "pnpm"), "pnpm run check:staged\npnpm exec lint-staged\nRun `pnpm install`.\npnpm install --frozen-lockfile\n");
  assert.equal(forManager(starter, "bun"), starter);
});

test("style, run in a repository, leaves out what Metastack and the agents wrote and lists the ignore lines", (t) => {
  const { repo, env } = repoWith(t, {
    "src/a.ts": "export const a = 'one'\n",
    "src/page.astro": "---\nconst x = 1\n---\n<p>{x}</p>\n",
    ".agents/skills/x/run.mjs": 'export const b = "two";\nexport const c = "three";\n',
    "data/big.json": "x".repeat(120_000),
    "src/tokens.generated.ts": "export const T = {}\n",
    "src/styles/tokens.css": "/* GENERATED FILE — DO NOT EDIT DIRECTLY. */\n:root {}\n",
    "src/manifest.json": '{\n  "$generated": "Run the build."\n}\n',
    "src/styles/site.css": ":root {}\n",
  });
  const { json } = fit(repo, env, "style");
  assert.equal(json.files, 2, "the skill folder's script isn't the repository's code");
  assert.equal(json.prettierrc.singleQuote, true);
  assert.deepEqual(json.install, ["prettier-plugin-astro"]);
  assert.deepEqual(json.prettierrc.overrides, [{ files: "*.astro", options: { parser: "astro" } }]);
  assert.deepEqual(json.generated, ["src/manifest.json", "src/styles/tokens.css", "src/tokens.generated.ts"], "by name, by a comment at the top, and by a key");
  assert.deepEqual(json.ignore, [".metastack/", ".agents/", "*.md", "*.mdx", "data/", ...json.generated], "a skills lockfile is listed only where there is one");
});

/** A stand-in for Prettier's Node API: it formats by splitting `;` onto lines, and ignores what .prettierignore names. */
const FAKE_PRETTIER = `
import fs from "node:fs";
export async function getFileInfo(file, { ignorePath = [] } = {}) {
  const ignored = ignorePath.some((p) => fs.readFileSync(p, "utf8").split("\\n").filter(Boolean).some((line) => file.includes("/" + line)));
  return { ignored, inferredParser: file.endsWith(".ts") ? "typescript" : null };
}
export async function resolveConfig() { return null; }
export async function format(text, { filepath }) {
  if (text.includes("SYNTAX ERROR")) throw new Error("Unexpected token in " + filepath + "\\n  1 | x");
  return text.replaceAll("; ", ";\\n");
}
`;

test("format-size counts what a format would change without writing a file", (t) => {
  const { repo, env } = repoWith(t, {
    "src/dense.ts": "a(); b(); c();\nd();\n",
    "src/clean.ts": "a();\n",
    "src/broken.ts": "SYNTAX ERROR\n",
    "src/data/skip.ts": "a(); b();\n",
    "README.md": "# hi\n",
    ".prettierignore": "data/\n",
    "node_modules/prettier/index.mjs": FAKE_PRETTIER,
  });
  const before = fs.readFileSync(path.join(repo, "src/dense.ts"), "utf8");
  const { json, stderr } = fit(repo, env, "format-size");
  assert.ok(json, stderr);
  assert.equal(json.files, 2, "the ignored folder, the Markdown file and the file Prettier can't parse are left out");
  assert.equal(json.unformatted, 1);
  assert.equal(json.added, 2);
  assert.equal(json.changed, 1);
  assert.deepEqual(json.largest, [{ file: "src/dense.ts", added: 2 }]);
  assert.deepEqual(json.failed.map((f) => f.file), ["src/broken.ts"]);
  assert.equal(json.recommended, null, "5 lines becoming 7 is past one line in ten");
  assert.equal(fs.readFileSync(path.join(repo, "src/dense.ts"), "utf8"), before, "nothing was written");
  assert.equal(spawnSync("git", ["status", "--porcelain"], { cwd: repo, env, encoding: "utf8" }).stdout.split("\n").filter((l) => l && !l.startsWith("A  ")).join(), "", "no file changed and none was added");
});

test("format-size and baseline say what to install when the tool isn't there", (t) => {
  const { repo, env } = repoWith(t, { "src/a.ts": "a();\n" });
  for (const args of [["format-size"], ["baseline", "oxlint"], ["baseline", "knip"]]) {
    const r = fit(repo, env, ...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^metastack: .* isn't installed in this repository yet/);
  }
});

test("baseline runs the repository's own tool and reads its report even when it exits non-zero", (t) => {
  const { repo, env } = repoWith(t, { "src/a.ts": "a();\n" });
  const bin = path.join(repo, "node_modules", ".bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "oxlint"), `#!/bin/sh\n[ "$1 $2" = "--format json" ] || exit 9\necho '{"diagnostics":[{"code":"eslint(no-debugger)","filename":"src/a.ts"}]}'\nexit 1\n`, { mode: 0o755 });
  const { json, stderr } = fit(repo, env, "baseline", "oxlint");
  assert.ok(json, stderr);
  assert.equal(json.count, 1);
  assert.deepEqual(json.overrides, [{ files: ["src/a.ts"], rules: { "eslint/no-debugger": "off" } }]);
});

test("hook prints a module's example commit check in the package manager the lockfile shows, and writes nothing", (t) => {
  const { repo, env } = repoWith(t, { "package-lock.json": "{}\n" });
  const before = fs.readdirSync(repo).sort();
  const { json, stderr } = fit(repo, env, "hook", "commit-gate");
  assert.ok(json, stderr);
  assert.equal(json.packageManager, "npm");
  assert.deepEqual(Object.keys(json.checks), ["pre-commit"]);
  const [check] = json.checks["pre-commit"];
  assert.deepEqual({ name: check.name, run: check.run }, { name: "commit-gate", run: "npm run check:staged" });
  assert.match(check.fix, /`npm run format` fixes formatting.*run `npm install`/);
  assert.deepEqual(fs.readdirSync(repo).sort(), before);
  assert.equal(fit(repo, env, "hook", "quality-gate").status, 1, "a module with no commit check has none to print");
});

test("secret safety's example check tells missing tools from a found secret, in its own words", (t) => {
  const { repo, env } = repoWith(t, { "bun.lock": "" });
  const [check] = fit(repo, env, "hook", "secret-safety").json.checks["pre-commit"];
  assert.equal(check.name, "secret-safety");
  assert.equal(check.fix, undefined, "one closing sentence would be wrong for one of the two failures");
  const run = () => spawnSync("sh", ["-c", check.run], { cwd: repo, env, encoding: "utf8" });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^Secret safety can't check this commit: its tools aren't installed\. Run `bun install`, then commit again\.$/m);
  assert.doesNotMatch(missing.stderr, /holds a secret/);
});

test("hook stops when the lockfiles don't settle the package manager", (t) => {
  const none = repoWith(t, { "src/a.ts": "a();\n" });
  assert.match(fit(none.repo, none.env, "hook", "secret-safety").stderr, /no lockfile found/);
});
