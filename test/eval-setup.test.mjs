// Preparing a sample copy for the agent, as `npx skills add` leaves a repo.
// No agent runs here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { SAMPLES, agentEnv, linkKeychains, loadSamples, prepare } from "../evals/bootstrap/setup.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

/** @param {string} repo @param {string[]} args */
const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

test("the kept samples load by name, and an unknown name is an error", () => {
  assert.deepEqual(loadSamples().map((s) => s.name), ["garden", "ledger", "notes", "recipe-box", "shop"]);
  assert.deepEqual(loadSamples(["shop"]).map((s) => s.name), ["shop"]);
  assert.throws(() => loadSamples(["nope"]), /nope/);
});

test("a sample copy holds the sample committed, its remote, and the skill installed but uncommitted", (t) => {
  const { root: tmp } = sandboxRoot(t);
  const [shop] = loadSamples(["shop"]);
  const { root, repo, base, home, tmp: agentTmp, npmCache } = prepare({ sample: shop, skillDir: PACKAGE, tmp });

  assert.equal(path.basename(repo), "shop");
  assert.deepEqual(fs.readdirSync(root).sort(), ["home", "npm-cache", "shop", "tmp"]);
  assert.deepEqual([repo, home, agentTmp, npmCache], ["shop", "home", "tmp", "npm-cache"].map((d) => path.join(root, d)));
  assert.doesNotMatch(path.relative(tmp, repo), /eval|test|sample|bench|judge/i);
  assert.equal(git(repo, "rev-parse", "HEAD").trim(), base);
  assert.equal(git(repo, "rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(git(repo, "config", "--get", "remote.origin.url").trim(), "https://github.com/acme/shop.git");

  const committed = git(repo, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n").sort();
  const sampleFiles = fs
    .readdirSync(path.join(SAMPLES, "shop", "repo"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(path.join(SAMPLES, "shop", "repo"), path.join(e.parentPath, e.name)))
    .sort();
  assert.deepEqual(committed, sampleFiles);
  assert.ok(committed.includes(".husky/pre-commit"));

  assert.deepEqual(git(repo, "status", "--porcelain").trim().split("\n").sort(), ["?? .agents/", "?? .claude/", "?? skills-lock.json"]);
  assert.equal(fs.readlinkSync(path.join(repo, ".claude", "skills", "metastack")), "../../.agents/skills/metastack");
  assert.deepEqual(fs.readFileSync(path.join(repo, ".agents/skills/metastack/SKILL.md")), fs.readFileSync(path.join(PACKAGE, "SKILL.md")));
});

test("the notes sample turns an optional module on, in a repository with no dependencies to install", () => {
  const [notes] = loadSamples(["notes"]);
  assert.deepEqual(notes.expected.modules, ["core", "worktree"]);
  assert.match(notes.answers.first, /Only the worktrees guardrail/);
  const pkg = JSON.parse(fs.readFileSync(path.join(SAMPLES, "notes", "repo", "package.json"), "utf8"));
  assert.deepEqual([pkg.dependencies, pkg.devDependencies], [undefined, undefined]);
});

test("an empty sample gets an empty initial commit and no remote", (t) => {
  const { root: tmp } = sandboxRoot(t);
  const [box] = loadSamples(["recipe-box"]);
  const { repo, base } = prepare({ sample: box, skillDir: PACKAGE, tmp });
  assert.equal(git(repo, "rev-parse", "HEAD").trim(), base);
  assert.equal(git(repo, "ls-tree", "-r", "HEAD").trim(), "");
  assert.equal(git(repo, "remote").trim(), "");
});

const PARENT = {
  PATH: "/usr/bin:/bin",
  HOME: "/Users/real",
  TMPDIR: "/var/folders/real/T",
  USER: "real",
  LOGNAME: "real",
  SHELL: "/bin/zsh",
  LANG: "en_US.UTF-8",
  TERM: "xterm-256color",
  CLAUDECODE: "1",
  CLAUDE_CODE_ENTRYPOINT: "cli",
  CLAUDE_CODE_SSE_PORT: "1234",
  ANTHROPIC_BASE_URL: "https://proxy.example.com",
  GIT_DIR: "/elsewhere/.git",
  NODE_OPTIONS: "--require /real/hook.js",
  SECRET_TOKEN: "s3cret",
};

test("the agent gets only the variables it needs, with the run's HOME and TMPDIR for it, for Claude Code and for zsh, and no global git config", () => {
  assert.deepEqual(agentEnv({ home: "/run/home", tmp: "/run/tmp", parent: PARENT }), {
    PATH: "/usr/bin:/bin",
    HOME: "/run/home",
    npm_config_cache: "/run/npm-cache",
    TMPDIR: "/run/tmp",
    CLAUDE_CODE_TMPDIR: "/run/tmp",
    TMPPREFIX: "/run/tmp/zsh",
    USER: "real",
    LOGNAME: "real",
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    TERM: "xterm-256color",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  });
});

test("the agent gets an API key or OAuth token only when the parent has one", () => {
  const { TERM, ...noTerm } = PARENT;
  const env = agentEnv({ home: "/h", tmp: "/t", parent: { ...noTerm, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_OAUTH_TOKEN: "oat-test" } });
  assert.equal(env.ANTHROPIC_API_KEY, "sk-test");
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "oat-test");
  assert.ok(!("TERM" in env), "TERM only when set");
  const bare = agentEnv({ home: "/h", tmp: "/t", parent: noTerm });
  assert.ok(!("ANTHROPIC_API_KEY" in bare) && !("CLAUDE_CODE_OAUTH_TOKEN" in bare));
});

test("on macOS the run's HOME links to the real login keychains, and elsewhere it gets nothing", (t) => {
  const { root } = sandboxRoot(t);
  const realHome = path.join(root, "real");
  fs.mkdirSync(path.join(realHome, "Library", "Keychains"), { recursive: true });

  const mac = path.join(root, "mac-home");
  linkKeychains(mac, { platform: "darwin", realHome });
  assert.equal(fs.readlinkSync(path.join(mac, "Library", "Keychains")), path.join(realHome, "Library", "Keychains"));

  const linux = path.join(root, "linux-home");
  fs.mkdirSync(linux);
  linkKeychains(linux, { platform: "linux", realHome });
  assert.deepEqual(fs.readdirSync(linux), []);
});

test("only the skills step with its fixed arguments leaves the sandbox, and the agent can't change the skill it runs", async () => {
  const { claudeArgs } = await import("../evals/bootstrap/setup.mjs");
  const settingsOf = (/** @type {string[]} */ args) => JSON.parse(args[args.indexOf("--settings") + 1]);
  const repo = "/work/recipe-box";
  const s = settingsOf(claudeArgs({ reply: "go", sessionId: null, model: "sonnet", repo }));
  assert.equal(s.sandbox.enabled, true);
  assert.equal(s.sandbox.allowUnsandboxedCommands, false);
  const fixed = [".agents", ".claude"].map((d) => `node ${d}/skills/metastack/scripts/skills.mjs apply --answers .metastack/answers.json`);
  assert.deepEqual(s.sandbox.excludedCommands, fixed, "no wildcard: other arguments stay sandboxed");
  assert.deepEqual(s.permissions.allow, fixed.map((c) => `Bash(${c})`));
  // Only the skill folders: a pack's setup writes elsewhere under .claude, such as pstack's model sheet.
  const folders = [".agents/skills", ".claude/skills"];
  assert.deepEqual(s.sandbox.filesystem.denyWrite, folders.map((d) => `${repo}/${d}`));
  assert.deepEqual(s.permissions.deny, folders.map((d) => `Edit(/${repo}/${d}/**)`));
  // A run with no skill folder of its own (routing) excludes nothing.
  const routing = settingsOf(claudeArgs({ reply: "go", sessionId: null, model: "sonnet" }));
  assert.equal(routing.sandbox.excludedCommands, undefined);
  assert.equal(routing.permissions, undefined);
});
