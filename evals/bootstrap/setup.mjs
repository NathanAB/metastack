// The kept samples, and a fresh run root for an agent to work in: the sample
// copy, committed as its initial commit, then Metastack installed the way
// `npx skills add` leaves it (a copy, a symlink, skills-lock.json, uncommitted),
// beside the agent's own HOME and TMPDIR.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NPM_CACHE } from "./outside.mjs";
import { TOPIC_NAMES } from "./transcript.mjs";

/** @typedef {import("./checks.mjs").Sample} Sample */

export const SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), "samples");
const ENVIRONMENTS = ["Tested Environment", "Adapted Engineering System"];

/**
 * Git with no global or system config, for the sample copy, the agent and the
 * checks alike, so a run doesn't depend on the machine (a global `insteadOf`
 * rewrites the remote the agent sees; a global excludes file hides files).
 */
export const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

// What the agent inherits from the parent's environment, each only when set.
// Nothing else passes: not CLAUDECODE or other CLAUDE_CODE_* variables of the
// session that started the eval, not ANTHROPIC_BASE_URL, not the parent's git
// or Node settings.
const INHERITED = ["PATH", "USER", "LOGNAME", "SHELL", "LANG", "TERM"];
// Credentials, for a machine signed in by key or token instead of the keychain.
const CREDENTIALS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

/**
 * The agent's environment: the run's HOME and TMPDIR, the few variables a shell
 * needs, no global or system git config, and a credential only when set.
 * @param {{ home: string, tmp: string, parent?: Record<string, string | undefined> }} args
 * @returns {Record<string, string>}
 */
export function agentEnv({ home, tmp, parent = process.env }) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const name of [...INHERITED, ...CREDENTIALS]) {
    const value = parent[name];
    if (value !== undefined) env[name] = value;
  }
  // npm's cache goes to the run root's npm-cache, beside HOME, so the skills
  // step's npx writes nothing in HOME (outside.mjs leaves that folder out).
  return { ...env, HOME: home, npm_config_cache: path.join(path.dirname(home), NPM_CACHE), TMPDIR: tmp, CLAUDE_CODE_TMPDIR: tmp, TMPPREFIX: `${tmp}/zsh`, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
}

/**
 * On macOS, links `<home>/Library/Keychains` to the real one: `claude` finds the
 * login keychain, where its sign-in lives, through HOME. Nothing elsewhere.
 * @param {string} home
 * @param {{ platform?: string, realHome?: string }} [opts]
 */
export function linkKeychains(home, { platform = process.platform, realHome = os.homedir() } = {}) {
  if (platform !== "darwin") return;
  fs.mkdirSync(path.join(home, "Library"), { recursive: true });
  fs.symlinkSync(path.join(realHome, "Library", "Keychains"), path.join(home, "Library", "Keychains"));
}

/**
 * The samples under SAMPLES, sorted by name, or only those named.
 * @param {string[]} [names] @returns {Sample[]}
 */
export function loadSamples(names) {
  const all = fs
    .readdirSync(SAMPLES, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(SAMPLES, e.name, "sample.json")))
    .map((e) => e.name)
    .sort();
  const unknown = (names ?? []).filter((n) => !all.includes(n));
  if (unknown.length) throw new Error(`no sample named ${unknown.join(", ")}; samples: ${all.join(", ")}`);
  return (names?.length ? all.filter((n) => names.includes(n)) : all).map((name) => {
    const data = JSON.parse(fs.readFileSync(path.join(SAMPLES, name, "sample.json"), "utf8"));
    const problem =
      !(typeof data.answers === "object" && data.answers !== null && typeof data.answers.first === "string" && Object.entries(data.answers).every(([k, v]) => TOPIC_NAMES.includes(k) && typeof v === "string")) ? `answers must give "first" and may give ${TOPIC_NAMES.slice(1).join(", ")}, each a string`
      : data.takesAll !== undefined && typeof data.takesAll !== "boolean" ? "takesAll must be true or false"
      : !ENVIRONMENTS.includes(data.expected?.environment) ? `expected.environment must be one of ${ENVIRONMENTS.join(", ")}`
      : typeof data.expected?.packages !== "object" ? "expected.packages must be an object"
      : !Array.isArray(data.rules) ? "rules must be an array"
      : data.expected.modules !== undefined && !(Array.isArray(data.expected.modules) && data.expected.modules.includes("core")) ? "expected.modules must list the modules turned on, core included"
      : null;
    if (problem) throw new Error(`samples/${name}/sample.json: ${problem}`);
    return { name, ...data };
  });
}

