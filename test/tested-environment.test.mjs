// The release check for the Tested Environment: the commit gate and the quality
// gate, set up as their guides' known-good setup says, on shadcn's Vite
// template (test/fixtures/tested-environment, made with
// `bunx shadcn@4.24.1 init -t vite -b radix -p nova`). Needs Bun and the
// network, so it runs only with METASTACK_TESTED_ENV=1.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { CHECKOUT, PACKAGE, TESTED_PACKAGE, answers } from "./helpers.mjs";

const FIXTURE = path.join(CHECKOUT, "test", "fixtures", "tested-environment");
const MODULES = path.join(PACKAGE, "modules");
const on = process.env.METASTACK_TESTED_ENV === "1";

describe("Tested Environment: commit gate and quality gate", { skip: !on && "set METASTACK_TESTED_ENV=1 to run", timeout: 600_000 }, () => {
  /** @type {string} */ let root;
  /** @type {string} */ let repo;
  /** @type {NodeJS.ProcessEnv} */ let env;
  /** Each gate's planted violations, as its Guardrail Proof records them. @type {Record<string, object[]>} */
  const planted = { "commit-gate": [], "quality-gate": [] };
  /** The line of `output` that holds `fix`. @param {string} output @param {string} fix */
  const lineWith = (output, fix) => /** @type {string} */ (output.split("\n").find((l) => l.includes(fix)));

  /** @param {string} cmd @param {string[]} args @param {string} [input] */
  const run = (cmd, args, input) => {
    const r = spawnSync(cmd, args, { cwd: repo, env, encoding: "utf8", input });
    return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error?.message ?? "") };
  };
  /** @param {string} cmd @param {string[]} args @param {string} [input] */
  const ok = (cmd, args, input) => {
    const r = run(cmd, args, input);
    assert.equal(r.status, 0, `${cmd} ${args.join(" ")}\n${r.output}`);
    return r.output;
  };
  const installer = (/** @type {string[]} */ args, /** @type {object} */ input) =>
    run(process.execPath, [path.join(repo, ".agents/skills/metastack/scripts/install.mjs"), ...args], input && JSON.stringify(input));
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(repo, rel), "utf8");
  const head = () => ok("git", ["rev-parse", "HEAD"]).trim();

  /**
   * Plants `text` in `rel`, stages only it, and runs a real `git commit`.
   * Removes the file afterwards, whatever happened.
   * @param {string} rel @param {string} text
   */
  const plantAndCommit = (rel, text) => {
    const before = head();
    write(rel, text);
    ok("git", ["add", "--", rel]);
    const r = run("git", ["commit", "-m", "planted"]);
    const committed = head() !== before;
    if (committed) ok("git", ["reset", "--soft", "HEAD~1"]);
    ok("git", ["rm", "-q", "--cached", "--", rel]);
    fs.rmSync(path.join(repo, rel));
    return { ...r, committed };
  };

  /** Plants `text` in `rel`, runs the quality gate, removes the file. @param {string} rel @param {string} text */
  const plantAndCheck = (rel, text) => {
    write(rel, text);
    const r = run("bun", ["run", "check"]);
    fs.rmSync(path.join(repo, rel));
    return r;
  };

  before(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-tested-")));
    repo = path.join(root, "repo");
    env = {
      PATH: process.env.PATH,
      HOME: path.join(root, "home"),
      TMPDIR: path.join(root, "tmp"),
      BUN_INSTALL_CACHE_DIR: path.join(root, "bun-cache"),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      CI: "1",
    };
    for (const dir of ["home", "tmp"]) fs.mkdirSync(path.join(root, dir));
    fs.cpSync(FIXTURE, repo, { recursive: true });
    fs.appendFileSync(path.join(repo, ".gitignore"), "\n.agents/\n.claude/\n");
    ok("git", ["init", "-q", "-b", "main"]);
    ok("git", ["add", "-A"]);
    ok("git", ["commit", "-q", "-m", "scaffold"]);

    // What `npx skills add` leaves, then the Installer with both gates on.
    fs.cpSync(PACKAGE, path.join(repo, ".agents/skills/metastack"), { recursive: true });
    write("skills-lock.json", '{ "version": 1, "skills": { "metastack": {} } }\n');
    const a = answers({
      packages: { ".": TESTED_PACKAGE },
      repoOwned: ["AGENTS.md", "docs/agents/CODING-STANDARDS.md", ".githooks/pre-commit.d/commit-gate", "lint-staged.config.mjs", "knip.json", ".github/workflows/quality-gate.yml"],
    });
    const boot = installer(["--answers", "-"], { ...a, modules: ["commit-gate", "quality-gate"] });
    assert.equal(boot.status, 0, boot.output);

    // The known-good setup, as modules/*/guide.md describe it.
    for (const m of ["commit-gate", "quality-gate"]) {
      fs.cpSync(path.join(MODULES, m, "repo-owned"), repo, { recursive: true });
    }
    fs.chmodSync(path.join(repo, ".githooks/pre-commit.d/commit-gate"), 0o755);
    const pkg = JSON.parse(read("package.json"));
    for (const m of ["commit-gate", "quality-gate"]) {
      const fragment = JSON.parse(fs.readFileSync(path.join(MODULES, m, "package-fragment.json"), "utf8"));
      Object.assign(pkg.scripts, fragment.scripts);
      Object.assign(pkg.devDependencies, fragment.devDependencies);
    }
    write("package.json", JSON.stringify(pkg, null, 2) + "\n");
    const tsconfig = JSON.parse(read("tsconfig.json"));
    tsconfig.references.push({ path: "./tsconfig.test.json" });
    write("tsconfig.json", JSON.stringify(tsconfig, null, 2) + "\n");
    const app = read("tsconfig.app.json");
    assert.ok(app.includes('"include": ["src"]'), "the template's tsconfig.app.json changed shape");
    write("tsconfig.app.json", app.replace('"include": ["src"]', '"include": ["src"],\n  "exclude": ["src/**/*.test.ts", "src/**/*.test.tsx"]'));
    fs.appendFileSync(path.join(repo, ".prettierignore"), ".metastack/\n.agents/\n.claude/\nskills-lock.json\neslint-suppressions.json\n");
    const eslint = read("eslint.config.js");
    assert.ok(eslint.includes("globalIgnores(['dist'])"), "the template's eslint.config.js changed shape");
    write("eslint.config.js", eslint.replace("globalIgnores(['dist'])", "globalIgnores(['dist', '.agents', '.claude'])"));
    const knip = JSON.parse(read("knip.json"));
    write("knip.json", JSON.stringify({ ...knip, ignore: [".agents/**", ".claude/**"] }, null, 2) + "\n");
    // The first test, as the quality gate's guide gives it.
    const guide = fs.readFileSync(path.join(MODULES, "quality-gate", "guide.md"), "utf8");
    const firstTest = /```ts\n([\s\S]*?)```/.exec(guide);
    assert.ok(firstTest, "the quality gate's guide has no first test");
    write("src/lib/utils.test.ts", firstTest[1].replace(/^   /gm, ""));

    ok("bun", ["install"]);
    ok("bun", ["run", "format"]);
    ok("bun", ["run", "check"]);
    // The bootstrap commit itself goes through the commit gate.
    ok("git", ["add", "-A"]);
    ok("git", ["commit", "-q", "-m", "chore: apply metastack"]);
  });

  after(() => root && fs.rmSync(root, { recursive: true, force: true }));

  test("bun install points git at the hooks, with no symlink committed", () => {
    assert.equal(ok("git", ["config", "core.hooksPath"]).trim(), ".githooks");
    assert.doesNotMatch(ok("git", ["ls-files", "-s"]), /^120000 /m);
    assert.match(ok("git", ["ls-files", "-s", ".githooks"]), /^100755 \S+ 0\t\.githooks\/pre-commit$/m);
  });

  test("the commit gate refuses a badly formatted or lint-failing staged file, naming the fix", () => {
    const format = plantAndCommit("src/planted-format.ts", "export const planted   =  1;\n");
    assert.notEqual(format.status, 0, format.output);
    assert.equal(format.committed, false);
    assert.match(format.output, /Run Prettier with --write to fix/);
    assert.match(format.output, /commit refused by the commit-gate check/);
    planted["commit-gate"].push({ kind: "format", file: "src/planted-format.ts", planted: "export const planted   =  1;", exitCode: format.status, message: format.output, fix: "Run Prettier with --write to fix" });

    const lint = plantAndCommit("src/planted-lint.ts", "export function planted() {\n  debugger\n}\n");
    assert.notEqual(lint.status, 0, lint.output);
    assert.equal(lint.committed, false);
    assert.match(lint.output, /no-debugger/);
    planted["commit-gate"].push({ kind: "lint", file: "src/planted-lint.ts", planted: "debugger", exitCode: lint.status, message: lint.output, fix: lineWith(lint.output, "no-debugger").trim() });
  });

  test("a commit touching only files the gate passes goes through", () => {
    const before = head();
    write("public/notes.txt", "notes\n");
    ok("git", ["add", "public/notes.txt"]);
    const started = performance.now();
    ok("git", ["commit", "-q", "-m", "notes"]);
    const ms = performance.now() - started;
    assert.notEqual(head(), before);
    assert.ok(ms < 5000, `the commit took ${Math.round(ms)} ms`);
  });

  test("the quality gate refuses each kind of planted violation", () => {
    const cases = [
      ["types", "src/planted-types.ts", 'export const plantedType: number = "not a number"\n', "Type 'string' is not assignable to type 'number'"],
      ["lint", "src/planted-lint.ts", "export function plantedLint() {\n  debugger\n}\n", "no-debugger"],
      ["format", "src/planted-format.ts", "export const plantedFormat   =  1;\n", "Run Prettier with --write to fix"],
      ["tests", "src/planted.test.ts", 'import { expect, test } from "bun:test"\n\ntest("planted", () => {\n  expect(1).toBe(2)\n})\n', "(fail) planted"],
      ["dead-code", "src/planted-dead.ts", "export const plantedDeadCode = 1\n", "Unused files"],
    ];
    for (const [kind, rel, text, fix] of cases) {
      const r = plantAndCheck(rel, text);
      assert.notEqual(r.status, 0, `${kind} got through:\n${r.output}`);
      assert.ok(r.output.includes(fix), `${kind}: ${fix}\n${r.output}`);
      planted["quality-gate"].push({ kind, file: rel, planted: text.trim(), exitCode: r.status, message: r.output, fix });
    }
    ok("bun", ["run", "check"]);
  });

  test("CI runs the same command", () => {
    assert.match(read(".github/workflows/quality-gate.yml"), /^\s*- run: bun run check$/m);
  });

  test("both Guardrail Proofs are recorded, and the root map's rows list both gates", () => {
    for (const [guardrail, command] of [["commit-gate", "git commit"], ["quality-gate", "bun run check"]]) {
      const r = installer(["--proof", "-"], { guardrail, command, violations: planted[guardrail] });
      assert.equal(r.status, 0, r.output);
    }
    const proofs = JSON.parse(read(".metastack/manifest.json")).proofs;
    assert.deepEqual(proofs["commit-gate"].violations.map((/** @type {any} */ v) => v.kind), ["format", "lint"]);
    assert.deepEqual(proofs["quality-gate"].violations.map((/** @type {any} */ v) => v.kind), ["types", "lint", "format", "tests", "dead-code"]);
    const rules = installer(["--rules"]);
    assert.equal(rules.status, 0, rules.output);
    assert.match(rules.output, /The commit gate/);
    assert.match(rules.output, /The quality gate, `bun run check`/);
    assert.doesNotMatch(rules.output, /Not enforced/);
  });

  test("with a lint baseline, old violations pass and a new one of the same kind fails", () => {
    // An old violation, from before the gates.
    const appTsx = read("src/App.tsx");
    const withOld = appTsx.replace("export function App() {\n", "export function App() {\n  debugger\n");
    assert.notEqual(withOld, appTsx);
    write("src/App.tsx", withOld);
    ok("git", ["commit", "-q", "--no-verify", "-am", "legacy"]);
    assert.notEqual(run("bun", ["run", "check"]).status, 0);

    ok("bunx", ["eslint", ".", "--suppress-all"]);
    ok("git", ["add", "eslint-suppressions.json"]);
    ok("git", ["commit", "-q", "-m", "baseline"]);
    ok("bun", ["run", "check"]);

    // A new violation of the same rule, in the same file.
    write("src/App.tsx", withOld.replace("  debugger\n", "  debugger\n  debugger\n"));
    const check = run("bun", ["run", "check"]);
    assert.notEqual(check.status, 0, check.output);
    ok("git", ["add", "src/App.tsx"]);
    const before = head();
    const commit = run("git", ["commit", "-m", "new violation"]);
    assert.notEqual(commit.status, 0, commit.output);
    assert.equal(head(), before);
    ok("git", ["checkout", "-q", "HEAD", "--", "src/App.tsx"]);
  });
});
