// The known-good setup each module's guide gives "On the Tested Environment",
// done by hand the way the Bootstrap Skill does it after the Installer runs,
// on a copy of test/fixtures/tested-environment.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHECKOUT, PACKAGE, TESTED_PACKAGE, answers } from "./helpers.mjs";

const FIXTURE = path.join(CHECKOUT, "test", "fixtures", "tested-environment");
const MODULES = path.join(PACKAGE, "modules");
const HOOKS = { "commit-gate": ".githooks/pre-commit.d/commit-gate", "secret-safety": ".githooks/pre-commit.d/secret-safety" };

/**
 * The shared Bun cache the CI workflow provides, else an isolated cache inside
 * `root`. Outside CI the variable is ignored, so a run on a developer's machine
 * never writes to their own cache or to wherever their shell points it.
 * @param {string} root
 */
export const bunCacheDir = (root) => (process.env.CI && process.env.BUN_INSTALL_CACHE_DIR) || path.join(root, "bun-cache");

/**
 * Clones `from` to `to` without `node_modules` (fast, ~5ms), then populates
 * `node_modules` asynchronously from the warm Bun cache (~300ms) and copies any
 * incremental `.tsbuildinfo` files.
 * @param {string} from @param {string} to @param {NodeJS.ProcessEnv} env
 */
export async function cloneRepoWithBun(from, to, env) {
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, filter: (p) => path.basename(p) !== "node_modules" });
  const r = await runAsync("bun", ["install", "--offline", "--frozen-lockfile", "--ignore-scripts"], { cwd: to, env });
  assert.equal(r.status, 0, `bun install --offline failed:\n${r.output}`);
  const tsTmp = path.join(from, "node_modules", ".tmp");
  if (fs.existsSync(tsTmp)) fs.cpSync(tsTmp, path.join(to, "node_modules", ".tmp"), { recursive: true });
}

/**
 * Async subprocess runner returning exit status and combined output so tests
 * inside a concurrent describe block execute in parallel across cores.
 * @param {string} cmd @param {string[]} args @param {{ cwd: string, env: NodeJS.ProcessEnv, input?: string }} opts
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, output: string }>}
 */
