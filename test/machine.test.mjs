// The Machine Setup as a maintainer's machine sees it: what `setup` writes
// outside any repository, that it changes a shared file only between its
// markers, that `check` names what broke, and that `remove` puts every file
// back. Every run is in a temp HOME with its own machine-wide git config. The
// skills step is a stand-in, since the real one downloads with the skills CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { HOOKS, machinePaths, readMachineRecord, writeMachineRecord } from "../skills/metastack/scripts/layout.mjs";
import { GUIDE_MARKS, SHELL_MARKS, check, commandShim, fingerprint, guideBlock, remove, revisionOf, setup, shellBlock } from "../skills/metastack/scripts/machine.mjs";
import { PACKAGE, sandboxRoot, snapshot } from "./helpers.mjs";

const MACHINE = path.join(PACKAGE, "scripts", "machine.mjs");
const SKILLS = ["grill-with-docs", "poteto-mode"];
const MINE = "# Mine\n\nNever force-push.";

/**
 * A stand-in for the skills step that leaves what the real one does: each
 * skill in the Skill Store, a link to it in two skill folders, and the
 * `skills` key of the Machine Record.
 * @param {{ choice: unknown }[]} calls
 */
function fakeSkills(calls) {
  return (/** @type {{ env: NodeJS.ProcessEnv, choice: unknown }} */ { env, choice }) => {
    calls.push({ choice });
    const at = machinePaths(env);
    const folders = [path.join(at.home, ".agents", "skills"), path.join(at.home, ".claude", "skills")];
    for (const name of SKILLS) {
      fs.mkdirSync(path.join(at.storeSkills, name), { recursive: true });
      if (!fs.existsSync(path.join(at.storeSkills, name, "SKILL.md"))) fs.writeFileSync(path.join(at.storeSkills, name, "SKILL.md"), `# ${name}\n`);
      for (const folder of folders) {
        fs.mkdirSync(folder, { recursive: true });
        if (!fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })) fs.symlinkSync(path.join(at.storeSkills, name), path.join(folder, name), "dir");
      }
    }
    const record = readMachineRecord(env);
    writeMachineRecord({ ...record, skills: { choice: choice ?? record?.skills?.choice ?? { packs: [], add: [], drop: [] }, installed: SKILLS, links: Object.fromEntries(folders.map((f) => [f, SKILLS])) } }, env);
    return { lines: ["Skills:", ...SKILLS.map((n) => `  ${n}: unchanged at abc1234`), "Done: the skills step finished."], installed: SKILLS, setup: [] };
  };
}

/**
 * A machine with Claude Code, Codex and Antigravity on it, and nothing of Metastack's yet.
 * @param {import("node:test").TestContext} t @param {{ gitconfig?: string | null, pkg?: string }} [opts]
 */
function machine(t, { gitconfig = "[user]\n\tname = Test\n", pkg = PACKAGE } = {}) {
  const sb = sandboxRoot(t);
  // On a machine that has Metastack, PATH already holds the real `metastack` command: leave it out, so the one found is the sandbox's.
  const PATH = (sb.env.PATH ?? "").split(path.delimiter).filter((dir) => !fs.existsSync(path.join(dir, "metastack"))).join(path.delimiter);
  const env = /** @type {NodeJS.ProcessEnv} */ ({ ...sb.env, PATH, GIT_CONFIG_GLOBAL: path.join(sb.root, "gitconfig") });
  const home = /** @type {string} */ (env.HOME);
  for (const dir of [".claude/skills", ".agents/skills", ".codex", ".gemini/config"]) fs.mkdirSync(path.join(home, dir), { recursive: true });
  if (gitconfig !== null) fs.writeFileSync(/** @type {string} */ (env.GIT_CONFIG_GLOBAL), gitconfig);
  /** @type {string[]} */ const lines = [];
  /** @type {{ choice: unknown }[]} */ const calls = [];
  const log = (/** @type {string} */ l) => lines.push(l);
  return {
    root: sb.root,
    env,
    home,
    paths: machinePaths(env),
    lines,
    calls,
    text: () => lines.join("\n"),
    /** @param {object} [options] */
    setup: (options = {}) => setup({ env, pkg, options, log, applySkills: /** @type {any} */ (fakeSkills(calls)) }),
    check: () => ((lines.length = 0), check({ env, log })),
    remove: () => remove({ env, log }),
    read: (/** @type {string} */ rel) => fs.readFileSync(path.join(home, rel), "utf8"),
    write: (/** @type {string} */ rel, /** @type {string} */ text) => fs.writeFileSync(path.join(home, rel), text),
    gitconfig: () => spawnSync("git", ["config", "--global", "--get", "core.hooksPath"], { env, encoding: "utf8" }).stdout.trim(),
  };
}

