#!/usr/bin/env node
// The Update release check: bootstraps the Tested Environment fixture with an
// earlier Metastack revision, plays a maintainer who edits a Managed File, a
// Repo-owned File and installs a skill of their own, then Updates to this
// revision and runs every check in checks.mjs. No agent: the Installer and
// skills.mjs do all the file work. Needs the network for the skills CLI.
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
import { CHECKS, releaseLine } from "./checks.mjs";
import { skillContent } from "../skill-content.mjs";

/** @typedef {import("./checks.mjs").UpdateState} UpdateState */

const CHECKOUT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURE = path.join(CHECKOUT, "test", "fixtures", "tested-environment");
/** The earliest revision on spec/metastack-v1 whose package has both the answers file and skills.mjs with the Catalog. */
const DEFAULT_FROM = "181077059c609575be0142ce52a9d8d8ef565e25";
const MANIFEST = ".metastack/manifest.json";
const LOCK = "skills-lock.json";
const ROOT_MAP = "AGENTS.md";
const AGENT_FOLDERS = [".agents/skills", ".claude/skills"];
const OWN_SKILL = "house-style";
const USAGE = "usage: node evals/update/run.mjs [--from <git ref>] [--to <skill dir>] [--keep]";

class Failure extends Error {}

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
  for (const f of ["scripts/install.mjs", "scripts/skills.mjs", "CHANGELOG.md", "catalog.json"]) {
    if (!fs.existsSync(path.join(to, f))) return { error: `--to ${opts.to} is not a Metastack skill folder: it has no ${f}.` };
  }
  return { opts: { ...opts, from: sha.stdout.trim(), to } };
}

