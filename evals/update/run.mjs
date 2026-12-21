#!/usr/bin/env node
// The Update release check. No agent: Metastack's own scripts do all the work,
// in a temp folder with a home folder, a Metastack folder and a git config of
// its own, so the maintainer's machine is never read or written. Needs the
// network for the skills CLI.
//
// What it does depends on the revision --from names:
//
//   - A revision that set repositories up one by one (0.1.0: no Machine Setup).
//     It bootstraps the Tested Environment fixture with that revision's own
//     scripts, plays a maintainer who edits a file Metastack wrote, a file of
//     their own, and adds a skill and a commit check of their own. Then it sets
//     a machine up with this revision, runs this revision's install script in
//     the repository, and runs every check in CHECKS.
//   - A revision with a Machine Setup. It sets a machine up with that revision,
//     plays a maintainer who writes lines of their own in an instruction file,
//     updates the machine to this revision, and runs every check in MACHINE_CHECKS.
//
//   node evals/update/run.mjs [--from <git ref>] [--to <skill dir>] [--keep]
//
// Exit codes: 0 every check passed, 1 a check or a step failed, 2 bad options.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { agentEnv, machineEnv, setUpMachine } from "../bootstrap/setup.mjs";
import { CHECKS, MACHINE_CHECKS, releaseLine } from "./checks.mjs";
import { skillContent } from "../skill-content.mjs";

/** @typedef {import("./checks.mjs").UpdateState} UpdateState */
/** @typedef {import("./checks.mjs").MachineState} MachineState */
/** @typedef {import("./checks.mjs").Ran} Ran */
/** @typedef {(cmd: string, args: string[], opts: { cwd: string, env: Record<string, string>, input?: string }) => Ran} Run */

const CHECKOUT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURE = path.join(CHECKOUT, "test", "fixtures", "tested-environment");
/** The last revision that set repositories up one by one: 0.1.0 as it shipped. */
const DEFAULT_FROM = "54f339a";
const MANIFEST = ".metastack/manifest.json";
const LOCK = "skills-lock.json";
const ROOT_MAP = "AGENTS.md";
const AGENT_FOLDERS = [".agents/skills", ".claude/skills"];
const OLD_HOOK = ".githooks/pre-commit";
const OLD_CHECKS = ".githooks/pre-commit.d";
const OWN_SKILL = "house-style";
/** The maintainer's own commit check. It sorts before Metastack's, so it is the first to run. */
const OWN_CHECK = { name: "00-no-key-files", says: "Keys stay out of git", file: "deploy.pem" };
/** The maintainer's own lines in Claude Code's instruction file, outside Metastack's markers. */
const OWN_LINES = "# Mine\n\nAlways answer in British English.\n";
const USAGE = "usage: node evals/update/run.mjs [--from <git ref>] [--to <skill dir>] [--keep]";

