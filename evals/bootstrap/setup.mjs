// The kept samples, and a fresh copy of one for an agent to work in: the
// sample committed as its initial commit, then metastack installed the way
// `npx skills add` leaves it (a copy, a symlink, skills-lock.json, uncommitted).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {import("./checks.mjs").Sample} Sample */

export const SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), "samples");
const ENVIRONMENTS = ["Tested Environment", "Adapted Engineering System"];

/**
 * Git with no global or system config, for the sample copy, the agent and the
 * checks alike, so a run doesn't depend on the machine (a global `insteadOf`
 * rewrites the remote the agent sees; a global excludes file hides files).
 */
export const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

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
      typeof data.interviewReply !== "string" ? "interviewReply must be a string"
      : !ENVIRONMENTS.includes(data.expected?.environment) ? `expected.environment must be one of ${ENVIRONMENTS.join(", ")}`
      : typeof data.expected?.packages !== "object" ? "expected.packages must be an object"
      : !Array.isArray(data.rules) ? "rules must be an array"
      : null;
    if (problem) throw new Error(`samples/${name}/sample.json: ${problem}`);
    return { name, ...data };
  });
}

/**
 * Copies a sample into a fresh temp folder named after it, commits it, and
 * installs the skill from `skillDir` uncommitted. Nothing in the path names an
 * eval: the agent should see an ordinary project.
 * @param {{ sample: Sample, skillDir: string, tmp?: string }} args
 * @returns {{ root: string, repo: string, base: string }}
 */
export function prepare({ sample, skillDir, tmp = os.tmpdir() }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmp, "work-")));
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
  return { root, repo, base };
}

/**
 * The `claude -p` arguments for one turn. Project and local settings only, so
 * the user's own CLAUDE.md, skills and plugins stay out; no MCP servers; Bash
 * sandboxed so a write outside the repo is blocked, not only reported.
 * @param {{ reply: string, sessionId: string | null, model: string }} args
 * @returns {string[]}
 */
export function claudeArgs({ reply, sessionId, model }) {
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
    JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false } }),
  ];
}
