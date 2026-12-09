// The default bootstrap on the Tested Environment passes its own quality gate:
// every module whose default is on, set up as its guide says, and `bun run check`
// exits 0 before anything else is written.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHECKOUT, PACKAGE, TESTED_PACKAGE, answers } from "./helpers.mjs";
import { applyKnownGood, bunCacheDir } from "./tested-setup.mjs";

const on = process.env.METASTACK_TESTED_ENV === "1";
const MODULES = path.join(PACKAGE, "modules");
const DEFAULTS = fs
  .readdirSync(MODULES)
  .filter((m) => fs.existsSync(path.join(MODULES, m, "module.json")))
  .filter((m) => JSON.parse(fs.readFileSync(path.join(MODULES, m, "module.json"), "utf8")).default === "on")
  .sort();

test(`with every default module on (${DEFAULTS.join(", ")}), the quality gate passes straight after setup`, { skip: !on && "set METASTACK_TESTED_ENV=1 to run", timeout: 600_000 }, (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-defaults-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  for (const dir of ["home", "tmp"]) fs.mkdirSync(path.join(root, dir));
  const env = {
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
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {string} */ input = "") => {
    const r = spawnSync(cmd, args, { cwd: repo, env, encoding: "utf8", input });
    return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error?.message ?? "") };
  };
  const ok = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {string} */ input = "") => {
    const r = run(cmd, args, input);
    assert.equal(r.status, 0, `${cmd} ${args.join(" ")}\n${r.output}`);
    return r.output;
  };

  fs.cpSync(path.join(CHECKOUT, "test", "fixtures", "tested-environment"), repo, { recursive: true });
  fs.appendFileSync(path.join(repo, ".gitignore"), "\n.agents/\n.claude/\n.env.local\n");
  fs.writeFileSync(path.join(repo, ".env.schema"), "# @defaultSensitive=true\n# ---\nAPI_TOKEN=\n");
  ok("git", ["init", "-q", "-b", "main"]);
  ok("git", ["add", "-A"]);
  ok("git", ["commit", "-q", "-m", "scaffold"]);
  fs.cpSync(PACKAGE, path.join(repo, ".agents/skills/metastack"), { recursive: true });
  fs.writeFileSync(path.join(repo, "skills-lock.json"), '{ "version": 1, "skills": { "metastack": {} } }\n');

  const a = answers({
    packages: { ".": TESTED_PACKAGE },
    repository: {
      ci: "github-actions", remote: null, instructionFiles: [], hookRunner: null, monorepo: null,
      defaultBranch: "main", installCommand: "bun install --frozen-lockfile", envSecrets: [".env.schema"],
    },
    repoOwned: [
      "AGENTS.md", "docs/agents/coding-standards.md", ".githooks/pre-commit.d/commit-gate", "lint-staged.config.mjs", "knip.json",
      "tsconfig.test.json", ".github/workflows/quality-gate.yml", "eslint.design-system.js", ".githooks/pre-commit.d/secret-safety",
      ".secretlintrc.json", ".secretlintignore", "lint-staged.secret-safety.config.mjs", "bunfig.toml", ".github/dependabot.yml",
    ],
  });
  const boot = ok(process.execPath, [path.join(repo, ".agents/skills/metastack/scripts/install.mjs"), "--answers", "-"], JSON.stringify({
    ...a,
    modules: DEFAULTS,
    commands: { "quality-gate": "bun run check", "design-system": "bun run check", "supply-chain": "bun install" },
  }));
  assert.match(boot, /Metastack \S+ applied/);

  applyKnownGood(repo, DEFAULTS);
  ok("bun", ["install"]);
  ok("bun", ["run", "format"]);
  const check = run("bun", ["run", "check"]);
  assert.equal(check.status, 0, check.output);
});