export class Failure extends Error {}

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { from: DEFAULT_FROM, to: path.join(CHECKOUT, "skills", "metastack"), keep: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === "--keep") opts.keep = true;
    else if ((flag === "--from" || flag === "--to") && value && !value.startsWith("--")) {
      opts[flag === "--from" ? "from" : "to"] = value;
      i++;
    } else return { error: `${USAGE}  (got ${JSON.stringify(flag)})` };
  }
  const sha = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${opts.from}^{commit}`], { cwd: CHECKOUT, encoding: "utf8" });
  if (sha.status !== 0) return { error: `--from ${opts.from} is not a commit in this checkout.` };
  const to = path.resolve(opts.to);
  for (const f of ["scripts/install.mjs", "scripts/machine.mjs", "scripts/update.mjs", "CHANGELOG.md", "catalog.json"]) {
    if (!fs.existsSync(path.join(to, f))) return { error: `--to ${opts.to} is not a Metastack skill folder: it has no ${f}.` };
  }
  return { opts: { ...opts, from: sha.stdout.trim(), to } };
}

const hash = (/** @type {Buffer | string} */ b) => "sha256:" + createHash("sha256").update(b).digest("hex");
const topRevision = (/** @type {string} */ pkg) => fs.readFileSync(path.join(pkg, "CHANGELOG.md"), "utf8").match(/^## (.+)$/m)?.[1].trim() ?? "";
/** @param {string} file */
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null);
/** @param {string} pkg @param {string} script */
const load = (pkg, script) => import(pathToFileURL(path.join(pkg, "scripts", script)).href);

/** @type {Run} */
const spawn = (cmd, args, { cwd, env, input }) => {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", input, maxBuffer: 64 << 20 });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error?.message ?? "") };
};

/**
 * Every file under `rel` of `dir` (the whole tree but .git when `rel` is ""), by fingerprint; a link by its target.
 * @param {string} dir @param {string} [rel] @returns {Record<string, string>}
 */
function filesOf(dir, rel = "") {
  /** @type {Record<string, string>} */
  const out = {};
  const walk = (/** @type {string} */ r) => {
    const abs = path.join(dir, r);
    if (!fs.lstatSync(abs, { throwIfNoEntry: false })) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const p = r ? `${r}/${e.name}` : e.name;
      if (p === ".git") continue;
      if (e.isSymbolicLink()) out[p] = "link:" + fs.readlinkSync(path.join(dir, p));
      else if (e.isDirectory()) walk(p);
      else out[p] = hash(fs.readFileSync(path.join(dir, p)));
    }
  };
  walk(rel);
  return out;
}

/**
 * What this revision's Catalog chooses for the machine, what the machine records, and its record of each skill's commit.
 * @param {string} pkg this revision's package @param {Record<string, string>} env the machine's
 */
async function machineSkills(pkg, env) {
  const { validateCatalog, recordedChoice, selectSkills, entryOf, readLock } = await load(pkg, "skills.mjs");
  const { machinePaths, readMachineRecord } = await load(pkg, "layout.mjs");
  const catalog = validateCatalog(readJson(path.join(pkg, "catalog.json")));
  const record = readMachineRecord(env);
  const chosen = selectSkills(catalog, recordedChoice(catalog, record?.skills?.choice).choice);
  return {
    record,
    paths: machinePaths(env),
    installed: /** @type {string[]} */ (record?.skills?.installed ?? []),
    expected: chosen.map((/** @type {string} */ name) => ({ name, source: entryOf(catalog, name).source, revision: entryOf(catalog, name).revision })),
    lock: /** @type {Record<string, import("./checks.mjs").LockEntry>} */ (readLock(machinePaths(env).store)),
  };
}

/**
 * A repository set up by 0.1.0, moved to this revision on a machine this revision set up.
 * @param {{ from: string, to: string, oldPkg: string, root: string, say: (msg: string) => void, run?: Run }} o
 * @returns {Promise<UpdateState>}
 */
async function moveRepository({ from, to, oldPkg, root, say, run = spawn }) {
  for (const d of ["home", "tmp", "npm-cache", OWN_SKILL]) fs.mkdirSync(path.join(root, d));
  const repo = path.join(root, "repo");
  const base = {
    PATH: process.env.PATH ?? "",
    TMPDIR: path.join(root, "tmp"),
    npm_config_cache: path.join(root, "npm-cache"),
    CI: "1",
    DO_NOT_TRACK: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Maintainer",
    GIT_AUTHOR_EMAIL: "maintainer@example.com",
    GIT_COMMITTER_NAME: "Maintainer",
    GIT_COMMITTER_EMAIL: "maintainer@example.com",
    ...(process.env.GITHUB_TOKEN ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN } : {}),
  };
  // The machine as 0.1.0 knew it: a home folder with nothing of Metastack's, and no machine-wide git config.
  const oldEnv = { ...base, HOME: path.join(root, "home"), GIT_CONFIG_GLOBAL: "/dev/null" };
  /** The environment a command runs in; the old machine's until this revision's is set up. */
  let env = oldEnv;

  /** @param {string} cmd @param {string[]} args @param {{ input?: string, cwd?: string }} [o] */
  const exec = (cmd, args, o = {}) => run(cmd, args, { cwd: o.cwd ?? repo, env, input: o.input });
  /** Runs a step that must exit 0. @param {string} label @param {string} cmd @param {string[]} args @param {{ input?: string, cwd?: string }} [o] */
  const step = (label, cmd, args, o = {}) => {
    const r = exec(cmd, args, o);
    if (r.status !== 0) throw new Failure(`${label} exited ${r.status}, not 0:\n${r.output.trim()}`);
    say(label);
    return r;
  };
  const git = (/** @type {string[]} */ ...args) => step(`git ${args[0]}`, "git", args).output;
  const quietGit = (/** @type {string[]} */ ...args) => exec("git", args).output;
  const abs = (/** @type {string} */ rel) => path.join(repo, rel);
  const read = (/** @type {string} */ rel) => (fs.existsSync(abs(rel)) ? fs.readFileSync(abs(rel)) : null);
  const fp = (/** @type {string} */ rel) => ((b) => (b === null ? null : hash(b)))(read(rel));
  const write = (/** @type {string} */ rel, /** @type {string | Buffer} */ text, mode = 0o644) => {
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true });
    fs.writeFileSync(abs(rel), text, { mode });
  };
  const exists = (/** @type {string} */ rel) => fs.lstatSync(abs(rel), { throwIfNoEntry: false }) !== undefined;
  const ownSkillFiles = () => Object.assign({}, ...AGENT_FOLDERS.map((f) => (exists(`${f}/${OWN_SKILL}`) && fs.lstatSync(abs(`${f}/${OWN_SKILL}`)).isSymbolicLink() ? { [`${f}/${OWN_SKILL}`]: "link:" + fs.readlinkSync(abs(`${f}/${OWN_SKILL}`)), ...filesOf(repo, `${f}/${OWN_SKILL}`) } : filesOf(repo, `${f}/${OWN_SKILL}`))));
  const lock = () => readJson(abs(LOCK))?.skills ?? {};
  const cli = readJson(path.join(to, "catalog.json")).cli;
  const skillsAdd = (/** @type {string} */ label, /** @type {string} */ source) => step(label, "npx", ["-y", cli, "add", source, "-y", "--copy", "-a", "universal", "claude-code"]);
  /** Tries to commit one new file, and takes it back out. @param {string} file @returns {Ran & { committed: boolean }} */
  const tryCommit = (file) => {
    const head = quietGit("rev-parse", "HEAD").trim();
    write(file, "x\n");
    exec("git", ["add", "--", file]);
    const r = exec("git", ["commit", "-q", "-m", `add ${file}`, "--", file]);
    const committed = quietGit("rev-parse", "HEAD").trim() !== head;
    if (!committed) {
      exec("git", ["reset", "-q", "--", file]);
      fs.rmSync(abs(file), { force: true });
    }
    return { ...r, committed };
  };

  // 1. The repository as 0.1.0 set it up: the fixture, then Metastack as `npx skills add` left it in a repository.
  const oldRevision = topRevision(oldPkg);
  const gate = path.join(oldPkg, "modules", "commit-gate");
  if (!fs.existsSync(path.join(gate, "files", OLD_HOOK))) throw new Failure(`--from ${from.slice(0, 7)} (${oldRevision}) has no commit gate that writes ${OLD_HOOK}, so there is no commit check to carry over.`);
  fs.cpSync(FIXTURE, repo, { recursive: true });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "initial");
  // The names the earlier revision gives its two docs: revisions before the rename wrote them in capitals.
  const named = (/** @type {string} */ kind, /** @type {RegExp} */ like) => {
    const dir = path.join(oldPkg, "modules", "core", kind, "docs", "agents");
    const name = fs.readdirSync(dir).find((n) => like.test(n));
    if (!name) throw new Failure(`the earlier revision has no ${like} file in ${dir}`);
    return `docs/agents/${name}`;
  };
  const WORKFLOW = named("files", /^workflow\.md$/i);
  const STANDARDS = named("repo-owned", /^coding-standards\.md$/i);
  skillsAdd(`npx skills add Metastack at ${from.slice(0, 7)} (${oldRevision})`, oldPkg);

  // 2. The bootstrap 0.1.0's skill made: its Installer with answers, the starters it copies in as they are for
  //    the Tested Environment (the commit gate's check and config, and its package.json lines), and its skills step.
  const gateStarters = Object.keys(filesOf(path.join(gate, "repo-owned"))).filter((f) => f !== "setup.sh"); // setup.sh is for a repository with no install step
  const answers = {
    modules: ["core", "worktree", "commit-gate"],
    traits: {
      repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, defaultBranch: "main", installCommand: "bun install" },
      packages: { ".": { language: "typescript", runtime: "bun", packageManager: "bun", ui: { framework: "react", bundler: "vite", components: "shadcn" }, database: null } },
    },
    choices: { "commit-approval": "maintainer", "merge-approval": "maintainer" },
    repoOwned: [ROOT_MAP, STANDARDS, ...gateStarters],
  };
  write(".metastack/answers.json", JSON.stringify(answers));
  step("earlier Installer bootstraps", process.execPath, [".agents/skills/metastack/scripts/install.mjs", "--answers", ".metastack/answers.json"]);
  for (const rel of [ROOT_MAP, STANDARDS]) {
    const template = path.join(oldPkg, "modules", "core", "repo-owned", rel);
    write(rel, fs.existsSync(template) ? fs.readFileSync(template, "utf8") : `# ${rel}\n`);
  }
  for (const rel of gateStarters) write(rel, fs.readFileSync(path.join(gate, "repo-owned", rel)), rel.startsWith(`${OLD_CHECKS}/`) ? 0o755 : 0o644);
  const fragment = readJson(path.join(gate, "package-fragment.json")) ?? {};
  const pkgJson = readJson(abs("package.json"));
  for (const key of ["scripts", "devDependencies"]) pkgJson[key] = { ...pkgJson[key], ...fragment[key] };
  write("package.json", JSON.stringify(pkgJson, null, 2) + "\n");
  step("earlier skills.mjs installs the Catalog's skills", process.execPath, [".agents/skills/metastack/scripts/skills.mjs", "apply", "--answers", "-"], {
    input: JSON.stringify({ ...answers, skills: {}, skillFolders: "committed" }),
  });
  git("add", "-A");
  git("commit", "-q", "-m", `chore: apply Metastack ${oldRevision}`);

  // 3. The maintainer's own changes since: an edit to a file Metastack wrote, notes in their own file, a skill
  //    of their own and a commit check of their own, beside Metastack's in the folder 0.1.0's hook runs.
  fs.appendFileSync(abs(WORKFLOW), "\nOur team also pairs on every release.\n");
  fs.appendFileSync(abs(ROOT_MAP), "\n## Team notes\n\nAsk in #shop before changing the checkout flow.\n");
  fs.writeFileSync(
    path.join(root, OWN_SKILL, "SKILL.md"),
    `---\nname: ${OWN_SKILL}\ndescription: Our house style for UI copy. Use when writing button labels or error messages.\n---\n\n# House style\n\nWrite labels as verbs.\n`,
  );
  skillsAdd("the maintainer installs a skill of their own", path.join(root, OWN_SKILL));
  write(
    `${OLD_CHECKS}/${OWN_CHECK.name}`,
    `#!/bin/sh\n# Ours: no key file is ever committed.\nif git diff --cached --name-only --diff-filter=A | grep -q '\\.pem$'; then\n  echo "A .pem file is staged. ${OWN_CHECK.says}: unstage it." >&2\n  exit 1\nfi\n`,
    0o755,
  );
  git("add", "-A");
  git("commit", "-q", "-m", "docs: team notes, house style and a check of our own");
  // What `bun install` runs in each clone of a repository 0.1.0 set up: the `prepare` script points git at .githooks.
  if (typeof fragment.scripts?.prepare === "string") step(`the prepare script of ${oldRevision}: ${fragment.scripts.prepare}`, "sh", ["-c", fragment.scripts.prepare]);
  const before = tryCommit(OWN_CHECK.file);
  if (before.committed) throw new Failure(`under ${oldRevision} the ${OWN_CHECK.name} check let ${OWN_CHECK.file} be committed:\n${before.output.trim()}`);
  say(`under ${oldRevision}, a commit of ${OWN_CHECK.file} exited ${before.status}`);

  // 4. What is there before the move.
  const old = readJson(abs(MANIFEST));
  const managed = Object.keys(old.files).filter((p) => old.files[p].kind === "managed");
  const unedited = managed.filter((p) => fp(p) === old.files[p].fingerprint);
  const metastackSkills = [...new Set([...(old.skills?.installed ?? []), "metastack"])];
  const skillPaths = metastackSkills.flatMap((n) => AGENT_FOLDERS.map((f) => `${f}/${n}`)).filter(exists);
  const metastacks = (/** @type {string} */ p) => p === MANIFEST || p === LOCK || managed.includes(p) || skillPaths.some((s) => p === s || p.startsWith(`${s}/`));
  const scripts = fs.readdirSync(abs(OLD_CHECKS)).sort().filter((n) => (fs.statSync(abs(`${OLD_CHECKS}/${n}`)).mode & 0o111) !== 0);
  const ownBefore = Object.fromEntries(Object.entries(filesOf(repo)).filter(([p]) => !metastacks(p)));
  const edited = fp(WORKFLOW) ?? "";
  const maintainerSkill = { name: OWN_SKILL, lockBefore: lock()[OWN_SKILL], folderBefore: ownSkillFiles() };
  const headBefore = quietGit("rev-parse", "HEAD").trim();

  // 5. This revision: a machine set up with it, then its install script in the repository, as `metastack repo`.
  say("setting a machine up with this revision, which installs its skills");
  const machine = setUpMachine({ skillDir: to, tmp: root, run: (cmd, args, o) => run(cmd, args, o) });
  env = { ...base, ...agentEnv({ home: machine.home, tmp: base.TMPDIR, machine, parent: { PATH: base.PATH } }), npm_config_cache: base.npm_config_cache };
  const moved = step("this revision's install script moves the repository", "metastack", ["repo"]);

  // 6. Record what the move left, before anything else touches the repository.
  const after = readJson(abs(MANIFEST));
  const all = filesOf(repo);
  const skills = await machineSkills(to, env);
  /** @type {UpdateState["git"]} */
  const gitState = {
    headBefore,
    headAfter: quietGit("rev-parse", "HEAD").trim(),
    staged: quietGit("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean),
    changed: quietGit("status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0").filter(Boolean).map((e) => e.slice(3)),
    owned: [MANIFEST, LOCK, ...managed, ...skillPaths.flatMap((s) => [s, `${s}/`])],
  };

  // 7. The one thing the install script leaves to whoever runs it in this clone: this clone's own git setting,
  //    which it names with the command. Then the commits, in a shell as it is after the machine's setup.
  if (/metastack doctor --fix/.test(moved.output)) {
    const fixed = exec("metastack", ["doctor", "--fix"]);
    if (!/^\s*note\s+fixed: /m.test(fixed.output)) throw new Failure(`metastack doctor --fix, which the install script said to run, fixed nothing:\n${fixed.output.trim()}`);
    say("metastack doctor --fix, as the install script says");
  }
  // The move leaves one file where 0.1.0's hook was, for a clone whose git settings still point at that folder.
  const { HAND_OVER } = await import(pathToFileURL(path.join(to, "scripts", "layout.mjs")).href);
  const handsOver = read(OLD_HOOK)?.toString() === HAND_OVER;
  const violating = tryCommit(OWN_CHECK.file);
  const control = tryCommit("NOTES.md");
  say(`after the move, a commit of ${OWN_CHECK.file} exited ${violating.status}, and one of NOTES.md exited ${control.status}`);

  return {
    from: { sha: from, revision: oldRevision },
    to: { revision: topRevision(to) },
    own: { before: ownBefore, after: Object.fromEntries(Object.keys(ownBefore).map((p) => [p, all[p] ?? null])), named: Object.keys(old.files).filter((p) => old.files[p].kind === "repo-owned") },
    managedEdit: { path: WORKFLOW, edited, after: fp(WORKFLOW), output: moved.output },
    maintainerSkill: { ...maintainerSkill, lockAfter: lock()[OWN_SKILL], folderAfter: ownSkillFiles() },
    gone: { files: unedited, skills: skillPaths, left: [...unedited, ...skillPaths].filter((p) => exists(p) && !(p === OLD_HOOK && handsOver)), locked: metastackSkills.filter((n) => n in lock()) },
    manifest: {
      schemaBefore: old.schema,
      schemaAfter: after?.schema,
      recordsSkills: after !== null && "skills" in after,
      scripts: scripts.map((name) => ({ name, path: `${OLD_CHECKS}/${name}`, runnable: exists(`${OLD_CHECKS}/${name}`) && (fs.statSync(abs(`${OLD_CHECKS}/${name}`)).mode & 0o111) !== 0 })),
      checks: after?.checks,
    },
    proof: {
      check: OWN_CHECK.name,
      says: OWN_CHECK.says,
      before,
      violating,
      control,
      hooksPath: quietGit("config", "--get", "core.hooksPath").trim(),
      machineHooks: skills.paths.hooks,
      ownHooksPath: quietGit("config", "--local", "--default", "", "--get", "core.hooksPath").trim(),
      oldHook: exists(OLD_HOOK) && !handsOver,
    },
    applied: { revision: after?.revision, where: "the Manifest", installed: skills.installed, expected: skills.expected, lock: skills.lock },
    git: gitState,
  };
}

