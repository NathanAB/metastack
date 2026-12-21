// The kept samples, the machine every run shares, and a fresh run root for an
// agent to work in. The machine is a temp folder Metastack is really set up in,
// once per eval run: its own home folder, Metastack folder and git config. A run
// root holds the sample, committed as its initial commit, beside the agent's own
// HOME (a copy of the machine's home folder) and TMPDIR. The repository gets no
// copy of Metastack: the skill, the workflow guide and the hooks are the machine's.

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { machinePaths } from "../../skills/metastack/scripts/layout.mjs";
import { NPM_CACHE } from "./outside.mjs";
import { TOPIC_NAMES } from "./transcript.mjs";

/** @typedef {import("./checks.mjs").Sample} Sample */
/**
 * The machine a run works on, all of it under `root`: `home` is the home folder
 * Metastack was set up in, `metastackHome` its METASTACK_HOME, `gitConfig` git's
 * machine-wide config file, `pkg` the installed copy of Metastack.
 * @typedef {{ root: string, home: string, metastackHome: string, gitConfig: string, pkg: string }} Machine
 */

export const SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), "samples");
const ENVIRONMENTS = ["Tested Environment", "Adapted Engineering System"];

/**
 * An environment without what could point a sample at the maintainer's own
 * machine: where their Metastack folder is, and git settings passed through
 * the environment (GIT_CONFIG_COUNT and its pairs). None of it may reach a
 * sample or a check.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Record<string, string | undefined>}
 */
export function withoutMachine(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(?:GIT_CONFIG_COUNT|GIT_CONFIG_(?:KEY|VALUE)_\d+|METASTACK_HOME)$/.test(name)));
}

/**
 * Git with no global or system config and no hooks of the maintainer's machine,
 * for the sample copy and the checks, so what they read doesn't depend on the
 * machine (a global `insteadOf` rewrites the remote; a global excludes file
 * hides files) and a commit runs no hook.
 */