/** What `sh -c` prints after `script`, with this environment. */
const shell = (/** @type {string} */ sh, /** @type {string} */ script, /** @type {NodeJS.ProcessEnv} */ env, /** @type {string} */ cwd = /** @type {string} */ (env.HOME)) => {
  const r = spawnSync(sh, ["-c", script], { env, cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
};

test("a first setup writes the guide for each coding agent, the hook folder, git's setting, the shell lines, the command and the record", (t) => {
  const m = machine(t);
  m.write(".bashrc", "alias ll='ls -l'\n");
  m.setup();
  const guide = fs.readFileSync(m.paths.guide, "utf8");
  assert.match(guide, /^# Workflow guide$/m);
  for (const file of [".claude/CLAUDE.md", ".codex/AGENTS.md", ".gemini/config/AGENTS.md"]) {
    assert.equal(m.read(file), guideBlock(guide) + "\n", file);
    assert.ok(m.read(file).startsWith(`${GUIDE_MARKS.start}\n<!-- Metastack manages the lines between these two markers`), file);
    assert.ok(m.read(file).endsWith(`${GUIDE_MARKS.end}\n`), file);
  }
  assert.deepEqual(fs.readdirSync(m.paths.hooks).sort(), [...HOOKS].sort());
  for (const hook of HOOKS) {
    assert.ok(fs.statSync(path.join(m.paths.hooks, hook)).mode & 0o111, `${hook} isn't executable`);
    assert.ok(fs.readFileSync(path.join(m.paths.hooks, hook), "utf8").includes(path.join(PACKAGE, "scripts", "hook.mjs")), hook);
  }
  assert.equal(m.gitconfig(), m.paths.hooks);
  const block = shellBlock({ bin: m.paths.bin });
  assert.equal(m.read(".zshenv"), block + "\n");
  assert.equal(m.read(".bashrc"), `alias ll='ls -l'\n\n${block}\n`);
  assert.equal(fs.existsSync(path.join(m.home, ".bash_profile")), false, "a bash file that didn't exist was made");
  const command = path.join(m.paths.bin, "metastack");
  assert.equal(fs.readFileSync(command, "utf8"), commandShim({ node: process.execPath, pkg: PACKAGE }));
  assert.ok(fs.statSync(command).mode & 0o111);

  const record = readMachineRecord(m.env);
  assert.equal(record.revision, revisionOf(PACKAGE));
  assert.equal(record.pkg, PACKAGE);
  assert.deepEqual(record.choices, { "commit-approval": "agent", "merge-approval": "maintainer" });
  assert.equal(record.guide, fingerprint(guide));
  assert.deepEqual(record.skills.installed, SKILLS, "the skills step's own key is kept");
  assert.deepEqual(record.wired, {
    git: { file: m.env.GIT_CONFIG_GLOBAL, value: m.paths.hooks, replaced: null, createdFile: false, addedSection: true },
    shell: [
      { file: path.join(m.home, ".zshenv"), created: true, sep: "" },
      { file: path.join(m.home, ".bashrc"), created: false, sep: "\n" },
    ],
    instructions: [
      { harness: "claude-code", file: path.join(m.home, ".claude", "CLAUDE.md"), created: true, sep: "" },
      { harness: "codex", file: path.join(m.home, ".codex", "AGENTS.md"), created: true, sep: "" },
      { harness: "antigravity", file: path.join(m.home, ".gemini", "config", "AGENTS.md"), created: true, sep: "" },
    ],
    hooks: m.paths.hooks,
    bin: command,
    link: null,
    node: process.execPath,
  });
  assert.ok(!fs.existsSync(path.join(m.home, ".local")), "no ~/.local/bin is made for the command's link");
  assert.match(m.text(), /Skills: 2 installed, 0 changed in this run/);
  assert.doesNotMatch(m.text(), /unchanged at/, "the summary lists each skill without --verbose");
  assert.match(m.text(), /Coding agents found: Claude Code, Codex and Antigravity\./);
  assert.match(m.text(), /open a new shell/i);
  assert.match(m.text(), /ask your coding agent to set up Metastack/);
});

test("opencode, Zed and GitHub Copilot each get the workflow guide in their own instruction file, where they are on the machine", (t) => {
  const m = machine(t);
  for (const dir of [".config/opencode", ".config/zed", ".copilot"]) fs.mkdirSync(path.join(m.home, dir), { recursive: true });
  m.setup();
  for (const rel of [".config/opencode/AGENTS.md", ".config/zed/AGENTS.md", ".copilot/copilot-instructions.md"]) {
    assert.match(m.read(rel), /^<!-- metastack:start -->\n[\s\S]*## How work moves[\s\S]*<!-- metastack:end -->\n$/, rel);
  }
  assert.match(m.text(), /Coding agents found: Claude Code, Codex, Antigravity, GitHub Copilot, opencode and Zed\./);
  assert.equal(m.check(), 0, m.text());

  const other = machine(t);
  other.setup();
  assert.ok(!fs.existsSync(path.join(other.home, ".config")), "a coding agent that isn't on the machine gets no file");
});

test("opencode's instruction file follows XDG_CONFIG_HOME", (t) => {
  const m = machine(t);
  m.env.XDG_CONFIG_HOME = path.join(m.root, "xdg");
  fs.mkdirSync(path.join(m.env.XDG_CONFIG_HOME, "opencode"), { recursive: true });
  m.setup();
  assert.match(fs.readFileSync(path.join(m.env.XDG_CONFIG_HOME, "opencode", "AGENTS.md"), "utf8"), /## How work moves/);
});

test("an instruction file longer than Antigravity reads is said by setup and by check, and nothing of the maintainer's is cut", (t) => {
  const m = machine(t);
  const mine = `${"A rule of my own, kept as it is.\n".repeat(800)}`;
  m.write(".gemini/config/AGENTS.md", mine);
  m.setup();
  assert.ok(m.read(".gemini/config/AGENTS.md").startsWith(mine));
  assert.match(m.text(), /^~\/\.gemini\/config\/AGENTS\.md is \d+ bytes, and Antigravity reads only the first 24000, so the end of it is cut off\. Shorten your own text in that file\.$/m);
  assert.equal(m.check(), 1, m.text());
  assert.match(m.text(), /^wrong  the workflow guide in ~\/\.gemini\/config\/AGENTS\.md: the file is \d+ bytes and its coding agent reads only the first 24000, so the end of it is cut off\. Fix: shorten your own text in that file$/m);
  assert.doesNotMatch(m.text(), /wrong  the workflow guide in ~\/\.claude/);
});

test("where ~/.local/bin exists the command is linked there, for a shell that never reads the shell files; check and remove follow the link", (t) => {
  const m = machine(t);
  const bin = path.join(m.home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  m.setup();
  const link = path.join(bin, "metastack");
  assert.equal(fs.readlinkSync(link), path.join(m.paths.bin, "metastack"));
  assert.equal(readMachineRecord(m.env).wired.link, link);
  // PATH as an app opened before the setup has it: ~/.local/bin, and nothing of Metastack's.
  const found = spawnSync("/bin/sh", ["-c", "command -v metastack"], { env: { ...m.env, PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin` }, encoding: "utf8" });
  assert.equal(found.stdout.trim(), link);

  const again = m.lines.length;
  m.setup();
  assert.doesNotMatch(m.lines.slice(again).join("\n"), /\.local\/bin/, "a second run doesn't write it again");
  assert.equal(m.check(), 0, m.text());
  assert.match(m.text(), /^ok     the command's link in ~\/\.local\/bin\/metastack$/m);

  fs.rmSync(link);
  assert.equal(m.check(), 1);
  assert.match(m.text(), /^wrong  the command's link in ~\/\.local\/bin\/metastack: it is missing or leads somewhere else\. Fix: /m);
  m.setup();
  assert.equal(fs.readlinkSync(link), path.join(m.paths.bin, "metastack"));

  m.remove();
  assert.ok(!fs.lstatSync(link, { throwIfNoEntry: false }));
  assert.ok(fs.existsSync(bin), "the folder isn't Metastack's");
});

test("a metastack already in ~/.local/bin that isn't this one is left alone, and setup says so", (t) => {
  const m = machine(t);
  const link = path.join(m.home, ".local", "bin", "metastack");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.writeFileSync(link, "#!/bin/sh\necho other\n", { mode: 0o755 });
  m.setup();
  assert.equal(fs.readFileSync(link, "utf8"), "#!/bin/sh\necho other\n");
  assert.match(m.text(), /^~\/\.local\/bin\/metastack is a metastack that isn't this one, so it was left alone\./m);
  assert.equal(readMachineRecord(m.env).wired.link, null);
  assert.equal(m.check(), 0, m.text());
  m.remove();
  assert.ok(fs.existsSync(link));
});

test("what a maintainer wrote in an instruction file stays byte for byte, through a setup and a later one with a changed guide", (t) => {
  const m = machine(t);
  m.write(".claude/CLAUDE.md", MINE);
  m.write(".codex/AGENTS.md", "Use tabs.\n");
  m.setup();
  const first = guideBlock(fs.readFileSync(m.paths.guide, "utf8"));
  assert.equal(m.read(".claude/CLAUDE.md"), `${MINE}\n\n${first}\n`);
  assert.equal(m.read(".codex/AGENTS.md"), `Use tabs.\n\n${first}\n`);

  fs.appendFileSync(path.join(m.home, ".claude", "CLAUDE.md"), "\n## Later\n\nMine too.\n");
  m.setup({ choices: { "commit-approval": "maintainer" } });
  const second = guideBlock(fs.readFileSync(m.paths.guide, "utf8"));
  assert.notEqual(second, first, "the changed choice didn't change the guide");
  assert.match(second, /commits only after the maintainer says to/);
  assert.equal(m.read(".claude/CLAUDE.md"), `${MINE}\n\n${second}\n\n## Later\n\nMine too.\n`);
  assert.equal(m.read(".codex/AGENTS.md"), `Use tabs.\n\n${second}\n`);
  assert.equal(readMachineRecord(m.env).wired.instructions[0].sep, "\n\n", "the record forgot what the first write put before the block");
});

test("--verbose prints each skill's line, and a setup with --packs, --add or --drop hands the skills step that whole choice", (t) => {
  const m = machine(t);
  m.setup({ verbose: true, packs: ["security"], drop: ["retro"] });
  assert.match(m.text(), /grill-with-docs: unchanged at abc1234/);
  m.setup();
  assert.deepEqual(m.calls.map((c) => c.choice), [{ packs: ["security"], add: [], drop: ["retro"] }, undefined]);
});

test("a second setup with nothing new changes no file, and says so", (t) => {
  const m = machine(t);
  m.write(".claude/CLAUDE.md", MINE);
  m.write(".bash_profile", "export EDITOR=vi\n");
  m.setup();
  const before = snapshot(m.root, []);
  const stamps = Object.keys(before).filter((p) => before[p].startsWith("sha256:")).map((p) => [p, fs.statSync(p).mtimeMs]);
  m.lines.length = 0;
  const { changed } = m.setup();
  assert.deepEqual(changed, []);
  assert.deepEqual(snapshot(m.root, []), before);
  for (const [file, mtime] of stamps) assert.equal(fs.statSync(/** @type {string} */ (file)).mtimeMs, mtime, `${file} was written again`);
  assert.match(m.text(), /Nothing to change: this machine is already set up with Metastack/);
});

test("a machine-wide hooks folder that isn't Metastack's stops setup before anything changes, and --take-hooks-path replaces it and remembers it", (t) => {
  const m = machine(t, { gitconfig: "[core]\n\thooksPath = /opt/team-hooks\n" });
  const before = snapshot(m.root, []);
  assert.throws(() => m.setup(), (/** @type {any} */ e) => e.code === 1 && /\/opt\/team-hooks/.test(e.message) && /--take-hooks-path/.test(e.message) && /nothing was changed/.test(e.message));
  assert.deepEqual(snapshot(m.root, []), before);
  assert.deepEqual(m.calls, [], "the skills step ran before the stop");

  m.setup({ takeHooksPath: true });
  assert.equal(m.gitconfig(), m.paths.hooks);
  assert.equal(readMachineRecord(m.env).wired.git.replaced, "/opt/team-hooks");
  m.setup();
  assert.equal(readMachineRecord(m.env).wired.git.replaced, "/opt/team-hooks", "a later run forgot the replaced folder");
  m.remove();
  assert.equal(fs.readFileSync(/** @type {string} */ (m.env.GIT_CONFIG_GLOBAL), "utf8"), "[core]\n\thooksPath = /opt/team-hooks\n");
});

test("check passes after a setup and changes nothing", (t) => {
  const m = machine(t);
  m.setup();
  const before = snapshot(m.root, []);
  assert.equal(m.check(), 0, m.text());
  assert.deepEqual(snapshot(m.root, []), before);
  assert.ok(m.text().split("\n").every((l) => l.startsWith("ok     ")), m.text());
  for (const item of ["skills", "CLAUDE.md", ".codex/AGENTS.md", ".gemini/config/AGENTS.md", "hook folder", "core.hooksPath", ".zshenv", "metastack command"]) assert.ok(m.text().includes(item), `no line for ${item}`);
});

for (const [broken, breakIt, names] of /** @type {[string, (m: ReturnType<typeof machine>) => void, RegExp][]} */ ([
  ["a hook deleted", (m) => fs.rmSync(path.join(m.paths.hooks, "pre-commit")), /^wrong  the hook folder ~\/\.metastack\/hooks: pre-commit is missing or changed\. Fix: node .*machine\.mjs setup$/m],
  ["a hook no longer executable", (m) => fs.chmodSync(path.join(m.paths.hooks, "pre-push"), 0o644), /^wrong  the hook folder .*: pre-push is missing or changed/m],
  ["the guide edited in an instruction file", (m) => m.write(".claude/CLAUDE.md", m.read(".claude/CLAUDE.md").replace("## How work moves", "## How I work")), /^wrong  the workflow guide in ~\/\.claude\/CLAUDE\.md: it differs/m],
  ["the guide gone from an instruction file", (m) => m.write(".codex/AGENTS.md", "Use tabs.\n"), /^wrong  the workflow guide in ~\/\.codex\/AGENTS\.md: it isn't there/m],
  ["a coding agent installed since", (m) => fs.writeFileSync(path.join(m.home, ".gemini", "settings.json"), "{}\n"), /^wrong  the workflow guide in ~\/\.gemini\/GEMINI\.md: it isn't there/m],
  ["git's setting unset", (m) => spawnSync("git", ["config", "--global", "--unset", "core.hooksPath"], { env: m.env }), /^wrong  git's machine-wide core\.hooksPath: it isn't set\. Fix: .* setup$/m],
  ["git's setting pointed elsewhere", (m) => spawnSync("git", ["config", "--global", "core.hooksPath", "/opt/other"], { env: m.env }), /^wrong  git's machine-wide core\.hooksPath: it names \/opt\/other.* setup --take-hooks-path$/m],
  ["the shell lines deleted", (m) => m.write(".zshenv", "export EDITOR=vi\n"), /^wrong  Metastack's lines in ~\/\.zshenv: they aren't there/m],
  ["the command deleted", (m) => fs.rmSync(path.join(m.paths.bin, "metastack")), /^wrong  the metastack command in ~\/\.metastack\/bin\/metastack: it is missing/m],
  ["a skill link deleted", (m) => fs.rmSync(path.join(m.home, ".claude", "skills", "poteto-mode")), /^wrong  2 skills, linked for your coding agents: .*\.claude\/skills\/poteto-mode is no longer linked/m],
  ["a skill's files deleted", (m) => fs.rmSync(path.join(m.paths.storeSkills, "grill-with-docs"), { recursive: true }), /^wrong  2 skills.*: grill-with-docs is missing from/m],
  ["the rendered guide edited", (m) => fs.appendFileSync(m.paths.guide, "mine\n"), /^wrong  the workflow guide in ~\/\.metastack\/workflow\.md: the file was changed/m],
])) {
  test(`check fails and names it: ${broken}`, (t) => {
    const m = machine(t);
    m.setup();
    breakIt(m);
    assert.equal(m.check(), 1, m.text());
    assert.match(m.text(), names);
  });
}

test("check says when Metastack's own folder moved on since the setup, or is gone", (t) => {
  const pkg = path.join(sandboxRoot(t).root, "metastack");
  fs.cpSync(PACKAGE, pkg, { recursive: true });
  const m = machine(t, { pkg });
  m.setup();
  const changelog = fs.readFileSync(path.join(pkg, "CHANGELOG.md"), "utf8");
  fs.writeFileSync(path.join(pkg, "CHANGELOG.md"), changelog.replace(/^## /m, "## 9.9.9\n\n- Newer.\n\n## "));
  assert.equal(m.check(), 1);
  assert.match(m.text(), /^wrong  Metastack \S+ in .*: that folder now holds 9\.9\.9, and this machine was set up with /m);
  fs.rmSync(pkg, { recursive: true });
  assert.equal(m.check(), 1, m.text());
  assert.match(m.text(), /^wrong  Metastack .* is missing or incomplete.* Fix: npx skills add NathanAB\/metastack -g, then /m);
});

test("the check command exits 1 on a machine that was never set up, and the setup command stops on another hooks folder", (t) => {
  const m = machine(t, { gitconfig: "[core]\n\thooksPath = /opt/team-hooks\n" });
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [MACHINE, ...args], { env: m.env, encoding: "utf8" });
  const checked = run("check");
  assert.equal(checked.status, 1, checked.stderr);
  assert.match(checked.stdout, /^wrong  Metastack isn't set up on this machine\. Fix: node .*machine\.mjs setup$/m);
  const stopped = run("setup");
  assert.equal(stopped.status, 1);
  assert.match(stopped.stderr, /^metastack: git already runs the hooks in \/opt\/team-hooks/);
  for (const args of [[], ["install"], ["check", "--verbose"], ["setup", "--choice", "commit-approval"]]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /^metastack: usage: machine\.mjs setup/, args.join(" "));
  }
  assert.equal(fs.existsSync(m.paths.root), false, "a refused command wrote something");
});

test("a choice the guide doesn't offer is refused before anything is written", (t) => {
  const m = machine(t);
  const before = snapshot(m.root, []);
  assert.throws(() => m.setup({ choices: { "commit-approval": "nobody" } }), /has no value "nobody"; it offers agent, maintainer/);
  assert.throws(() => m.setup({ choices: { "visual-restraint": "on" } }), /there is no choice named "visual-restraint"/);
  assert.deepEqual(snapshot(m.root, []), before);
});

test("remove puts every file back as it was before the setup, and deletes the ones setup made", (t) => {
  const m = machine(t);
  m.write(".claude/CLAUDE.md", MINE);
  m.write(".gemini/config/AGENTS.md", "");
  m.write(".bashrc", "alias ll='ls -l'\n");
  const before = snapshot(m.root, []);
  m.setup();
  m.setup({ choices: { "merge-approval": "agent" } });
  assert.notDeepEqual(snapshot(m.root, []), before);
  m.remove();
  assert.deepEqual(snapshot(m.root, []), before);
  assert.match(m.text(), /^Removed:$/m);
  m.lines.length = 0;
  m.remove();
  assert.match(m.text(), /nothing to remove/);
});

test("a file where a coding agent's skill folder would be doesn't stop check or remove", (t) => {
  const m = machine(t);
  m.setup();
  fs.mkdirSync(path.join(m.home, ".cursor"));
  m.write(".cursor/skills", "not a folder\n");
  m.write(".gemini/config/skills", "not a folder\n");
  m.lines.length = 0;
  m.check();
  assert.match(m.text(), /^ok {5}the metastack command/m, "check runs to its last line");
  m.remove();
  assert.equal(fs.existsSync(path.join(m.home, ".metastack")), false, "remove finishes");
  assert.equal(fs.readFileSync(path.join(m.home, ".cursor", "skills"), "utf8"), "not a folder\n");
});

test("remove deletes a git config file setup made, and leaves alone a hooks setting changed since and a skill that is the maintainer's", (t) => {
  const made = machine(t, { gitconfig: null });
  made.setup();
  assert.equal(readMachineRecord(made.env).wired.git.createdFile, true);
  made.remove();
  assert.equal(fs.existsSync(/** @type {string} */ (made.env.GIT_CONFIG_GLOBAL)), false);

  const m = machine(t);
  fs.mkdirSync(path.join(m.home, ".claude", "skills", "my-own"));
  fs.symlinkSync(path.join(m.home, ".claude", "skills", "my-own"), path.join(m.home, ".claude", "skills", "my-link"));
  m.setup();
  spawnSync("git", ["config", "--global", "core.hooksPath", "/opt/other"], { env: m.env });
  m.remove();
  assert.equal(m.gitconfig(), "/opt/other");
  assert.match(m.text(), /core\.hooksPath now names \/opt\/other, which isn't Metastack's, so it was left alone/);
  assert.deepEqual(fs.readdirSync(path.join(m.home, ".claude", "skills")).sort(), ["my-link", "my-own"]);
});

test("a setup that fails partway records what it wired, so remove still takes it out", (t) => {
  const m = machine(t);
  const before = snapshot(m.root, []);
  // The command's folder can't be made where a file is in the way.
  fs.mkdirSync(m.paths.root);
  fs.writeFileSync(m.paths.bin, "");
  assert.throws(() => m.setup(), /EEXIST|ENOTDIR/);
  assert.equal(m.gitconfig(), m.paths.hooks);
  assert.equal(readMachineRecord(m.env).wired.git.value, m.paths.hooks);
  fs.rmSync(m.paths.bin);
  m.remove();
  assert.deepEqual(snapshot(m.root, []), before);
});

test("a file that links outside the home folder is left alone and named; one that links inside it is written through", (t) => {
  const m = machine(t);
  const outside = path.join(m.root, "shared-CLAUDE.md");
  fs.writeFileSync(outside, "Shared.\n");
  fs.symlinkSync(outside, path.join(m.home, ".claude", "CLAUDE.md"));
  fs.writeFileSync(path.join(m.root, "system-bashrc"), "umask 022\n");
  fs.symlinkSync(path.join(m.root, "system-bashrc"), path.join(m.home, ".bashrc"));
  fs.mkdirSync(path.join(m.home, "dotfiles"));
  m.write("dotfiles/AGENTS.md", "Dotfiles.\n");
  fs.symlinkSync(path.join(m.home, "dotfiles", "AGENTS.md"), path.join(m.home, ".codex", "AGENTS.md"));
  m.setup();
  assert.equal(fs.readFileSync(outside, "utf8"), "Shared.\n");
  assert.match(m.text(), /~\/\.claude\/CLAUDE\.md is a link to .*shared-CLAUDE\.md, outside your home folder, so it was left alone and Claude Code doesn't get the workflow guide/);
  assert.ok(fs.lstatSync(path.join(m.home, ".codex", "AGENTS.md")).isSymbolicLink(), "the link was replaced by a file");
  assert.ok(m.read("dotfiles/AGENTS.md").startsWith(`Dotfiles.\n\n${GUIDE_MARKS.start}\n`));
  assert.deepEqual(readMachineRecord(m.env).wired.instructions.map((/** @type {any} */ e) => e.harness), ["codex", "antigravity"]);
  assert.equal(fs.readFileSync(path.join(m.root, "system-bashrc"), "utf8"), "umask 022\n");
  assert.match(m.text(), /~\/\.bashrc is a link to .*system-bashrc, outside your home folder, so it was left alone/);
  assert.deepEqual(readMachineRecord(m.env).wired.shell.map((/** @type {any} */ e) => path.basename(e.file)), [".zshenv"]);
  assert.equal(m.check(), 1, m.text());
  assert.match(m.text(), /^wrong  the workflow guide in ~\/\.claude\/CLAUDE\.md: the file is a link to .* Fix: make it a file of its own or a link inside your home folder, then /m);
});

test("a start marker with no end marker stops setup and names the file, since the lines to replace can't be told from the maintainer's", (t) => {
  const m = machine(t);
  m.write(".zshenv", `export EDITOR=vi\n${SHELL_MARKS.start}\nexport MINE=1\n`);
  assert.throws(() => m.setup(), (/** @type {any} */ e) => e.code === 1 && /\.zshenv has the line "# >>> metastack >>>" with no "# <<< metastack <<<" line after it/.test(e.message));
  assert.equal(m.read(".zshenv"), `export EDITOR=vi\n${SHELL_MARKS.start}\nexport MINE=1\n`);
});

for (const sh of ["sh", "bash", "dash", "zsh"]) {
  test(`the shell lines, read twice by ${sh}, add the command's folder to PATH once and leave git's environment alone`, (t) => {
    if (spawnSync(sh, ["-c", "exit 0"]).status !== 0) return t.skip(`${sh} isn't installed`);
    const m = machine(t);
    m.setup();
    const out = shell(sh, '. "$HOME/.zshenv"; . "$HOME/.zshenv"; echo "$PATH"; env | grep -c "^GIT_CONFIG_\\(COUNT\\|KEY\\|VALUE\\|PARAMETERS\\)" || true; echo "${_metastack_bin-}"', m.env);
    const [pathLine, gitVars, leftovers] = out.split("\n");
    assert.equal(pathLine, `${m.env.PATH}:${m.paths.bin}`);
    // Git libraries in wide use refuse to run with core.hooksPath set through the environment: the skills CLI's does.
    assert.equal(gitVars, "0", "the lines set one of git's configuration environment variables");
    assert.equal(leftovers, "", "the lines left a variable of their own behind");
  });
}

test("zsh reads the lines on its own for a new shell, and a shell started inside it adds nothing more", (t) => {
  if (spawnSync("zsh", ["-c", "exit 0"]).status !== 0) return t.skip("zsh isn't installed");
  const m = machine(t);
  m.setup();
  const out = shell("zsh", `zsh -c 'echo "$PATH"'; command -v metastack`, m.env);
  assert.deepEqual(out.trimEnd().split("\n"), [`${m.env.PATH}:${m.paths.bin}`, path.join(m.paths.bin, "metastack")]);
});

test("the metastack command runs this copy of Metastack", (t) => {
  const m = machine(t);
  m.setup();
  const r = spawnSync(path.join(m.paths.bin, "metastack"), ["version"], { env: m.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Metastack ${revisionOf(PACKAGE)}, running from ${PACKAGE}\n`);
});

test("after a setup, a commit runs the hook folder's pre-commit, and a repository that names its own hooks folder keeps git on that one", (t) => {
  const sb = sandboxRoot(t);
  // A copy of Metastack whose hook script only notes that it ran, and for which hook.
  const pkg = path.join(sb.root, "metastack");
  fs.cpSync(PACKAGE, pkg, { recursive: true });
  const ran = path.join(sb.root, "ran");
  fs.writeFileSync(path.join(pkg, "scripts", "hook.mjs"), `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(ran)}, "metastack " + process.argv[2] + "\\n");\n`);
  const m = machine(t, { pkg });
  m.setup();

  const repo = path.join(m.root, "repo");
  fs.mkdirSync(path.join(repo, ".own-hooks"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".own-hooks", "pre-commit"), `#!/bin/sh\necho "own pre-commit" >> ${JSON.stringify(ran)}\n`, { mode: 0o755 });
  shell("sh", '. "$HOME/.zshenv" && git init -q -b main && git commit -q --allow-empty -m first', m.env, repo);
  assert.ok(fs.readFileSync(ran, "utf8").split("\n").includes("metastack pre-commit"));

  // Git's own rule: a repository's setting wins over the machine's. Setup and doctor deal with such a repository; the shell lines don't fight git.
  fs.rmSync(ran);
  shell("sh", '. "$HOME/.zshenv" && git config core.hooksPath .own-hooks && git commit -q --allow-empty -m second', m.env, repo);
  assert.equal(fs.readFileSync(ran, "utf8"), "own pre-commit\n");
});