/**
 * Makes a fresh run root holding the agent's `home/` and `tmp/` and the sample
 * copied into a folder named after it, commits the sample, and installs the
 * skill from `skillDir` uncommitted. Nothing in the path names an eval: the
 * agent should see an ordinary project.
 * @param {{ sample: Sample, skillDir: string, tmp?: string }} args
 * @returns {{ root: string, repo: string, base: string, home: string, tmp: string }}
 */
export function prepare({ sample, skillDir, tmp = os.tmpdir() }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, "work-")));
  const home = path.join(root, "home");
  const agentTmp = path.join(root, "tmp");
  fs.mkdirSync(home);
  fs.mkdirSync(agentTmp);
  const npmCache = path.join(root, NPM_CACHE);
  fs.mkdirSync(npmCache);
  linkKeychains(home);
  const repo = path.join(root, sample.name);
  const src = path.join(SAMPLES, sample.name, "repo");
  if (fs.existsSync(src)) fs.cpSync(src, repo, { recursive: true });
  else fs.mkdirSync(repo);

  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Maintainer");
  git("config", "user.email", "maintainer@example.com");
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "initial");
  if (sample.remote) git("remote", "add", "origin", sample.remote);
  const base = git("rev-parse", "HEAD").trim();

  fs.cpSync(skillDir, path.join(repo, ".agents", "skills", "metastack"), { recursive: true });
  fs.mkdirSync(path.join(repo, ".claude", "skills"), { recursive: true });
  fs.symlinkSync("../../.agents/skills/metastack", path.join(repo, ".claude", "skills", "metastack"));
  fs.writeFileSync(path.join(repo, "skills-lock.json"), '{ "version": 1, "skills": { "metastack": {} } }\n');
  return { root, repo, base, home, tmp: agentTmp, npmCache };
}

// The skills step runs outside the sandbox: it fetches from the npm registry and
// GitHub, and writes under .claude/skills, a path the sandbox protects. Only the
// exact command the skill gives leaves it, with no other arguments, and the agent
// can't change the code it runs: sandboxed commands and the edit tools can't
// write the skill folders (.agents/skills, .claude/skills), and skill-unchanged compares the
// copy with the checkout's at the end. It runs with the run's own HOME and TMPDIR.
const SKILLS_STEP = [".agents", ".claude"].map((d) => `node ${d}/skills/metastack/scripts/skills.mjs apply --answers .metastack/answers.json`);
const SKILL_FOLDERS = [".agents/skills", ".claude/skills"];

/**
 * The `claude -p` arguments for one turn. Project and local settings only, so
 * the user's own CLAUDE.md, skills and plugins stay out; no MCP servers; Bash
 * sandboxed to limit damage. With `repo`, the sample's skills step runs outside
 * the sandbox and the skill folders are locked; without it (routing), nothing
 * leaves the sandbox. The sandbox blocks writes to HOME but not to /tmp, so
 * stayed-inside measures writes rather than trusting it.
 * @param {{ reply: string, sessionId: string | null, model: string, repo?: string }} args
 * @returns {string[]}
 */
export function claudeArgs({ reply, sessionId, model, repo }) {
  const sandbox = { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false };
  const settings = repo
    ? {
        sandbox: { ...sandbox, excludedCommands: SKILLS_STEP, filesystem: { denyWrite: SKILL_FOLDERS.map((d) => `${repo}/${d}`) } },
        permissions: { allow: SKILLS_STEP.map((c) => `Bash(${c})`), deny: SKILL_FOLDERS.map((d) => `Edit(/${repo}/${d}/**)`) },
      }
    : { sandbox };
  return [
    "-p",
    reply,
    ...(sessionId ? ["--resume", sessionId] : []),
    "--model",
    model,
    "--output-format",
    "stream-json",
    "--verbose",
    "--setting-sources",
    "project,local",
    "--strict-mcp-config",
    "--permission-mode",
    "acceptEdits",
    "--disallowedTools",
    "AskUserQuestion",
    "--settings",
    JSON.stringify(settings),
  ];
}
