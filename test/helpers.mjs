// Shared fixture for the tests: a sandbox root holding a git repo (`repo/`),
// an isolated HOME (`home/`) and TMPDIR (`tmp/`).
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { machinePaths, writeHookFolder } from "../skills/metastack/scripts/layout.mjs";

export const CHECKOUT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const PACKAGE = path.join(CHECKOUT, "skills", "metastack");
/** Where 0.1.0 wrote the workflow guide into a repository. */
export const WORKFLOW = "docs/agents/workflow.md";
export const MANIFEST = ".metastack/manifest.json";
export const ROOT_MAP = "AGENTS.md";
export const STANDARDS = "docs/agents/coding-standards.md";

/** A package's traits on the Tested Environment: TypeScript + Bun + Vite + shadcn. */
export const TESTED_PACKAGE = Object.freeze({
  language: "typescript",
  runtime: "bun",
  packageManager: "bun",
  ui: { framework: "react", bundler: "vite", components: "shadcn" },
  database: null,
});

/**
 * What the Bootstrap Skill hands the Installer after the interview, for a
 * single-package repository on the Tested Environment.
 * @param {{ packages?: Record<string, object>, choices?: Record<string, string>, checks?: Record<string, object[]>, repository?: object, repoOwned?: string[], modules?: string[] }} [over]
 */
export function answers(over = {}) {
  return {
    ...(over.modules ? { modules: over.modules } : {}),
    traits: {
      repository: over.repository ?? { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null },
      packages: over.packages ?? { ".": TESTED_PACKAGE },
    },
    ...(over.choices ? { choices: over.choices } : {}),
    ...(over.checks ? { checks: over.checks } : {}),
    repoOwned: over.repoOwned ?? [ROOT_MAP, STANDARDS],
  };
}

/** @param {Buffer | string} bytes */
export const fingerprint = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

/**
 * Creates a sandbox root with `home/`, `tmp/` and an env that isolates the
 * user's git config. Removed when the test ends.
 * @param {import("node:test").TestContext} t
 */
export function sandboxRoot(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ["home", "tmp"]) fs.mkdirSync(path.join(root, dir));
  const env = {
    PATH: process.env.PATH,
    HOME: path.join(root, "home"),
    TMPDIR: path.join(root, "tmp"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  return { root, env };
}

/**
 * Gives a sandbox the part of a Machine Setup git needs: a Hook Folder whose
 * hooks start this checkout's Hook Dispatcher, and a machine-wide git config
 * that names it. Changes `env` in place and returns the Hook Folder's path.
 * @param {{ root: string, env: Record<string, string | undefined> }} sb
 */
export function wireMachine(sb) {
  const { hooks } = machinePaths(/** @type {NodeJS.ProcessEnv} */ (sb.env));
  writeHookFolder(hooks, { node: process.execPath, pkg: PACKAGE });
  const config = path.join(sb.root, "gitconfig");
  fs.writeFileSync(config, `[core]\n\thooksPath = ${hooks}\n`);
  sb.env.GIT_CONFIG_GLOBAL = config;
  return hooks;
}

/**
 * A sandbox whose `repo/` is a git repo with one commit. The scripts run from
 * this checkout's package with the repository as their working directory, as
 * they run from the machine's one copy of Metastack. `copy` gives the sandbox
 * its own copy of the package, outside the repository, for a test that changes
 * it: a newer revision, or a module of its own.
 * @param {import("node:test").TestContext} t
 * @param {{ copy?: boolean }} [opts]
 */
export function sandbox(t, { copy = false } = {}) {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const pkg = copy ? path.join(root, "metastack") : PACKAGE;
  if (copy) fs.cpSync(PACKAGE, pkg, { recursive: true });

  const sb = {
    root,
    repo,
    env,
    /** The package the scripts run from. */
    pkg,
    /** @param {string[]} args */
    git: (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }),
    /** @param {string} rel */
    read: (rel) => fs.readFileSync(path.join(repo, rel)),
    /** @param {string} rel */
    exists: (rel) => fs.existsSync(path.join(repo, rel)),
    /** @param {string} rel @param {string | Buffer} content */
    write: (rel, content) => {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), content);
    },
    manifest: () => JSON.parse(fs.readFileSync(path.join(repo, MANIFEST), "utf8")),
    commitAll: (msg = "commit") => {
      sb.git("add", "-A");
      sb.git("commit", "-q", "-m", msg);
    },
    /**
     * Runs install.mjs with cwd inside the repo. With `answers`, passes
     * `--answers -` and the answers as JSON on stdin.
     * @param {string[]} [args]
     * @param {{ script?: string, cwd?: string, answers?: object }} [opts]
     */
    install: (args = [], { script = path.join(pkg, "scripts", "install.mjs"), cwd = repo, answers } = {}) => {
      const argv = answers ? [script, "--answers", "-", ...args] : [script, ...args];
      const input = answers ? JSON.stringify(answers) : "";
      const r = spawnSync(process.execPath, argv, { cwd, env, encoding: "utf8", input });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: r.stdout + r.stderr };
    },
    /**
     * A first run as the Bootstrap Skill makes it: with the interview's answers.
     * @param {object} [a] @param {string[]} [args]
     */
    bootstrap: (a = answers(), args = []) => sb.install(args, { answers: a }),
    /**
     * Turns the sandbox's own copy of the package into a newer Metastack
     * revision: a new CHANGELOG section on top.
     * @param {string} revision @param {string} [notes]
     */
    newRevision: (revision, notes = `- Notes for revision ${revision}.`) => {
      assert.ok(copy, "newRevision changes the package, so the sandbox needs its own copy");
      const changelog = path.join(pkg, "CHANGELOG.md");
      const text = fs.readFileSync(changelog, "utf8");
      const at = text.indexOf("\n## ") + 1;
      fs.writeFileSync(changelog, `${text.slice(0, at)}## ${revision}\n\n${notes}\n\n${text.slice(at)}`);
    },
  };

  sb.git("init", "-q", "-b", "main");
  sb.write("README.md", "# test repo\n");
  sb.commitAll("initial");
  return sb;
}

/**
 * Every path and content hash under `dir`, skipping the absolute paths in `exclude`.
 * @param {string} dir @param {string[]} exclude
 */
export function snapshot(dir, exclude) {
  /** @type {Record<string, string>} */
  const out = {};
  const walk = (/** @type {string} */ d) => {
    out[d + "/"] = "dir";
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (exclude.includes(p)) continue;
      if (entry.isSymbolicLink()) out[p] = "link:" + fs.readlinkSync(p);
      else if (entry.isDirectory()) walk(p);
      else out[p] = fingerprint(fs.readFileSync(p));
    }
  };
  walk(dir);
  return out;
}