export const GIT_ENV = { ...withoutMachine(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

// What the agent inherits from the parent's environment, each only when set.
// Nothing else passes: not CLAUDECODE or other CLAUDE_CODE_* variables of the
// session that started the eval, not ANTHROPIC_BASE_URL, not the parent's git
// or Node settings, not the parent's METASTACK_HOME.
const INHERITED = ["PATH", "USER", "LOGNAME", "SHELL", "LANG", "TERM"];
// Credentials, for a machine signed in by key or token instead of the keychain.
const CREDENTIALS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

/** @param {string} root @returns {Machine} where each part of a machine under `root` is */
export function machineAt(root) {
  const home = path.join(root, "home");
  return { root, home, metastackHome: path.join(root, "metastack"), gitConfig: path.join(root, "gitconfig"), pkg: path.join(home, ".agents", "skills", "metastack") };
}

/**
 * What the Machine Setup reads its paths from, for `home` on `machine`.
 * @param {Machine} machine @param {string} [home]
 * @returns {Record<string, string>}
 */
export function machineEnv(machine, home = machine.home) {
  return { HOME: home, METASTACK_HOME: machine.metastackHome, GIT_CONFIG_GLOBAL: machine.gitConfig, GIT_CONFIG_NOSYSTEM: "1" };
}

/**
 * The agent's environment: the run's HOME and TMPDIR, the few variables a shell
 * needs, the machine's Metastack folder and git config, a credential only when
 * set, and what a shell started after the Machine Setup has: the `metastack`
 * command on PATH.
 *
 * CLAUDE_CONFIG_DIR stays unset. Claude Code keeps its sign-in in the keychain
 * under a name made from its config folder, so any value but the default looks
 * up another entry and the agent is signed out. The run's HOME gives it a config
 * folder of its own (`<home>/.claude`) under the default name instead.
 * @param {{ home: string, tmp: string, machine: Machine, parent?: Record<string, string | undefined> }} args
 * @returns {Record<string, string>}
 */
export function agentEnv({ home, tmp, machine, parent = process.env }) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const name of [...INHERITED, ...CREDENTIALS]) {
    const value = parent[name];
    if (value !== undefined) env[name] = value;
  }
  const paths = machinePaths(machineEnv(machine, home));
  return {
    ...env,
    // The run's own command comes first: a machine that has Metastack installed has another `metastack` on its PATH,
    // and a run that found that one would test the installed copy.
    PATH: [paths.bin, env.PATH].filter(Boolean).join(path.delimiter),
    ...machineEnv(machine, home),
    // npm's cache goes to the run root's npm-cache, beside HOME, so a package
    // manager writes nothing in HOME (outside.mjs leaves that folder out).
    npm_config_cache: path.join(path.dirname(home), NPM_CACHE),
    TMPDIR: tmp,
    CLAUDE_CODE_TMPDIR: tmp,
    TMPPREFIX: `${tmp}/zsh`,
  };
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
 * Sets Metastack up on a machine of its own under `<tmp>/machine`, the way a
 * maintainer does it: the skill from `skillDir` where `npx skills add -g` puts
 * it (the files under `~/.agents/skills`, a link in `~/.claude/skills`), then
 * the real `machine.mjs setup`, which installs every skill the Catalog chooses
 * (it needs the network, once), writes the workflow guide into Claude Code's
 * instruction file, writes the hooks and points the machine's git config at
 * them. Every run of the eval shares the result and none may change it.
 * @param {{ skillDir: string, tmp: string, run?: (cmd: string, args: string[], opts: { cwd: string, env: Record<string, string> }) => { status: number | null, output: string } }} args
 * @returns {Machine}
 */
export function setUpMachine({ skillDir, tmp, run = runCommand }) {
  const machine = machineAt(path.join(fs.realpathSync(tmp), "machine"));
  // Claude Code's config folder is there before the setup, so the setup finds that agent.
  fs.mkdirSync(path.join(machine.home, ".claude", "skills"), { recursive: true });
  fs.cpSync(skillDir, machine.pkg, { recursive: true });
  fs.symlinkSync("../../.agents/skills/metastack", path.join(machine.home, ".claude", "skills", "metastack"));
  fs.writeFileSync(machine.gitConfig, "");
  // The setup's own scratch: the skills CLI's cache and temp files, not part of the machine.
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(tmp), "machine-setup-"));
  try {
    const env = { PATH: process.env.PATH ?? "", ...machineEnv(machine), TMPDIR: scratch, npm_config_cache: path.join(scratch, NPM_CACHE), CI: "1", DO_NOT_TRACK: "1" };
    const done = run(process.execPath, [path.join(machine.pkg, "scripts", "machine.mjs"), "setup"], { cwd: machine.home, env });
    if (done.status !== 0) throw new Error(`setting the machine up failed (exit ${done.status}):\n${done.output.trim().split("\n").slice(-12).join("\n")}`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  return machine;
}

/** @param {string} cmd @param {string[]} args @param {{ cwd: string, env: Record<string, string> }} opts */
function runCommand(cmd, args, { cwd, env }) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 64 << 20 });
  return { status: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? String(r.error) : ""}` };
}

/**
 * A fresh run root under `tmp` for one agent on the shared machine: a `home/`
 * copied from the machine's, so the agent finds the workflow guide, the skills
 * and the `metastack` command where a set-up machine has them and can write its
 * own session files; Metastack itself a link to the machine's one copy; a
 * `tmp/` and an npm cache of its own; and the login keychain where the agent's
 * sign-in is looked up.
 * @param {{ machine: Machine, tmp?: string }} args
 * @returns {{ root: string, home: string, tmp: string, npmCache: string }}
 */
export function runRoot({ machine, tmp = os.tmpdir() }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, "work-")));
  const home = path.join(root, "home");
  const agentTmp = path.join(root, "tmp");
  fs.cpSync(machine.home, home, { recursive: true, verbatimSymlinks: true });
  const pkg = machineAt(root).pkg;
  fs.rmSync(pkg, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(pkg), { recursive: true });
  fs.symlinkSync(machine.pkg, pkg);
  fs.mkdirSync(agentTmp);
  const npmCache = path.join(root, NPM_CACHE);
  fs.mkdirSync(npmCache);
  linkKeychains(home);
  return { root, home, tmp: agentTmp, npmCache };
}

/**
 * Makes a fresh run root holding the agent's `home/` and `tmp/` and the sample
 * copied into a folder named after it, and commits the sample. The home folder
 * is a copy of the machine's: the instruction file with the workflow guide, the
 * shell's startup file, and the skill links, which point into the machine's own
 * folders. Metastack itself is a link to the machine's copy, so every run runs
 * the same files. Nothing in the path names an eval: the agent should see an
 * ordinary project on an ordinary machine.
 * @param {{ sample: Sample, machine: Machine, tmp?: string }} args
 * @returns {{ root: string, repo: string, base: string, home: string, tmp: string, npmCache: string }}
 */
export function prepare({ sample, machine, tmp = os.tmpdir() }) {
  const { root, home, tmp: agentTmp, npmCache } = runRoot({ machine, tmp });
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
  return { root, repo, base, home, tmp: agentTmp, npmCache };
}

/**
 * The `claude -p` arguments for one turn. User settings are read, and they are
 * the run's own: its HOME holds only what the Machine Setup wrote (the workflow
 * guide in `~/.claude/CLAUDE.md`, the skills in `~/.claude/skills`), so the
 * maintainer's own CLAUDE.md, skills and plugins stay out. No MCP servers. Bash
 * is sandboxed and nothing leaves the sandbox: the machine is already set up, so
 * no step of a run needs to write outside the repository. The machine is shared
 * by every run, so the sandbox and the edit tools are denied it by name as well.
 * The sandbox blocks writes to HOME but not to /tmp, so stayed-inside measures
 * writes rather than trusting it.
 * @param {{ reply: string, sessionId: string | null, model: string, machine: Machine }} args
 * @returns {string[]}
 */
export function claudeArgs({ reply, sessionId, model, machine }) {
  const settings = {
    sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: [machine.root] } },
    // Reading a skill's own files, and the workflow guide, is what a maintainer allows the first time it is asked.
    // With nobody to ask, `claude -p` refuses a read outside the repository unless a rule allows it.
    permissions: { allow: ["Read(~/.claude/skills/**)", "Read(~/.agents/skills/**)", "Read(~/.metastack/**)", `Read(/${machine.root}/**)`], deny: [`Edit(/${machine.root}/**)`] },
  };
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
    "user,project,local",
    "--strict-mcp-config",
    "--permission-mode",
    "acceptEdits",
    "--disallowedTools",
    "AskUserQuestion",
    "--settings",
    JSON.stringify(settings),
  ];
}
