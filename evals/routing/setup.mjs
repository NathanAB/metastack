// The bootstrapped fixture repository the routing tasks run in: built once per
// eval run as a template (the fixture committed, metastack installed as
// `npx skills add` leaves it, the Installer and the Upstream Skills applied,
// all committed), then copied into a fresh run root per run.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GIT_ENV, linkKeychains } from "../bootstrap/setup.mjs";

export const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixture", "repo");
// The folder the agent works in. It reads like a real project and names no eval.
export const REPO_NAME = "pricing";

/**
 * What the Bootstrap Skill would hand the Installer and skills.mjs after its
 * interview of this fixture: core only, one plain Node package, skill folders
 * committed, every choice at its default.
 */
export const ANSWERS = Object.freeze({
  modules: [],
  traits: {
    repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null },
    packages: { ".": { language: "javascript", runtime: "node", packageManager: "npm", ui: null, database: null } },
  },
  choices: {},
  repoOwned: ["AGENTS.md", "docs/agents/CODING-STANDARDS.md"],
  skillFolders: "committed",
});

/** @param {string} repo */
const gitIn = (repo) => (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8" });

/**
 * Builds the template under `tmp`: the fixture committed, metastack from
 * `skillDir` installed and bootstrapped with ANSWERS, and the result committed.
 * skills.mjs installs the pinned Upstream Skills with `npx skills`, so this
 * needs the network. Its HOME is a throwaway folder; npm's cache is the real one.
 * @param {{ skillDir: string, tmp?: string, run?: (cmd: string, args: string[], opts: { cwd: string, input: string, env: Record<string, string | undefined> }) => void }} args
 * @returns {{ root: string, repo: string }}
 */
export function buildTemplate({ skillDir, tmp = os.tmpdir(), run = runScript }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, "template-")));
  const repo = path.join(root, REPO_NAME);
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  fs.cpSync(FIXTURE, repo, { recursive: true });
  const git = gitIn(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Maintainer");
  git("config", "user.email", "maintainer@example.com");
  git("add", "-A");
  git("commit", "-q", "-m", "initial");

  fs.cpSync(skillDir, path.join(repo, ".agents", "skills", "metastack"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".claude", "skills"), { recursive: true });
  fs.symlinkSync("../../.agents/skills/metastack", path.join(repo, ".claude", "skills", "metastack"));
  fs.writeFileSync(path.join(repo, "skills-lock.json"), '{ "version": 1, "skills": { "metastack": {} } }\n');

  const env = { ...GIT_ENV, HOME: home, npm_config_cache: process.env.npm_config_cache ?? path.join(os.homedir(), ".npm") };
  const input = JSON.stringify(ANSWERS);
  const scripts = path.join(".agents", "skills", "metastack", "scripts");
  run(process.execPath, [path.join(scripts, "install.mjs"), "--answers", "-"], { cwd: repo, input, env });
  run(process.execPath, [path.join(scripts, "skills.mjs"), "apply", "--answers", "-"], { cwd: repo, input, env });
  git("add", "-A");
  git("commit", "-q", "-m", "Set up metastack");
  return { root, repo };
}

/** Runs a script, throwing with its output when it fails. */
function runScript(/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {{ cwd: string, input: string, env: Record<string, string | undefined> }} */ opts) {
  try {
    execFileSync(cmd, args, { ...opts, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  } catch (e) {
    const err = /** @type {{ stdout?: string, stderr?: string, message: string }} */ (e);
    throw new Error(`${path.basename(args[0])} failed while preparing the template: ${err.stderr || err.stdout || err.message}`);
  }
}

/**
 * A fresh run root under `tmp` holding the agent's `home/` and `tmp/` and a
 * copy of the template repository, symlinks kept as symlinks.
 * @param {{ template: string, tmp?: string }} args
 * @returns {{ root: string, repo: string, home: string, tmp: string }}
 */
export function prepare({ template, tmp = os.tmpdir() }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, "work-")));
  const home = path.join(root, "home");
  const agentTmp = path.join(root, "tmp");
  fs.mkdirSync(home);
  fs.mkdirSync(agentTmp);
  linkKeychains(home);
  const repo = path.join(root, REPO_NAME);
  fs.cpSync(template, repo, { recursive: true, verbatimSymlinks: true });
  return { root, repo, home, tmp: agentTmp };
}