const hash = (/** @type {Buffer} */ b) => "sha256:" + createHash("sha256").update(b).digest("hex");
const topRevision = (/** @type {string} */ pkg) => fs.readFileSync(path.join(pkg, "CHANGELOG.md"), "utf8").match(/^## (.+)$/m)?.[1].trim() ?? "";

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
  for (const d of ["home", "tmp", "npm-cache", "old", "new", OWN_SKILL]) fs.mkdirSync(path.join(root, d));
  const repo = path.join(root, "repo");
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: path.join(root, "home"),
    TMPDIR: path.join(root, "tmp"),
    npm_config_cache: path.join(root, "npm-cache"),
    CI: "1",
    DO_NOT_TRACK: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Maintainer",
    GIT_AUTHOR_EMAIL: "maintainer@example.com",
    GIT_COMMITTER_NAME: "Maintainer",
    GIT_COMMITTER_EMAIL: "maintainer@example.com",
    ...(process.env.GITHUB_TOKEN ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN } : {}),
  };
  say(`sandbox ${root}`);

  /** @param {string} cmd @param {string[]} args @param {{ input?: string, cwd?: string }} [o] */
  const exec = (cmd, args, o = {}) => {
    const r = spawnSync(cmd, args, { cwd: o.cwd ?? repo, env, encoding: "utf8", input: o.input, maxBuffer: 64 << 20 });
    return { status: r.status, stdout: r.stdout ?? "", output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error?.message ?? "") };
  };
  /** Runs a step that must exit `want`. @param {string} label @param {string} cmd @param {string[]} args @param {{ input?: string, cwd?: string, want?: number }} [o] */
  const step = (label, cmd, args, o = {}) => {
    const r = exec(cmd, args, o);
    if (r.status !== (o.want ?? 0)) throw new Failure(`${label} exited ${r.status}, not ${o.want ?? 0}:\n${r.output.trim()}`);
    say(label);
    return r;
  };
  const git = (/** @type {string[]} */ ...args) => step(`git ${args[0]}`, "git", args).stdout;
  const quietGit = (/** @type {string[]} */ ...args) => exec("git", args).stdout;
  const read = (/** @type {string} */ rel) => (fs.existsSync(path.join(repo, rel)) ? fs.readFileSync(path.join(repo, rel)) : null);
  const fp = (/** @type {string} */ rel) => ((b) => (b === null ? null : hash(b)))(read(rel));
  const json = (/** @type {string} */ rel) => JSON.parse(read(rel)?.toString() ?? "null");
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  /** Every file under `rel` (or the whole tree but .git), by fingerprint. @param {string} [rel] */
  const files = (rel = "") => {
    /** @type {Record<string, string>} */
    const out = {};
    const walk = (/** @type {string} */ r) => {
      const abs = path.join(repo, r);
      if (!fs.existsSync(abs)) return;
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        const p = r ? `${r}/${e.name}` : e.name;
        if (p === ".git") continue;
        if (e.isSymbolicLink()) out[p] = "link:" + fs.readlinkSync(path.join(repo, p));
        else if (e.isDirectory()) walk(p);
        else out[p] = hash(fs.readFileSync(path.join(repo, p)));
      }
    };
    walk(rel);
    return out;
  };
  const ownSkillFiles = () => Object.assign({}, ...AGENT_FOLDERS.map((f) => files(`${f}/${OWN_SKILL}`)));
  const lock = () => json(LOCK)?.skills ?? {};
  const cli = JSON.parse(fs.readFileSync(path.join(to, "catalog.json"), "utf8")).cli;
  const skillsAdd = (/** @type {string} */ label, /** @type {string} */ source) =>
    step(label, "npx", ["-y", cli, "add", source, "-y", "--copy", "-a", "universal", "claude-code"]);

  try {
    // 1. The repository on the earlier revision: the fixture, then Metastack as `npx skills add` leaves it.
    fs.cpSync(FIXTURE, repo, { recursive: true });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "initial");
    const oldPkg = path.join(root, "old", "metastack");
    const tarball = path.join(root, "old", "metastack.tar");
    step(`git archive ${from.slice(0, 7)} skills/metastack`, "git", ["archive", "--format=tar", "-o", tarball, from, "skills/metastack"], { cwd: CHECKOUT });
    step("extract the earlier package", "tar", ["-xf", tarball, "-C", path.join(root, "old")]);
    fs.renameSync(path.join(root, "old", "skills", "metastack"), oldPkg);
    const oldRevision = topRevision(oldPkg);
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

    // 2. The bootstrap the skill would make: the Installer with answers, the Repo-owned Files, the Upstream Skills.
    const answers = {
      modules: ["core", "worktree"],
      traits: {
        repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, defaultBranch: "main", installCommand: "bun install" },
        packages: {
          ".": {
            language: "typescript",
            runtime: "bun",
            packageManager: "bun",
            ui: { framework: "react", bundler: "vite", components: "shadcn" },
            database: null,
          },
        },
      },
      choices: { "commit-approval": "maintainer", "merge-approval": "maintainer" },
      repoOwned: [ROOT_MAP, STANDARDS],
    };
    write(".metastack/answers.json", JSON.stringify(answers));
    step("earlier Installer bootstraps", process.execPath, [".agents/skills/metastack/scripts/install.mjs", "--answers", ".metastack/answers.json"]);
    for (const rel of [ROOT_MAP, STANDARDS]) {
      const template = path.join(oldPkg, "modules", "core", "repo-owned", rel);
      write(rel, fs.existsSync(template) ? fs.readFileSync(template, "utf8") : `# ${rel}\n`);
    }
    step("earlier skills.mjs installs the Catalog's skills", process.execPath, [".agents/skills/metastack/scripts/skills.mjs", "apply", "--answers", "-"], {
      input: JSON.stringify({ ...answers, skills: {}, skillFolders: "committed" }),
    });
    git("add", "-A");
    git("commit", "-q", "-m", `chore: apply Metastack ${oldRevision}`);

    // 3. The maintainer's own changes since.
    fs.appendFileSync(path.join(repo, WORKFLOW), "\nOur team also pairs on every release.\n");
    fs.appendFileSync(path.join(repo, ROOT_MAP), "\n## Team notes\n\nAsk in #shop before changing the checkout flow.\n");
    fs.writeFileSync(
      path.join(root, OWN_SKILL, "SKILL.md"),
      `---\nname: ${OWN_SKILL}\ndescription: Our house style for UI copy. Use when writing button labels or error messages.\n---\n\n# House style\n\nWrite labels as verbs.\n`,
    );
    skillsAdd("the maintainer installs a skill of their own", path.join(root, OWN_SKILL));
    git("add", "-A");
    git("commit", "-q", "-m", "docs: team notes and house style");

    const before = json(MANIFEST);
    const repoOwnedPaths = Object.keys(before.files).filter((p) => before.files[p].kind === "repo-owned");
    const state = /** @type {UpdateState} */ ({
      from: { sha: from, revision: oldRevision },
      to: { revision: topRevision(to) },
      repoOwned: { before: Object.fromEntries(repoOwnedPaths.map((p) => [p, fp(p)])), after: {} },
      maintainerSkill: { name: OWN_SKILL, lockBefore: lock()[OWN_SKILL], folderBefore: ownSkillFiles() },
      git: { headBefore: quietGit("rev-parse", "HEAD").trim() },
    });

    // 4. The Update: the new package, then the Installer with no answers, then skills.mjs.
    skillsAdd("npx skills add Metastack at this revision", to);
    const beforeStop = files();
    const edited = fp(WORKFLOW);
    const stop = exec(process.execPath, [".agents/skills/metastack/scripts/install.mjs"]);
    say(`Installer with no choice exited ${stop.status}`);
    const afterStop = files();
    const changedByStop = [...new Set([...Object.keys(beforeStop), ...Object.keys(afterStop)])].filter((p) => beforeStop[p] !== afterStop[p]).sort();
    if (stop.status === 3) step(`Installer --keep ${WORKFLOW}`, process.execPath, [".agents/skills/metastack/scripts/install.mjs", "--keep", WORKFLOW]);
    else if (stop.status !== 0) throw new Failure(`the Installer exited ${stop.status}:\n${stop.output.trim()}`);
    step("skills.mjs applies this revision's Catalog", process.execPath, [".agents/skills/metastack/scripts/skills.mjs", "apply"]);

    // 5. Record what the Update left.
    const after = json(MANIFEST);
    const { validateCatalog, recordedChoice, selectSkills, entryOf } = await import(pathToFileURL(path.join(to, "scripts", "skills.mjs")).href);
    const catalog = validateCatalog(JSON.parse(fs.readFileSync(path.join(to, "catalog.json"), "utf8")));
    const selection = selectSkills(catalog, after.traits, recordedChoice(catalog, after.skills?.choice).choice);
    const installed = [...new Set([...(before.skills?.installed ?? []), ...(after.skills?.installed ?? []), "metastack"])];
    state.repoOwned.after = Object.fromEntries(repoOwnedPaths.map((p) => [p, fp(p)]));
    state.managedEdit = { path: WORKFLOW, edited: edited ?? "", after: fp(WORKFLOW), stop: { status: stop.status, output: stop.output }, changedByStop, entryAfter: after.files[WORKFLOW] };
    Object.assign(state.maintainerSkill, { lockAfter: lock()[OWN_SKILL], folderAfter: ownSkillFiles() });
    state.applied = {
      manifestRevision: after.revision,
      installed: after.skills?.installed ?? [],
      expected: selection.map((/** @type {string} */ name) => ({ name, source: entryOf(catalog, name).source, revision: entryOf(catalog, name).revision })),
      lock: lock(),
    };
    Object.assign(state.git, {
      headAfter: quietGit("rev-parse", "HEAD").trim(),
      staged: quietGit("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean),
      changed: quietGit("status", "--porcelain=v1", "-z", "--untracked-files=all").split("\0").filter(Boolean).map((e) => e.slice(3)),
      owned: [
        MANIFEST,
        LOCK,
        ...Object.keys(after.files).filter((p) => after.files[p].kind === "managed"),
        ...Object.keys(before.files).filter((p) => before.files[p].kind === "managed"),
        ...installed.flatMap((n) => AGENT_FOLDERS.map((f) => `${f}/${n}/`)),
      ],
    });

    // 6. Judge.
    let failed = 0;
    for (const c of CHECKS) {
      const r = c.run(state);
      if (!r.pass) failed++;
      console.log(`${r.pass ? "PASS" : "FAIL"} ${c.id}: ${r.detail}`);
    }
    say(`done; sandbox ${keep ? `kept at ${root}` : "removed"}`);
    if (failed > 0) {
      console.log(`${failed} of ${CHECKS.length} checks failed.`);
      return 1;
    }
    console.log(releaseLine(state.from, CHECKS.map((c) => c.id), content));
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

process.exitCode = await main();