export function runAsync(cmd, args, { cwd, env, input }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    child.on("error", (err) => resolve({ status: null, stdout, stderr, output: stdout + stderr + err.message }));
    child.on("close", (status) => resolve({ status, stdout, stderr, output: stdout + stderr }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** Each kind's fix words, from the plant table in a module's guide. @param {string} module */
export const fixWords = (module) =>
  Object.fromEntries(
    [...fs.readFileSync(path.join(MODULES, module, "guide.md"), "utf8").matchAll(/^\| ([a-z -]+?)(?: \(when on\))? \| `[^`]+` \| .+ \| `([^`]+)` \|$/gm)].map((m) => [m[1].replace(" ", "-"), m[2]]),
  );

/** The canonical planted violations for commit-gate, quality-gate and design-system on the Tested Environment. */
export function canonicalPlanted() {
  const commitFix = fixWords("commit-gate");
  const qualityFix = fixWords("quality-gate");
  const designFix = fixWords("design-system");
  const component = (/** @type {string} */ name, /** @type {string} */ body) => `export function ${name}() {\n  return ${body}\n}\n`;
  return {
    "commit-gate": [
      { kind: "format", file: "src/planted-format.ts", planted: "export const planted   =  1;\n", fix: commitFix.format },
      { kind: "lint", file: "src/planted-lint.ts", planted: "export function planted() {\n  debugger\n}\n", fix: commitFix.lint },
    ],
    "quality-gate": [
      { kind: "types", file: "src/planted-types.ts", planted: 'export const plantedType: number = "not a number"\n', fix: qualityFix.types },
      { kind: "lint", file: "src/planted-lint.ts", planted: "export function plantedLint() {\n  debugger\n}\n", fix: qualityFix.lint },
      { kind: "format", file: "src/planted-format.ts", planted: "export const plantedFormat   =  1\n", fix: qualityFix.format },
      { kind: "tests", file: "src/planted.test.ts", planted: 'import { expect, test } from "bun:test"\n\ntest("planted", () => {\n  expect(1).toBe(2)\n})\n', fix: qualityFix.tests },
      { kind: "dead-code", file: "src/planted-dead.ts", planted: "export const plantedDeadCode = 1\n", fix: qualityFix["dead-code"] },
    ],
    "design-system": [
      { kind: "hardcoded-color", file: "src/planted-color.tsx", planted: component("PlantedColor", '<p className="text-red-500">Saved</p>'), fix: designFix["hardcoded-color"] },
      { kind: "inline-style", file: "src/planted-style.tsx", planted: component("PlantedStyle", "<p style={{ padding: 16 }}>Saved</p>"), fix: designFix["inline-style"] },
      { kind: "one-off-component", file: "src/planted-component.tsx", planted: component("PlantedSave", "<button>Save</button>"), fix: designFix["one-off-component"] },
      { kind: "arbitrary-value", file: "src/planted-arbitrary.tsx", planted: component("PlantedArbitrary", '<p className="w-[37px]">Saved</p>'), fix: designFix["arbitrary-value"] },
    ],
  };
}

/**
 * Isolated environment for running git, bun and the Installer inside a Tested Environment sandbox.
 * @param {string} root
 */
export function testedEnv(root) {
  for (const dir of ["home", "tmp"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  return {
    PATH: process.env.PATH,
    HOME: path.join(root, "home"),
    TMPDIR: path.join(root, "tmp"),
    BUN_INSTALL_CACHE_DIR: bunCacheDir(root),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
    CI: "1",
  };
}

/**
 * Builds a clean, installed, formatted, passing Tested Environment repository with
 * commit-gate, design-system and quality-gate applied. Moves `node_modules` up into
 * `root` so sibling clones under `root` resolve every tool and dependency without
 * copying or deleting `node_modules` per test.
 */
export async function prepareTestedBase() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-tested-base-")));
  const repo = path.join(root, "base");
  const env = testedEnv(root);
  const ok = async (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {string} */ [input] = []) => {
    const r = await runAsync(cmd, args, { cwd: repo, env, input });
    assert.equal(r.status, 0, `${cmd} ${args.join(" ")}\n${r.output}`);
    return r.output;
  };
  fs.cpSync(FIXTURE, repo, { recursive: true });
  fs.appendFileSync(path.join(repo, ".gitignore"), "\n.agents/\n.claude/\n");
  await ok("git", ["init", "-q", "-b", "main"]);
  await ok("git", ["add", "-A"]);
  await ok("git", ["commit", "-q", "-m", "scaffold"]);

  fs.cpSync(PACKAGE, path.join(repo, ".agents/skills/metastack"), { recursive: true });
  fs.writeFileSync(path.join(repo, "skills-lock.json"), '{ "version": 1, "skills": { "metastack": {} } }\n');
  const a = answers({
    packages: { ".": TESTED_PACKAGE },
    repoOwned: ["AGENTS.md", "docs/agents/CODING-STANDARDS.md", ".githooks/pre-commit.d/commit-gate", "lint-staged.config.mjs", "knip.json", ".github/workflows/quality-gate.yml", "eslint.design-system.js"],
  });
  await ok(process.execPath, [path.join(repo, ".agents/skills/metastack/scripts/install.mjs"), "--answers", "-"], [
    JSON.stringify({ ...a, modules: ["commit-gate", "design-system", "quality-gate"], commands: { "quality-gate": "bun run check", "design-system": "bun run check" } }),
  ]);

  applyKnownGood(repo, ["commit-gate", "quality-gate", "design-system"]);
  await ok("bun", ["install"]);
  await ok("bun", ["run", "format"]);
  await ok("bun", ["run", "check"]);
  await ok("git", ["add", "-A"]);
  await ok("git", ["commit", "-q", "-m", "chore: apply Metastack"]);

  const tsTmp = path.join(repo, "node_modules", ".tmp");
  const savedTmp = path.join(root, "tsbuildinfo");
  if (fs.existsSync(tsTmp)) fs.renameSync(tsTmp, savedTmp);
  fs.renameSync(path.join(repo, "node_modules"), path.join(root, "node_modules"));

  let seq = 0;
  return {
    root,
    repo,
    savedTmp: fs.existsSync(savedTmp) ? savedTmp : null,
    cacheDir: env.BUN_INSTALL_CACHE_DIR,
    nextDir: () => path.join(root, `work-${++seq}`),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * Clones a prepared Tested Environment base repo as a sibling of the shared
 * `node_modules` directory (~15ms clone, ~10ms cleanup).
 * @param {Awaited<ReturnType<typeof prepareTestedBase>>} base @param {import("node:test").TestContext} [t]
 */
export async function cloneTestedRepo(base, t) {
  const repo = base.nextDir();
  const cleanup = () => fs.rmSync(repo, { recursive: true, force: true });
  if (t) t.after(cleanup);
  fs.cpSync(base.repo, repo, { recursive: true, verbatimSymlinks: true });
  if (base.savedTmp) {
    fs.mkdirSync(path.join(repo, "node_modules"), { recursive: true });
    fs.cpSync(base.savedTmp, path.join(repo, "node_modules", ".tmp"), { recursive: true });
  }
  const env = { ...testedEnv(base.root), BUN_INSTALL_CACHE_DIR: base.cacheDir };
  /** @param {string} cmd @param {string[]} args @param {string} [input] */
  const run = (cmd, args, input) => runAsync(cmd, args, { cwd: repo, env, input });
  /** @param {string} cmd @param {string[]} args @param {string} [input] */
  const ok = async (cmd, args, input) => {
    const r = await run(cmd, args, input);
    assert.equal(r.status, 0, `${cmd} ${args.join(" ")}\n${r.output}`);
    return r.output;
  };
  const installer = (/** @type {string[]} */ args, /** @type {object} */ [input] = []) =>
    run(process.execPath, [path.join(repo, ".agents/skills/metastack/scripts/install.mjs"), ...args], input && JSON.stringify(input));
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(repo, rel), "utf8");
  const head = async () => (await ok("git", ["rev-parse", "HEAD"])).trim();
  const plantAndCommit = async (/** @type {string} */ rel, /** @type {string} */ text) => {
    const before = await head();
    write(rel, text);
    await ok("git", ["add", "--", rel]);
    const r = await run("git", ["commit", "-m", "planted"]);
    const committed = (await head()) !== before;
    if (committed) await ok("git", ["reset", "--soft", "HEAD~1"]);
    await ok("git", ["rm", "-q", "--cached", "--", rel]);
    fs.rmSync(path.join(repo, rel));
    return { ...r, committed };
  };
  const plantAndCheck = async (/** @type {string} */ rel, /** @type {string} */ text) => {
    write(rel, text);
    const r = await run("bun", ["run", "check"]);
    fs.rmSync(path.join(repo, rel));
    return r;
  };
  return { root: base.root, repo, env, run, ok, installer, write, read, head, plantAndCommit, plantAndCheck, cleanup };
}

/**
 * Applies each module's starters, package.json fragment and knip fragment, and the
 * edits the quality gate's guide makes to the template's configs.
 * @param {string} repo @param {string[]} modules
 */
export function applyKnownGood(repo, modules) {
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(repo, rel), "utf8");
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  for (const m of modules) {
    const owned = path.join(MODULES, m, "repo-owned");
    if (fs.existsSync(owned)) fs.cpSync(owned, repo, { recursive: true });
  }
  for (const [m, hook] of Object.entries(HOOKS)) if (modules.includes(m)) fs.chmodSync(path.join(repo, hook), 0o755);
  const pkg = JSON.parse(read("package.json"));
  for (const m of modules) {
    const at = path.join(MODULES, m, "package-fragment.json");
    if (!fs.existsSync(at)) continue;
    const fragment = JSON.parse(fs.readFileSync(at, "utf8"));
    // With the commit gate on, it owns the hook wiring: secret safety leaves out prepare.
    const scripts = m !== "commit-gate" && modules.includes("commit-gate") ? { ...fragment.scripts, prepare: undefined } : fragment.scripts;
    pkg.scripts = { ...pkg.scripts, ...JSON.parse(JSON.stringify(scripts ?? {})) };
    pkg.devDependencies = { ...pkg.devDependencies, ...fragment.devDependencies };
  }
  if (modules.includes("supply-chain")) pkg.trustedDependencies = [];
  write("package.json", JSON.stringify(pkg, null, 2) + "\n");
  if (!modules.includes("quality-gate")) return;

  const tsconfig = JSON.parse(read("tsconfig.json"));
  tsconfig.references.push({ path: "./tsconfig.test.json" });
  write("tsconfig.json", JSON.stringify(tsconfig, null, 2) + "\n");
  const app = read("tsconfig.app.json");
  assert.ok(app.includes('"include": ["src"]'), "the template's tsconfig.app.json changed shape");
  write("tsconfig.app.json", app.replace('"include": ["src"]', '"include": ["src"],\n  "exclude": ["src/**/*.test.ts", "src/**/*.test.tsx"]'));
  fs.appendFileSync(path.join(repo, ".prettierignore"), ".metastack/\n.agents/\n.claude/\nskills-lock.json\neslint-suppressions.json\n");
  const eslint = read("eslint.config.js");
  assert.ok(eslint.includes("globalIgnores(['dist'])"), "the template's eslint.config.js changed shape");
  assert.ok(eslint.endsWith("  },\n])\n"), "the template's eslint.config.js changed shape");
  const design = modules.includes("design-system");
  write(
    "eslint.config.js",
    eslint
      .replace("globalIgnores(['dist'])", "globalIgnores(['dist', '.agents', '.claude'])")
      .replace("from 'eslint/config'\n", design ? "from 'eslint/config'\nimport designSystem from './eslint.design-system.js'\n" : "from 'eslint/config'\n")
      .replace(/\n\]\)\n$/, design ? "\n  ...designSystem,\n])\n" : "\n])\n"),
  );
  let knip = JSON.parse(read("knip.json"));
  knip = { ...knip, ignore: [...knip.ignore, ".agents/**", ".claude/**"] };
  for (const m of modules) {
    const at = path.join(MODULES, m, "knip-fragment.json");
    if (!fs.existsSync(at)) continue;
    const fragment = JSON.parse(fs.readFileSync(at, "utf8"));
    for (const [key, list] of Object.entries(fragment)) knip[key] = [...(knip[key] ?? []), ...list];
  }
  write("knip.json", JSON.stringify(knip, null, 2) + "\n");
  const guide = fs.readFileSync(path.join(MODULES, "quality-gate", "guide.md"), "utf8");
  const firstTest = /```ts\n([\s\S]*?)```/.exec(guide);
  assert.ok(firstTest, "the quality gate's guide has no first test");
  write("src/lib/utils.test.ts", firstTest[1].replace(/^   /gm, ""));
}
