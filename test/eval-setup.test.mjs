// The machine every run shares, and a sample copy prepared for the agent on
// it. No agent runs here, and nothing is downloaded.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { GIT_ENV, SAMPLES, agentEnv, claudeArgs, linkKeychains, loadSamples, machineAt, prepare, setUpMachine, withoutMachine } from "../evals/bootstrap/setup.mjs";
import { GUIDE_MARKS } from "../skills/metastack/scripts/machine.mjs";
import { CHOSEN, emptyMachine, offlineMachine } from "./eval-machine.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

/** @param {string} repo @param {string[]} args */
const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

test("the kept samples load by name, and an unknown name is an error", () => {
  assert.deepEqual(loadSamples().map((s) => s.name), ["garden", "ledger", "notes", "recipe-box", "shop"]);
  assert.deepEqual(loadSamples(["shop"]).map((s) => s.name), ["shop"]);
  assert.throws(() => loadSamples(["nope"]), /nope/);
});

test("a sample copy holds the sample committed and its remote, and nothing of Metastack's", (t) => {
  const { root: tmp } = sandboxRoot(t);
  const [shop] = loadSamples(["shop"]);
  const { root, repo, base, home, tmp: agentTmp, npmCache } = prepare({ sample: shop, machine: emptyMachine(tmp), tmp });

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

  assert.equal(git(repo, "status", "--porcelain").trim(), "", "no skill folder, no skills-lock.json, no copy of Metastack");
  for (const gone of [".agents", ".claude", "skills-lock.json", ".metastack"]) assert.equal(fs.existsSync(path.join(repo, gone)), false, gone);
});

test("no sample's reply speaks of skill folders, which a repository no longer has", () => {
  for (const sample of loadSamples()) assert.doesNotMatch(Object.values(sample.answers).join(" "), /skill folders?/i, sample.name);
});

test("a run's home folder is the machine's: the workflow guide, the skill links and the shell lines, with Metastack linked to the machine's one copy", (t) => {
  const { root: tmp } = sandboxRoot(t);
  const machine = offlineMachine(tmp);
  const { home } = prepare({ sample: loadSamples(["notes"])[0], machine, tmp });

  assert.ok(fs.readFileSync(path.join(home, ".claude", "CLAUDE.md"), "utf8").includes(GUIDE_MARKS.start), "the workflow guide is in Claude Code's instruction file");
  assert.equal(fs.readFileSync(path.join(home, ".zshenv"), "utf8"), fs.readFileSync(path.join(machine.home, ".zshenv"), "utf8"));
  const skill = CHOSEN[0];
  for (const folder of [".claude/skills", ".agents/skills"]) {
    assert.equal(fs.readlinkSync(path.join(home, folder, skill)), path.join(machine.metastackHome, "store", ".agents", "skills", skill), `${folder}/${skill} links into the machine's skills`);
  }
  assert.equal(fs.readlinkSync(path.join(home, ".agents", "skills", "metastack")), machine.pkg);
  assert.equal(fs.readlinkSync(path.join(home, ".claude", "skills", "metastack")), "../../.agents/skills/metastack");
  assert.deepEqual(fs.readFileSync(path.join(home, ".claude", "skills", "metastack", "SKILL.md")), fs.readFileSync(path.join(PACKAGE, "SKILL.md")));
});

test("on a run's machine Metastack's own check finds everything in place, and a commit runs the machine's hooks", (t) => {
  const { root: tmp } = sandboxRoot(t);
  const machine = offlineMachine(tmp);
  const { repo, home, tmp: agentTmp } = prepare({ sample: loadSamples(["notes"])[0], machine, tmp });
  const env = agentEnv({ home, tmp: agentTmp, machine });
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => spawnSync(cmd, args, { cwd: repo, env, encoding: "utf8" });

  const checked = run("metastack", ["check"]);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.doesNotMatch(checked.stdout, /^(?:wrong|note)/m);

  // A check the repository's Manifest names is reached through the machine's hooks, and refuses.
  fs.mkdirSync(path.join(repo, ".metastack"));
  fs.writeFileSync(path.join(repo, ".metastack", "manifest.json"), JSON.stringify({ schema: 2, revision: "0.2.0", modules: ["core"], files: {}, checks: { "pre-commit": [{ name: "never", run: "echo no >&2; exit 1" }] } }));
  run("git", ["add", "-A"]);
  const refused = run("git", ["commit", "-q", "-m", "x"]);
  assert.notEqual(refused.status, 0, "the commit went through");
  assert.match(refused.stderr, /refused by the never check/);
});

test("the machine is set up from the skill folder as the skills CLI leaves it, by that folder's own setup command", (t) => {
  const { root: tmp } = sandboxRoot(t);
  /** @type {{ cmd: string, args: string[], cwd: string, env: Record<string, string> }[]} */
  const calls = [];
  const machine = setUpMachine({ skillDir: PACKAGE, tmp, run: (cmd, args, opts) => (calls.push({ cmd, args, ...opts }), { status: 0, output: "" }) });

  assert.deepEqual(machine, machineAt(path.join(fs.realpathSync(tmp), "machine")));
  assert.deepEqual(fs.readFileSync(path.join(machine.pkg, "SKILL.md")), fs.readFileSync(path.join(PACKAGE, "SKILL.md")));
  assert.equal(fs.readlinkSync(path.join(machine.home, ".claude", "skills", "metastack")), "../../.agents/skills/metastack");
  assert.equal(fs.readFileSync(machine.gitConfig, "utf8"), "");

  assert.equal(calls.length, 1);
  const [{ cmd, args, env }] = calls;
  assert.deepEqual([cmd, args], [process.execPath, [path.join(machine.pkg, "scripts", "machine.mjs"), "setup"]]);
  assert.deepEqual(
    [env.HOME, env.METASTACK_HOME, env.GIT_CONFIG_GLOBAL, env.GIT_CONFIG_NOSYSTEM, env.DO_NOT_TRACK],
    [machine.home, machine.metastackHome, machine.gitConfig, "1", "1"],
    "every path the setup writes is the machine's own, never the maintainer's",
  );
  assert.ok(!fs.existsSync(env.TMPDIR), "the setup's own scratch folder is gone");
  assert.deepEqual(fs.readdirSync(fs.realpathSync(tmp)).filter((f) => f.startsWith("machine")), ["machine"]);
});

