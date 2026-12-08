// Shared fixture for the Installer tests: a sandbox root holding a git repo
// (`repo/`), an isolated HOME (`home/`) and TMPDIR (`tmp/`).
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { guideBlocks } from "../skills/metastack/scripts/guide.mjs";

export const CHECKOUT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
export const PACKAGE = path.join(CHECKOUT, "skills", "metastack");
export const WORKFLOW = "docs/agents/WORKFLOW.md";
export const MANIFEST = ".metastack/manifest.json";
export const ROOT_MAP = "AGENTS.md";
export const STANDARDS = "docs/agents/CODING-STANDARDS.md";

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
 * @param {{ packages?: Record<string, object>, choices?: Record<string, string>, repository?: object, repoOwned?: string[], modules?: string[] }} [over]
 */
export function answers(over = {}) {
  return {
    ...(over.modules ? { modules: over.modules } : {}),
    traits: {
      repository: over.repository ?? { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null },
      packages: over.packages ?? { ".": TESTED_PACKAGE },
    },
    choices: over.choices ?? { "commit-approval": "maintainer", "merge-approval": "maintainer" },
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
 * A sandbox whose `repo/` is a git repo with one commit and, by default, an
 * uncommitted copy of the package as `npx skills add` leaves it.
 * @param {import("node:test").TestContext} t
 * @param {{ install?: boolean }} [opts]
 */
export function sandbox(t, { install = true } = {}) {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);

  const sb = {
    root,
    repo,
    env,
    /** Package copy inside the repo. */
    pkg: path.join(repo, ".agents", "skills", "metastack"),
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
     * Runs an install.mjs with cwd inside the repo. With `answers`, passes
     * `--answers -` and the answers as JSON on stdin.
     * @param {string[]} [args]
     * @param {{ script?: string, cwd?: string, answers?: object }} [opts]
     */
    install: (args = [], { script = path.join(sb.pkg, "scripts", "install.mjs"), cwd = repo, answers } = {}) => {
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
     * Turns the package copy into a newer Metastack revision: a new CHANGELOG
     * section on top and a changed workflow guide source. Returns the new source.
     * @param {string} revision
     */
    newRevision: (revision) => {
      const changelog = path.join(sb.pkg, "CHANGELOG.md");
      const text = fs.readFileSync(changelog, "utf8");
      const at = text.indexOf("\n## ") + 1;
      const section = `## ${revision}\n\n- Notes for revision ${revision}.\n\n`;
      fs.writeFileSync(changelog, text.slice(0, at) + section + text.slice(at));
      fs.appendFileSync(sb.sourcePath(), `\nAdded in ${revision}.\n`);
      return sb.source();
    },
    sourcePath: () => path.join(sb.pkg, "modules", "core", "files", WORKFLOW),
    source: () => fs.readFileSync(sb.sourcePath()),
  };

  sb.git("init", "-q", "-b", "main");
  sb.write("README.md", "# test repo\n");
  sb.commitAll("initial");
  if (install) {
    fs.cpSync(PACKAGE, sb.pkg, { recursive: true });
    fs.mkdirSync(path.join(repo, ".claude", "skills"), { recursive: true });
    fs.symlinkSync("../../.agents/skills/metastack", path.join(repo, ".claude", "skills", "metastack"));
    sb.write("skills-lock.json", '{ "version": 1, "skills": { "metastack": {} } }\n');
  }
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

/**
 * The workflow guide a maintainer should get: the module's source with no
 * module sections, guide.mjs's blocks for these traits and the recommended
 * skills, and each `{{metastack:<choice>}}` replaced by the text core's
 * choices.json gives the chosen value.
 * @param {Buffer} source @param {Record<string, string>} choices @param {object} [traits]
 */
export function guideFor(source, choices, traits = answers().traits) {
  const defs = JSON.parse(fs.readFileSync(path.join(PACKAGE, "modules", "core", "choices.json"), "utf8"));
  /** @type {Record<string, string>} */
  const blocks = { sections: "", ...guideBlocks({ pkg: PACKAGE, traits, skills: {} }) };
  return Buffer.from(
    source
      .toString()
      .replace(/^\{\{metastack:([a-z-]+)\}\}\n\n/gm, (_, name) => blocks[name])
      .replace(/\{\{metastack:([a-z0-9-]+)\}\}/g, (_, name) => blocks[name] ?? defs[name].values[choices[name]]),
  );
}