/**
 * A machine an earlier revision set up, updated to this revision. Every command goes through `run`.
 * @param {{ from: string, to: string, oldPkg: string, root: string, say: (msg: string) => void, run?: Run }} o
 * @returns {Promise<MachineState>}
 */
export async function updateMachine({ from, to, oldPkg, root, say, run = spawn }) {
  const oldRevision = topRevision(oldPkg);
  // 1. The machine as the earlier revision set it up, from its own copy and by its own setup command.
  say(`setting a machine up with ${from.slice(0, 7)} (${oldRevision}), which installs its skills`);
  const machine = setUpMachine({ skillDir: oldPkg, tmp: root, run });
  const tmp = path.join(root, "tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const env = { PATH: process.env.PATH ?? "", ...machineEnv(machine), TMPDIR: tmp, npm_config_cache: path.join(root, "npm-cache"), CI: "1", DO_NOT_TRACK: "1" };
  const old = await machineSkills(oldPkg, env);
  if (!old.record?.wired) throw new Failure(`${from.slice(0, 7)} (${oldRevision}) left no record of a machine setup.`);

  // 2. The maintainer's own lines, in an instruction file Metastack shares with them.
  const instructions = /** @type {{ file: string }[]} */ (old.record.wired.instructions ?? []).map((e) => e.file);
  if (instructions.length === 0) throw new Failure(`${from.slice(0, 7)} (${oldRevision}) wrote the guide into no instruction file.`);
  fs.appendFileSync(instructions[0], `\n${OWN_LINES}`);
  const ownBefore = fs.readFileSync(instructions[0], "utf8");

  // 3. The update: this revision's copy where the skills CLI's update puts it, then its update command.
  fs.rmSync(machine.pkg, { recursive: true, force: true });
  fs.cpSync(to, machine.pkg, { recursive: true });
  const updated = run(process.execPath, [path.join(machine.pkg, "scripts", "update.mjs"), "--local"], { cwd: machine.home, env });
  if (updated.status !== 0) throw new Failure(`this revision's update exited ${updated.status}, not 0:\n${updated.output.trim()}`);
  say(`this revision's update moved the machine from ${oldRevision}`);

  // 4. Record what the update left, against what this revision writes.
  const now = await machineSkills(machine.pkg, env);
  const { machineGuide } = await load(machine.pkg, "guide.mjs");
  const { guideBlock, GUIDE_MARKS } = await load(machine.pkg, "machine.mjs");
  const { HOOKS, hookShim } = await load(machine.pkg, "layout.mjs");
  const want = machineGuide({ pkg: machine.pkg, env, choices: now.record?.choices ?? {} });
  const between = (/** @type {string} */ file) => {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const [start, end] = [text.indexOf(GUIDE_MARKS.start), text.indexOf(GUIDE_MARKS.end)];
    return start === -1 || end === -1 ? null : text.slice(start, end + GUIDE_MARKS.end.length);
  };
  const wired = now.record?.wired ?? {};
  const stale = /** @type {string[]} */ (HOOKS).filter((name) => {
    const file = path.join(now.paths.hooks, name);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return !stat || (stat.mode & 0o111) === 0 || fs.readFileSync(file, "utf8") !== hookShim(name, { node: wired.node, pkg: now.record.pkg });
  });
  return {
    from: { sha: from, revision: oldRevision },
    to: { revision: topRevision(to) },
    applied: {
      revision: now.record?.revision,
      where: "the machine's record",
      installed: now.installed,
      expected: now.expected,
      lock: now.lock,
      moved: now.expected.filter((/** @type {{ name: string, revision: string }} */ e) => (old.lock[e.name]?.commit ?? old.lock[e.name]?.ref) !== e.revision).length,
    },
    guide: {
      want,
      file: fs.existsSync(now.paths.guide) ? fs.readFileSync(now.paths.guide, "utf8") : null,
      wantBlock: guideBlock(want),
      blocks: [...new Set([...instructions, ...(wired.instructions ?? []).map((/** @type {{ file: string }} */ e) => e.file)])].map((file) => ({ file, text: between(file) })),
    },
    hooks: { folder: now.paths.hooks, names: HOOKS, stale, hooksPath: run("git", ["config", "--global", "--get", "core.hooksPath"], { cwd: machine.home, env }).output.trim() },
    ownLines: { file: instructions[0], lines: OWN_LINES, before: ownBefore, after: fs.existsSync(instructions[0]) ? fs.readFileSync(instructions[0], "utf8") : null },
  };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.opts) {
    console.error(parsed.error);
    return 2;
  }
  const { from, to, keep } = parsed.opts;
  const content = skillContent(to);
  const started = Date.now();
  const say = (/** @type {string} */ msg) => console.log(`[${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s] ${msg}`);

  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-update-")));
  say(`sandbox ${root}`);
  try {
    // The earlier revision's package, as its commit holds it.
    fs.mkdirSync(path.join(root, "old"));
    const tarball = path.join(root, "old", "metastack.tar");
    for (const [label, cmd, args, cwd] of /** @type {[string, string, string[], string][]} */ ([
      [`git archive ${from.slice(0, 7)} skills/metastack`, "git", ["archive", "--format=tar", "-o", tarball, from, "skills/metastack"], CHECKOUT],
      ["extract the earlier package", "tar", ["-xf", tarball, "-C", path.join(root, "old")], root],
    ])) {
      const r = spawn(cmd, args, { cwd, env: { PATH: process.env.PATH ?? "" } });
      if (r.status !== 0) throw new Failure(`${label} exited ${r.status}:\n${r.output.trim()}`);
      say(label);
    }
    const oldPkg = path.join(root, "old", "skills", "metastack");

    // A revision with a Machine Setup has a machine to update; one without set each repository up on its own.
    const hasMachine = fs.existsSync(path.join(oldPkg, "scripts", "machine.mjs"));
    say(hasMachine ? "the earlier revision set the machine up: updating a machine" : "the earlier revision set repositories up one by one: moving a repository");
    /** @type {{ id: string, run: (state: any) => import("./checks.mjs").CheckResult }[]} */
    const checks = hasMachine ? MACHINE_CHECKS : CHECKS;
    const state = hasMachine ? await updateMachine({ from, to, oldPkg, root, say }) : await moveRepository({ from, to, oldPkg, root, say });

    let failed = 0;
    for (const c of checks) {
      const r = c.run(state);
      if (!r.pass) failed++;
      console.log(`${r.pass ? "PASS" : "FAIL"} ${c.id}: ${r.detail}`);
    }
    say(`done; sandbox ${keep ? `kept at ${root}` : "removed"}`);
    if (failed > 0) {
      console.log(`${failed} of ${checks.length} checks failed.`);
      return 1;
    }
    console.log(releaseLine(state.from, checks.map((c) => c.id), content));
    return 0;
  } catch (e) {
    if (!(e instanceof Failure)) throw e;
    console.error(`update check: ${e.message}`);
    say(`stopped; sandbox ${keep ? `kept at ${root}` : "removed"}`);
    return 1;
  } finally {
    if (!keep) fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