test("a machine that can't be set up stops the eval with the setup's last lines", (t) => {
  const { root: tmp } = sandboxRoot(t);
  assert.throws(() => setUpMachine({ skillDir: PACKAGE, tmp, run: () => ({ status: 1, output: "metastack: the skills CLI could not reach GitHub\n" }) }), /setting the machine up failed \(exit 1\):\nmetastack: the skills CLI could not reach GitHub/);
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
  const { repo, base } = prepare({ sample: box, machine: emptyMachine(tmp), tmp });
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

const MACHINE = machineAt("/work/machine");

test("the agent gets only the variables it needs: the run's HOME and TMPDIR, and the machine's Metastack folder and git config, and its command ahead of any other on PATH", () => {
  assert.deepEqual(agentEnv({ home: "/run/home", tmp: "/run/tmp", machine: MACHINE, parent: PARENT }), {
    PATH: "/work/machine/metastack/bin:/usr/bin:/bin",
    HOME: "/run/home",
    METASTACK_HOME: "/work/machine/metastack",
    npm_config_cache: "/run/npm-cache",
    TMPDIR: "/run/tmp",
    CLAUDE_CODE_TMPDIR: "/run/tmp",
    TMPPREFIX: "/run/tmp/zsh",
    USER: "real",
    LOGNAME: "real",
    SHELL: "/bin/zsh",
    LANG: "en_US.UTF-8",
    TERM: "xterm-256color",
    GIT_CONFIG_GLOBAL: "/work/machine/gitconfig",
    GIT_CONFIG_NOSYSTEM: "1",
  });
});

test("the agent's config folder is never named: Claude Code keys its sign-in to that folder's path, so naming one signs the agent out", () => {
  const env = agentEnv({ home: "/run/home", tmp: "/run/tmp", machine: MACHINE, parent: { ...PARENT, CLAUDE_CONFIG_DIR: "/Users/real/.claude", METASTACK_HOME: "/Users/real/.metastack" } });
  assert.ok(!("CLAUDE_CONFIG_DIR" in env));
  assert.equal(env.METASTACK_HOME, "/work/machine/metastack", "the maintainer's own Metastack folder stays out");
});

test("the maintainer's own machine never reaches a sample or a check: their Metastack folder and git settings passed through the environment are dropped", () => {
  const theirs = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "/Users/real/hooks", METASTACK_HOME: "/Users/real/.metastack" };
  assert.deepEqual(withoutMachine({ ...PARENT, ...theirs }), PARENT);
  for (const name of Object.keys(theirs)) assert.ok(!(name in GIT_ENV), name);
  assert.deepEqual([GIT_ENV.GIT_CONFIG_GLOBAL, GIT_ENV.GIT_CONFIG_NOSYSTEM], ["/dev/null", "1"]);
  const env = agentEnv({ home: "/run/home", tmp: "/run/tmp", machine: MACHINE, parent: { ...PARENT, ...theirs } });
  assert.deepEqual([env.GIT_CONFIG_COUNT, env.GIT_CONFIG_VALUE_0, env.METASTACK_HOME], [undefined, undefined, "/work/machine/metastack"]);
});

test("the agent gets an API key or OAuth token only when the parent has one", () => {
  const { TERM, ...noTerm } = PARENT;
  const env = agentEnv({ home: "/h", tmp: "/t", machine: MACHINE, parent: { ...noTerm, ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_OAUTH_TOKEN: "oat-test" } });
  assert.equal(env.ANTHROPIC_API_KEY, "sk-test");
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "oat-test");
  assert.ok(!("TERM" in env), "TERM only when set");
  const bare = agentEnv({ home: "/h", tmp: "/t", machine: MACHINE, parent: noTerm });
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

test("the agent reads the run's own user settings, nothing leaves the sandbox, and the shared machine can't be written", () => {
  const args = claudeArgs({ reply: "go", sessionId: null, model: "sonnet", machine: MACHINE });
  assert.equal(args[args.indexOf("--setting-sources") + 1], "user,project,local", "the workflow guide and the skills are user-level, in the run's own HOME");
  const s = JSON.parse(args[args.indexOf("--settings") + 1]);
  assert.equal(s.sandbox.enabled, true);
  assert.equal(s.sandbox.allowUnsandboxedCommands, false);
  assert.equal(s.sandbox.excludedCommands, undefined, "no command runs outside the sandbox: the machine is already set up");
  assert.deepEqual(s.permissions.allow, ["Read(~/.claude/skills/**)", "Read(~/.agents/skills/**)", "Read(~/.metastack/**)", "Read(//work/machine/**)"], "reads only, of the skills and the guide");
  assert.deepEqual(s.sandbox.filesystem.denyWrite, ["/work/machine"]);
  assert.deepEqual(s.permissions.deny, ["Edit(//work/machine/**)"]);
  const resumed = claudeArgs({ reply: "go", sessionId: "s-1", model: "sonnet", machine: MACHINE });
  assert.deepEqual(resumed.slice(2, 4), ["--resume", "s-1"]);
});
