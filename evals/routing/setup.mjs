// The fixture repository the routing tasks run in. The skills and the workflow
// guide are not in it: they come from the machine, which the eval sets up once
// and every run shares (evals/bootstrap/setup.mjs). The repository is built
// once per eval run as a template (the fixture committed, then Metastack's
// repository setup run in it and committed) and copied into a fresh run root
// per run, beside a home folder copied from the machine's.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GIT_ENV, machineEnv, runRoot } from "../bootstrap/setup.mjs";

/** @typedef {import("../bootstrap/setup.mjs").Machine} Machine */

export const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixture", "repo");
// The folder the agent works in. It reads like a real project and names no eval.
export const REPO_NAME = "pricing";

/**
 * What the Bootstrap Skill would hand the repository setup after its look at
 * this fixture: no optional part turned on, one plain Node package, and the two
 * files of the repository's own, which the fixture already holds.
 */
export const ANSWERS = Object.freeze({
  modules: [],
  traits: {
    repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null },
    packages: { ".": { language: "javascript", runtime: "node", packageManager: "npm", ui: null, database: null } },
  },
  choices: {},
  repoOwned: ["AGENTS.md", "docs/agents/coding-standards.md"],
});

/** @param {string} repo */
const gitIn = (repo) => (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8" });

/**
 * Builds the template under `tmp`: the fixture committed, then the repository
 * set up by the machine's Metastack with ANSWERS, and the result committed.
 * Nothing is downloaded: the machine already has the skills.
 * @param {{ machine: Machine, tmp?: string, run?: typeof runScript }} args
 * @returns {{ root: string, repo: string }}
 */
export function buildTemplate({ machine, tmp = os.tmpdir(), run = runScript }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, "template-")));
  const repo = path.join(root, REPO_NAME);
  fs.cpSync(FIXTURE, repo, { recursive: true });
  const git = gitIn(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Maintainer");
  git("config", "user.email", "maintainer@example.com");
  git("add", "-A");
  git("commit", "-q", "-m", "initial");

  const scratch = fs.mkdtempSync(path.join(root, "setup-tmp-"));
  try {
    const env = { PATH: process.env.PATH ?? "", ...machineEnv(machine), TMPDIR: scratch };
    run(process.execPath, [path.join(machine.pkg, "scripts", "metastack.mjs"), "repo", "--answers", "-"], { cwd: repo, input: JSON.stringify(ANSWERS), env });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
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
    throw new Error(`setting the fixture repository up failed: ${err.stderr || err.stdout || err.message}`);
  }
}

/**
 * A fresh run root under `tmp`: the agent's `home/`, copied from the machine's,
 * its `tmp/`, and a copy of the template repository.
 * @param {{ template: string, machine: Machine, tmp?: string }} args
 * @returns {{ root: string, repo: string, home: string, tmp: string }}
 */
export function prepare({ template, machine, tmp = os.tmpdir() }) {
  const { root, home, tmp: agentTmp } = runRoot({ machine, tmp });
  const repo = path.join(root, REPO_NAME);
  fs.cpSync(template, repo, { recursive: true, verbatimSymlinks: true });
  return { root, repo, home, tmp: agentTmp };
}
