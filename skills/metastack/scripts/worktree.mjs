#!/usr/bin/env node
// Worktrees, from the one copy of Metastack on the machine. Run from anywhere
// inside a repository or one of its worktrees:
//
//   worktree.mjs setup [--from-hook]   make this checkout ready, whichever tool created it
//   worktree.mjs fresh [--check]       catch this checkout up with the default branch on origin
//   worktree.mjs create <name>         make .worktrees/<folder> on the branch <name>, ready to use
//   worktree.mjs clean [--apply]       list the finished worktrees, and with --apply remove them
//
// Nothing here is a file on a branch, so it works in a worktree whose branch
// predates the bootstrap. The default branch, the install command and the
// build output folders come from the checkout's Manifest, else the default
// branch's. Exit codes: 0 done, 1 error or (fresh) a stale branch it left alone.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Exit, MANIFEST, checkout, git as gitIn, repoSettings } from "./layout.mjs";

const WORKTREES = ".worktrees";
/** In a worktree's own git folder: what the install printed, and whether it has finished. */
export const SETUP_LOG = "metastack-setup.log";
export const SETUP_STATUS = "metastack-setup.json";
/**
 * Set for every git command and install this script starts. Those run git
 * hooks, and the Hook Dispatcher would start a second setup of the same
 * worktree from them: `setup --from-hook` does nothing while it is set.
 */
const GUARD = "METASTACK_WORKTREE_SETUP";
const FETCH_LIMIT_MS = 10_000;
const SUBMODULES = "git submodule update --init --recursive";
/** The flag `setup --from-hook` passes to the background process it leaves the install to. */
const JOB = "--job";

/**
 * @typedef {{ path: string, head: string, branch: string | null, locked: boolean, prunable: boolean, bare: boolean }} Worktree
 * @typedef {{ here: string, gitDir: string, commonDir: string, main: string | null, worktrees: Worktree[], env: NodeJS.ProcessEnv }} Repo
 *   `here` is the checkout the command runs in, `main` the main checkout (null in a bare repository).
 * @typedef {{ defaultBranch: string, installCommand: string | null, rebuildable: string[], modules: string[] }} Settings
 * @typedef {{ state: "running" | "done" | "failed", command: string | null, startedAt: string, finishedAt?: string, exitCode?: number, pid?: number }} Status
 */

/** @param {string} p */
function realpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** @param {number} n */
const commits = (n) => (n === 1 ? "1 commit" : `${n} commits`);

/** @param {number} ms */
const sleep = (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The environment for everything this script starts. A git hook hands down
 * the variables that pin git to the checkout the hook ran in, and this script
 * runs git in other checkouts too, so those are dropped.
 * @param {NodeJS.ProcessEnv} env
 */
function ownEnv(env) {
  const out = { ...env, [GUARD]: "1" };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR"]) delete out[name];
  return out;
}

/** Runs git and returns its trimmed stdout, or exits 1 with git's own error. @param {Repo} repo @param {string[]} args @param {string} [cwd] */
function gitOk(repo, args, cwd = repo.here) {
  const r = gitIn(args, cwd, { env: repo.env });
  if (r.status !== 0) throw new Exit(1, `git ${args.join(" ")} failed:\n${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** Whether git succeeds. @param {Repo} repo @param {string[]} args @param {string} [cwd] */
const gitTrue = (repo, args, cwd = repo.here) => gitIn(args, cwd, { env: repo.env }).status === 0;

/** The commit a ref names, or null. @param {Repo} repo @param {string} ref */
function shaOf(repo, ref) {
  const r = gitIn(["rev-parse", "--verify", "-q", ref], repo.here, { env: repo.env });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Every worktree git knows, main checkout first. @param {string} cwd @param {NodeJS.ProcessEnv} env @returns {Worktree[]} */
function listWorktrees(cwd, env) {
  const listed = gitIn(["worktree", "list", "--porcelain"], cwd, { env });
  if (listed.status !== 0) throw new Exit(1, `git worktree list failed:\n${listed.stderr.trim()}`);
  /** @type {Worktree[]} */
  const list = [];
  for (const block of listed.stdout.trim().split(/\n\n+/)) {
    const lines = block.split("\n");
    const field = (/** @type {string} */ key) => lines.find((l) => l === key || l.startsWith(`${key} `))?.slice(key.length + 1);
    const wt = field("worktree");
    if (!wt) continue;
    const ref = field("branch");
    list.push({
      path: wt,
      head: field("HEAD") ?? "",
      branch: ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null,
      locked: field("locked") !== undefined,
      prunable: field("prunable") !== undefined,
      bare: lines.includes("bare"),
    });
  }
  return list;
}

/** @param {string} cwd @param {NodeJS.ProcessEnv} env @returns {Repo} */
function locate(cwd, env) {
  const own = ownEnv(env);
  const at = checkout(cwd, own);
  if (!at) throw new Exit(1, "run this inside a git repository.");
  const worktrees = listWorktrees(at.root, own);
  // git lists the main checkout first: https://git-scm.com/docs/git-worktree#_list_output_format
  const main = worktrees[0] && !worktrees[0].bare ? worktrees[0].path : null;
  return { here: at.root, gitDir: at.gitDir, commonDir: at.commonDir, main, worktrees: worktrees.filter((w) => !w.bare), env: own };
}

/** A branch name git accepts that can't be read as an option. @param {Repo} repo @param {string} name */
function isBranchName(repo, name) {
  return /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) && gitTrue(repo, ["check-ref-format", "--branch", name]);
}

/**
 * The repository's settings for worktrees, or null when it has none.
 * @param {Repo} repo @returns {Settings | null}
 */
function readSettings(repo) {
  const found = repoSettings(repo.here, repo.env);
  if (!found) return null;
  const traits = found.manifest?.traits?.repository ?? {};
  const branch = traits.defaultBranch;
  if (typeof branch !== "string") throw new Exit(1, `${MANIFEST} lacks traits.repository.defaultBranch; re-run the Metastack skill to record it.`);
  if (!isBranchName(repo, branch)) throw new Exit(1, `${MANIFEST} records ${JSON.stringify(branch)} as the default branch, which isn't a branch name.`);
  const installCommand = traits.installCommand ?? null;
  if (installCommand !== null && typeof installCommand !== "string") {
    throw new Exit(1, `${MANIFEST}'s traits.repository.installCommand must be a command or null.`);
  }
  const listed = traits.rebuildable ?? [];
  // "dist/" names the same folder as "dist".
  const rebuildable = Array.isArray(listed) ? listed.map((p) => (typeof p === "string" ? p.replace(/\/$/, "") : p)) : listed;
  const isPath = (/** @type {unknown} */ p) =>
    typeof p === "string" && p !== "" && !p.startsWith("/") && !p.split("/").some((s) => s === "" || s === "." || s === "..");
  if (!Array.isArray(rebuildable) || !rebuildable.every(isPath)) {
    throw new Exit(1, `${MANIFEST}'s traits.repository.rebuildable must be a list of folder paths from the repository root, such as "dist" or "apps/web/build".`);
  }
  const modules = Array.isArray(found.manifest?.modules) ? found.manifest.modules : [];
  return { defaultBranch: branch, installCommand, rebuildable, modules };
}

/** @param {Repo} repo @returns {Settings} */
function needSettings(repo) {
  const settings = readSettings(repo);
  if (!settings) throw new Exit(1, `this repository has no ${MANIFEST}, in this checkout or on its default branch. Set Metastack up in it first.`);
  return settings;
}

// ---- a fresh base ----

/**
 * Fetches the default branch from origin within a time limit. A worktree is
 * made in the middle of other work, often by another tool, so a slow or absent
 * network must cost seconds at most. Nothing is piped: a pipe a helper process
 * of git still held would keep this waiting past the limit.
 * @param {Repo} repo @param {string} branch @returns {boolean} whether origin answered
 */
function fetchDefault(repo, branch) {
  const limit = Number(repo.env.METASTACK_FETCH_TIMEOUT_MS) || FETCH_LIMIT_MS;
  const r = spawnSync("git", ["fetch", "-q", "--", "origin", branch], {
    cwd: repo.here,
    env: { ...repo.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: "ignore",
    timeout: limit,
  });
  return r.status === 0;
}

/**
 * Fast-forwards local refs/heads/<defaultBranch> to origin/<defaultBranch> when it isn't
 * checked out in any worktree and has no local-only commits, so a tool that cuts branches
 * from the local default branch doesn't start from a stale commit.
 * @param {Repo} repo @param {string} defaultBranch
 */
function fastForwardDefaultBranch(repo, defaultBranch) {
  if (listWorktrees(repo.here, repo.env).some((w) => w.branch === defaultBranch)) return false;
  const localRef = `refs/heads/${defaultBranch}`;
  const local = shaOf(repo, localRef);
  const remote = shaOf(repo, `refs/remotes/origin/${defaultBranch}`);
  if (!local || !remote || local === remote) return false;
  if (!gitTrue(repo, ["merge-base", "--is-ancestor", local, remote])) return false;
  return gitTrue(repo, ["update-ref", "-m", `fast-forward to origin/${defaultBranch}`, localRef, remote, local]);
}

/**
 * Brings this checkout up to the default branch on origin where that loses
 * nothing: the local default branch, and the current branch when it is clean
 * with no commits of its own. `stale` is set, with the command that fixes it,
 * when the branch is behind and was left alone.
 *
 * `onlyFromDefault` is for a worktree some tool has just made: it moves the
 * branch only when it was cut from the default branch as this machine knew it.
 * A worktree made on purpose at an older commit, a release tag say, also has
 * no commits of its own, and must stay where it was put.
 * @param {Repo} repo @param {string} defaultBranch @param {{ check?: boolean, onlyFromDefault?: boolean }} [opts]
 * @returns {{ notes: string[], upToDate: boolean, stale: string | null }}
 */
function freshen(repo, defaultBranch, { check = false, onlyFromDefault = false } = {}) {
  /** @type {string[]} */
  const notes = [];
  if (!gitTrue(repo, ["remote", "get-url", "origin"])) {
    return { notes: ["This repository has no remote named origin, so there is nothing to catch up with."], upToDate: false, stale: null };
  }
  const remoteName = `origin/${defaultBranch}`;
  const remoteRef = `refs/remotes/${remoteName}`;
  const knownBefore = [shaOf(repo, `refs/heads/${defaultBranch}`), shaOf(repo, remoteRef)];
  if (!fetchDefault(repo, defaultBranch)) notes.push(`Could not fetch ${defaultBranch} from origin, so this compares with ${remoteName} as it was last fetched.`);
  const remoteSha = shaOf(repo, remoteRef);
  if (!remoteSha) return { notes: [...notes, `There is no ${remoteName} here yet, so there is nothing to catch up with.`], upToDate: false, stale: null };

  if (!check && fastForwardDefaultBranch(repo, defaultBranch)) notes.push(`Fast-forwarded local ${defaultBranch} to ${remoteName}.`);

  const headSha = gitOk(repo, ["rev-parse", "HEAD"]);
  const sym = gitIn(["symbolic-ref", "--short", "-q", "HEAD"], repo.here, { env: repo.env });
  const branch = sym.status === 0 ? sym.stdout.trim() : "HEAD";
  if (headSha === remoteSha || gitTrue(repo, ["merge-base", "--is-ancestor", remoteSha, headSha])) return { notes, upToDate: true, stale: null };

  const behind = Number(gitOk(repo, ["rev-list", "--count", `${headSha}..${remoteSha}`]));
  if (!gitTrue(repo, ["merge-base", "--is-ancestor", headSha, remoteSha])) {
    const ahead = Number(gitOk(repo, ["rev-list", "--count", `${remoteSha}..${headSha}`]));
    const stale = `${branch} has ${commits(ahead)} of its own and its base is ${commits(behind)} behind ${remoteName}. Run \`git rebase ${remoteName}\` before continuing or opening a pull request.`;
    return { notes, upToDate: false, stale };
  }
  if (check) {
    return { notes, upToDate: false, stale: `${branch} is ${commits(behind)} behind ${remoteName}. Run \`metastack worktree fresh\` to fast-forward before starting work.` };
  }
  if (onlyFromDefault && !knownBefore.includes(headSha)) {
    const stale = `${branch} starts ${commits(behind)} behind ${remoteName}, at a commit that wasn't the tip of ${defaultBranch}, so it was left there. Run \`metastack worktree fresh\` to fast-forward it.`;
    return { notes, upToDate: false, stale };
  }
  if (gitOk(repo, ["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"]) !== "") {
    const stale = `${branch} is ${commits(behind)} behind ${remoteName}, and the working tree has uncommitted changes. Stash or commit them, then run \`metastack worktree fresh\` or \`git rebase ${remoteName}\`.`;
    return { notes, upToDate: false, stale };
  }
  gitOk(repo, ["merge", "--ff-only", "-q", remoteSha]);
  notes.push(`Fast-forwarded ${branch} to ${remoteName} (was ${commits(behind)} behind).`);
  return { notes, upToDate: false, stale: null };
}

// ---- setting a checkout up ----

/**
 * Links each gitignored .env* file of the main checkout into this checkout at
 * the same path. Never reads or prints their contents.
 * @param {Repo} repo @returns {{ linked: string[], left: string[] }}
 */
function linkEnvFiles(repo) {
  /** @type {{ linked: string[], left: string[] }} */
  const out = { linked: [], left: [] };
  const main = repo.main;
  if (!main || realpath(main) === realpath(repo.here)) return out;
  const realMain = realpath(main);
  // Another worktree's env files are its own links or its own secrets, never the main checkout's.
  const inside = repo.worktrees.map((w) => path.relative(realMain, realpath(w.path))).filter((rel) => rel && !rel.startsWith("..") && !path.isAbsolute(rel));
  const listed = gitOk(repo, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], main);
  for (const rel of listed.split("\0")) {
    if (!rel || rel.endsWith("/") || rel.startsWith(`${WORKTREES}/`)) continue;
    if (inside.some((w) => rel.startsWith(`${w.split(path.sep).join("/")}/`))) continue;
    if (!path.posix.basename(rel).startsWith(".env")) continue;
    const source = path.join(main, rel);
    if (!fs.statSync(source, { throwIfNoEntry: false })?.isFile()) continue;
    const link = path.join(repo.here, rel);
    const existing = fs.lstatSync(link, { throwIfNoEntry: false });
    if (existing) {
      if (!(existing.isSymbolicLink() && realpath(link) === realpath(source))) out.left.push(rel);
      continue;
    }
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(link), source), link);
    out.linked.push(rel);
  }
  return out;
}

/** Whether this checkout has git submodules that were never initialised. @param {Repo} repo */
function submodulesEmpty(repo) {
  if (!fs.existsSync(path.join(repo.here, ".gitmodules"))) return false;
  const r = gitIn(["submodule", "status"], repo.here, { env: repo.env });
  return r.status === 0 && r.stdout.split("\n").some((l) => l.startsWith("-"));
}

/** @param {Repo} repo @returns {Status | null} */
function readStatus(repo) {
  try {
    return JSON.parse(fs.readFileSync(path.join(repo.gitDir, SETUP_STATUS), "utf8"));
  } catch {
    return null;
  }
}

/** @param {Repo} repo @param {Status} status */
function writeStatus(repo, status) {
  fs.writeFileSync(path.join(repo.gitDir, SETUP_STATUS), JSON.stringify(status, null, 2) + "\n");
}

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
}

/**
 * Whether a process is a background install of this script. A status file can outlive its install,
 * through a restart say, and the pid it names may by then belong to something that never ends.
 * @param {number} pid @param {NodeJS.ProcessEnv} env
 */
function isInstallJob(pid, env) {
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { env, encoding: "utf8" });
  return r.status === 0 && r.stdout.includes(`setup ${JOB}`);
}

/**
 * The slow part of a setup: git submodules, then the install command, with
 * their output going wherever this process's does. Records how it went in the
 * worktree's git folder. A submodule that can't be fetched is said and passed
 * over: the install decides whether the setup worked.
 * @param {Repo} repo @param {{ submodules: boolean, command: string | null }} plan @param {string} startedAt
 * @returns {number} the install command's exit code, 0 when there is none
 */
function installHere(repo, plan, startedAt) {
  writeStatus(repo, { state: "running", command: plan.command, startedAt, pid: process.pid });
  let exitCode = 0;
  if (plan.submodules) {
    console.log(`Running ${SUBMODULES}`);
    const r = spawnSync("git", ["submodule", "update", "--init", "--recursive"], { cwd: repo.here, env: repo.env, stdio: "inherit" });
    if (r.status !== 0) console.log(`Could not set up the git submodules. Run \`${SUBMODULES}\` here when you need them.`);
  }
  if (plan.command !== null) {
    console.log(`Running ${plan.command}`);
    const r = spawnSync(plan.command, { shell: true, stdio: "inherit", cwd: repo.here, env: repo.env });
    exitCode = r.status ?? 1;
  }
  writeStatus(repo, { state: exitCode === 0 ? "done" : "failed", command: plan.command, startedAt, finishedAt: new Date().toISOString(), exitCode });
  return exitCode;
}

/**
 * Starts the slow part in a process of its own and returns at once, so the
 * tool that is making this worktree isn't kept waiting on an install.
 * @param {Repo} repo @param {{ submodules: boolean, command: string | null }} plan @returns {string} the log's path
 */
function installInBackground(repo, plan) {
  const logFile = path.join(repo.gitDir, SETUP_LOG);
  const log = fs.openSync(logFile, "w");
  // Written before the start, with no pid yet: the job writes the file from then on, so its "done" can't be overwritten from here.
  writeStatus(repo, { state: "running", command: plan.command, startedAt: new Date().toISOString() });
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "setup", JOB], { cwd: repo.here, env: repo.env, detached: true, stdio: ["ignore", log, log] });
  child.on("error", () => {});
  child.unref();
  fs.closeSync(log);
  return logFile;
}

/**
 * Waits for an install the hook started in the background, so a setup run by
 * hand never has two installs writing into the same folder.
 * @param {Repo} repo @returns {Status | null} how that install ended, or null when none was running
 */
function waitForBackground(repo) {
  let status = readStatus(repo);
  // The job writes its pid as it starts: a status without one is a job a moment old, or one that never started.
  const noPidUntil = Date.now() + 5000;
  const running = () => status?.state === "running" && (status.pid === undefined ? Date.now() < noPidUntil : alive(status.pid));
  if (!running() || (status?.pid !== undefined && !isInstallJob(status.pid, repo.env))) return null;
  console.log("Dependencies are already installing in the background; waiting for that to finish.");
  while (running()) {
    sleep(200);
    status = readStatus(repo);
  }
  return status;
}

/**
 * Env links, git submodules and the install command, in the foreground.
 * @param {Repo} repo @param {Settings} settings
 */
function finishSetup(repo, settings) {
  const links = linkEnvFiles(repo);
  for (const rel of links.linked) console.log(`linked ${rel}`);
  for (const rel of links.left) console.log(`left ${rel}: something is already there`);
  const earlier = waitForBackground(repo);
  if (earlier?.state === "done") {
    console.log("Dependencies were installed in the background.");
    return;
  }
  const plan = { submodules: submodulesEmpty(repo), command: settings.installCommand };
  if (!plan.submodules && plan.command === null) return;
  const code = installHere(repo, plan, new Date().toISOString());
  if (code !== 0) throw new Exit(1, `the install command \`${plan.command}\` failed (exit ${code}).`);
}

/** `setup`, run by a person or an agent. @param {Repo} repo */
function setup(repo) {
  const settings = needSettings(repo);
  const base = freshen(repo, settings.defaultBranch);
  for (const note of base.notes) console.log(note);
  if (base.upToDate) console.log(`Up to date with origin/${settings.defaultBranch}.`);
  if (base.stale) console.log(base.stale);
  finishSetup(repo, settings);
  console.log(`Ready: ${repo.here}`);
  return 0;
}

/**
 * `setup --from-hook`: the same steps for a worktree another tool is making
 * right now. It prints a few lines at most, leaves the install running in the
 * background, and never fails, because its exit code and output land inside
 * that tool's own worktree creation.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env
 */
function setupFromHook(cwd, env) {
  if (env[GUARD]) return 0;
  const say = (/** @type {string} */ line) => console.log(`metastack: ${line}`);
  try {
    const repo = locate(cwd, env);
    const settings = readSettings(repo);
    if (!settings?.modules.includes("worktree")) return 0;
    const base = freshen(repo, settings.defaultBranch, { onlyFromDefault: true });
    for (const note of base.notes) say(note);
    if (base.stale) say(base.stale);
    const links = linkEnvFiles(repo);
    if (links.linked.length > 0) say(`linked ${links.linked.length === 1 ? "1 local env file" : `${links.linked.length} local env files`} from the main checkout.`);
    const plan = { submodules: submodulesEmpty(repo), command: settings.installCommand };
    if (plan.submodules || plan.command !== null) {
      const log = installInBackground(repo, plan);
      say(`installing dependencies in the background (${plan.command ?? SUBMODULES}). Progress is in ${log}`);
    }
  } catch (e) {
    say(`this worktree wasn't fully set up: ${/** @type {Error} */ (e).message.split("\n")[0]} Run \`metastack worktree setup\` in it to try again.`);
  }
  return 0;
}

/** The background job `setup --from-hook` starts. Its output is the log. @param {Repo} repo */
function setupJob(repo) {
  const settings = needSettings(repo);
  const startedAt = readStatus(repo)?.startedAt ?? new Date().toISOString();
  return installHere(repo, { submodules: submodulesEmpty(repo), command: settings.installCommand }, startedAt);
}

/** `fresh [--check]`. @param {Repo} repo @param {boolean} check */
function fresh(repo, check) {
  const settings = needSettings(repo);
  const r = freshen(repo, settings.defaultBranch, { check });
  for (const note of r.notes) console.log(note);
  if (r.upToDate) console.log(`Up to date with origin/${settings.defaultBranch}.`);
  if (r.stale) throw new Exit(1, r.stale);
  return 0;
}

// ---- create ----

/**
 * Keeps .worktrees/ out of git without a committed file: a line in the shared
 * git folder's own exclude list reaches every worktree and no branch.
 * @param {Repo} repo @param {string} main
 */
function keepOutOfGit(repo, main) {
  if (gitTrue(repo, ["check-ignore", "-q", "--", `${WORKTREES}/probe`], main)) return;
  const file = path.join(repo.commonDir, "info", "exclude");
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${WORKTREES}/\n`);
}

/**
 * Makes the worktree, or leaves it as it is when it already exists.
 * @param {Repo} repo @param {string} main @param {string} name @param {string} dir @param {string} defaultBranch
 */
function addWorktree(repo, main, name, dir, defaultBranch) {
  gitOk(repo, ["worktree", "prune"], main);
  const shown = path.relative(main, dir);
  const existing = listWorktrees(main, repo.env).find((w) => realpath(w.path) === realpath(dir));
  if (existing) {
    if (existing.branch !== name) throw new Exit(1, `${shown} already holds ${existing.branch ? `the branch ${existing.branch}` : "a detached HEAD"}, not ${name}.`);
    console.log(`${shown} already exists; left as it is.`);
    return;
  }
  if (fs.existsSync(dir)) throw new Exit(1, `${shown} exists but isn't a git worktree; move it away first.`);
  if (gitTrue(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`], main)) {
    gitOk(repo, ["worktree", "add", "-q", "--", dir, name], main);
    console.log(`Checked out the existing branch ${name} again.`);
    return;
  }
  let base = defaultBranch;
  if (gitTrue(repo, ["remote", "get-url", "origin"], main)) {
    if (!fetchDefault(repo, defaultBranch)) console.log(`Could not fetch ${defaultBranch} from origin, so this starts from what was fetched last.`);
    if (shaOf(repo, `refs/remotes/origin/${defaultBranch}`)) {
      base = `origin/${defaultBranch}`;
      if (fastForwardDefaultBranch(repo, defaultBranch)) console.log(`Fast-forwarded local ${defaultBranch} to origin/${defaultBranch}.`);
    }
  }
  gitOk(repo, ["worktree", "add", "-q", "--no-track", "-b", name, "--", dir, base], main);
  console.log(`Cut the branch ${name} from ${base}.`);
}

/** `create <name>`. @param {Repo} repo @param {string} name */
function create(repo, name) {
  if (!isBranchName(repo, name)) {
    throw new Exit(1, `usage: metastack worktree create <name>, where <name> is a branch name such as fix-login or feat/login (got ${JSON.stringify(name)})`);
  }
  const settings = needSettings(repo);
  const main = repo.main;
  if (!main) throw new Exit(1, "this repository is bare, so it has no main checkout to keep worktrees in. Make one with `git worktree add`, then run `metastack worktree setup` inside it.");
  const dir = path.join(main, WORKTREES, name.replaceAll("/", "-"));
  keepOutOfGit(repo, main);
  addWorktree(repo, main, name, dir, settings.defaultBranch);
  // The branch was cut from the default branch a moment ago, or is an existing one to leave as it is: no second fetch.
  finishSetup(locate(dir, repo.env), settings);
  console.log(`Worktree ready: ${dir} on branch ${name}`);
  return 0;
}

// ---- clean ----

/**
 * Whether an ignored path is one a tool made and no person writes, so clean may delete it wherever it is.
 * A name alone proves that only for node_modules, which the install makes, and .DS_Store, which macOS's
 * Finder does. Any other folder needs the mark its tool leaves: a virtualenv's pyvenv.cfg, a cache's
 * CACHEDIR.TAG (https://bford.info/cachedir/), or nothing but .pyc files in __pycache__. A folder such as
 * build/ or dist/ goes only when the Manifest's traits.repository.rebuildable lists its path.
 * @param {string} abs
 */
function toolMade(abs) {
  const name = path.basename(abs);
  if (name === "node_modules" || name === ".DS_Store") return true;
  const st = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!st?.isDirectory()) return false;
  if (fs.existsSync(path.join(abs, "CACHEDIR.TAG"))) return true;
  if ((name === "venv" || name === ".venv") && fs.lstatSync(path.join(abs, "pyvenv.cfg"), { throwIfNoEntry: false })?.isFile()) return true;
  if (name === "__pycache__") return fs.readdirSync(abs).every((f) => f.endsWith(".pyc"));
  return false;
}

/**
 * Whether an ignored path is, or is inside, Foundry's build output: the out/ or cache/ folder beside a
 * foundry.toml (https://getfoundry.sh/config/reference/project). `forge build` writes both and nothing else does.
 * @param {string} dir the checkout @param {string} rel the ignored path inside it
 */
function foundryOutput(dir, rel) {
  const parts = rel.split("/");
  return parts.some((part, i) => (part === "out" || part === "cache") && fs.existsSync(path.join(dir, ...parts.slice(0, i), "foundry.toml")));
}

/**
 * A checkout's changes, untracked files included whatever status.showUntrackedFiles says,
 * and its ignored files that removing it would lose.
 * @param {Repo} repo @param {string} dir @param {string[]} rebuildable @param {string | null} main the checkout whose env files `dir` may link to
 */
function inspect(repo, dir, rebuildable, main) {
  const r = gitIn(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"], dir, { env: repo.env });
  if (r.status !== 0) return null;
  let changes = 0;
  /** @type {string[]} */
  const lost = [];
  const fields = r.stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    if (/^[RC]/.test(entry)) i++; // renames and copies carry the old path next
    if (!entry.startsWith("!! ")) {
      changes++;
      continue;
    }
    const rel = entry.slice(3).replace(/\/$/, "");
    if (rebuildable.some((p) => rel === p || rel.startsWith(`${p}/`))) continue;
    const here = path.join(dir, rel);
    if (toolMade(here) || foundryOutput(dir, rel)) continue;
    // A link setup made points at the same path in the main checkout.
    if (main && fs.lstatSync(here).isSymbolicLink() && realpath(here) === realpath(path.join(main, rel))) continue;
    lost.push(rel);
  }
  return { changes, lost };
}

/**
 * What removing a worktree would lose from its initialised git submodules. git
 * removes a worktree that holds any only when forced, and forcing deletes each
 * submodule's own git folder with it, so every one is checked first: its
 * ignored files, its stash, and commits of its own. Changed and untracked
 * files already show in the worktree's own status.
 * @param {Repo} repo @param {string} dir @returns {{ initialised: boolean, reasons: string[] }}
 */
function submoduleLosses(repo, dir) {
  if (!fs.existsSync(path.join(dir, ".gitmodules"))) return { initialised: false, reasons: [] };
  const listed = gitIn(["submodule", "status", "--recursive"], dir, { env: repo.env });
  if (listed.status !== 0) return { initialised: true, reasons: ["could not read its git submodules"] };
  /** @type {string[]} */
  const reasons = [];
  let initialised = false;
  for (const line of listed.stdout.split("\n")) {
    // "<flag><commit> <path> (<describe>)", where the flag "-" marks one that was never initialised.
    const rel = line.match(/^[ +U][0-9a-f]+ (.+?)(?: \([^()]*\))?$/)?.[1];
    if (!rel) continue;
    initialised = true;
    const sub = path.join(dir, rel);
    const state = inspect(repo, sub, [], null);
    if (!state) reasons.push(`could not read the submodule ${rel}`);
    else if (state.lost.length > 0) reasons.push(`ignored files in the submodule ${rel}: ${state.lost.join(", ")}`);
    if (gitIn(["rev-parse", "--verify", "-q", "refs/stash"], sub, { env: repo.env }).status === 0) reasons.push(`a stash in the submodule ${rel}`);
    // Its own commits: on a local branch or only in its reflog. The commit it has checked out is the one the
    // repository records, since the worktree's status is clean, so that one is not work that lives only here.
    // It can't be asked for on a remote: a coding agent's worktree may clone its submodules from another
    // worktree's, which leaves no remote branch to compare with.
    const own = gitIn(["rev-list", "--max-count=1", "--branches", "--reflog", "--not", "--remotes", "--tags", "HEAD"], sub, { env: repo.env });
    if (own.status !== 0 || own.stdout.trim() !== "") reasons.push(`commits in the submodule ${rel} that are on no remote`);
  }
  return { initialised, reasons };
}

/**
 * The working folders of the running processes this user can see, and how many
 * other processes it can't (other users' and root's). Null when none can be read.
 * @param {NodeJS.ProcessEnv} env @returns {{ cwds: string[], unseen: number } | null}
 */
function processCwds(env) {
  if (fs.existsSync("/proc/self/cwd")) {
    /** @type {string[]} */
    const cwds = [];
    let unseen = 0;
    for (const pid of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        cwds.push(fs.readlinkSync(`/proc/${pid}/cwd`));
      } catch (e) {
        if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") unseen++;
      }
    }
    return { cwds, unseen };
  }
  const r = spawnSync("lsof", ["-d", "cwd", "-Fpn"], { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error || (r.status !== 0 && !r.stdout)) return null;
  const lines = r.stdout.split("\n");
  const seen = lines.filter((l) => l.startsWith("p")).length;
  const ps = spawnSync("ps", ["-A", "-o", "pid="], { env, encoding: "utf8" });
  const all = ps.status === 0 ? ps.stdout.split("\n").filter((l) => l.trim()).length : seen;
  return { cwds: lines.filter((l) => l.startsWith("n")).map((l) => l.slice(1)), unseen: Math.max(0, all - seen) };
}

/**
 * Why a worktree's HEAD counts as merged into def, or null. A squash merge
 * leaves no ancestry, so two more tests follow the plain one. Merging HEAD
 * into def changes nothing: that holds until def edits the same lines again.
 * Or def holds one commit that makes the same change as the whole branch,
 * which is what a forge's squash button writes, and stays true whatever def
 * did afterwards. On 118 merged pull requests of one repository the first
 * test alone caught 11 of 94 squash merges, and both together 92.
 * @param {Repo} repo @param {string} head @param {string} def @param {string} defTree
 */
function mergedReason(repo, head, def, defTree) {
  if (gitTrue(repo, ["merge-base", "--is-ancestor", head, def])) return `merged into ${def}`;
  const merged = gitIn(["merge-tree", "--write-tree", def, head], repo.here, { env: repo.env });
  if (merged.status === 0 && merged.stdout.split("\n")[0] === defTree) return `squash-merged into ${def}`;
  const base = gitIn(["merge-base", def, head], repo.here, { env: repo.env });
  if (base.status !== 0) return null;
  // The branch as one commit on its base, which `git cherry` then looks for in def by what it changes
  // (https://git-scm.com/docs/git-cherry). It is on no branch, and git's own clean-up drops it later.
  const who = { GIT_AUTHOR_NAME: "metastack", GIT_AUTHOR_EMAIL: "metastack@localhost", GIT_COMMITTER_NAME: "metastack", GIT_COMMITTER_EMAIL: "metastack@localhost" };
  const squashed = gitIn(["commit-tree", `${head}^{tree}`, "-p", base.stdout.trim(), "-m", "squashed"], repo.here, { env: { ...repo.env, ...who } });
  if (squashed.status !== 0) return null;
  const found = gitIn(["cherry", def, squashed.stdout.trim()], repo.here, { env: repo.env });
  return found.status === 0 && found.stdout.startsWith("- ") ? `squash-merged into ${def}` : null;
}

/**
 * Whether a worktree whose folder is missing was deleted, as opposed to being on a disk that isn't
 * connected now. Dropping git's record of it also drops its staged changes, so only the first is dropped.
 * @param {Worktree} wt @param {string | null} realMain
 */
function deleted(wt, realMain) {
  if (fs.existsSync(path.dirname(wt.path))) return true;
  if (!realMain) return false;
  // Inside the main checkout, which is here, nothing is unmounted. A missing folder's path can't be
  // resolved (on macOS /var is /private/var), so resolve the nearest folder that still exists.
  let dir = path.dirname(wt.path);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return (realpath(dir) + path.sep).startsWith(realMain + path.sep);
}

/** `clean [--apply]`. @param {Repo} repo @param {boolean} apply */
function clean(repo, apply) {
  const { defaultBranch, rebuildable } = needSettings(repo);
  const realMain = repo.main ? realpath(repo.main) : null;
  const realHere = realpath(repo.here);

  if (gitTrue(repo, ["remote", "get-url", "origin"]) && !fetchDefault(repo, defaultBranch)) {
    console.log(`Could not fetch ${defaultBranch} from origin, so this judges by origin/${defaultBranch} as it was last fetched.`);
  }
  if (apply && fastForwardDefaultBranch(repo, defaultBranch)) console.log(`Fast-forwarded local ${defaultBranch} to origin/${defaultBranch}.`);
  const remoteDef = `origin/${defaultBranch}`;
  const def = shaOf(repo, `refs/remotes/${remoteDef}`) ? remoteDef : defaultBranch;
  const defTree = gitOk(repo, ["rev-parse", `${def}^{tree}`]);

  const procs = processCwds(repo.env);
  if (procs === null) console.log("Could not see which processes are running, so every worktree counts as in use.");
  else if (procs.unseen > 0) console.log(`note: ${procs.unseen} running processes belong to other users or root, and their working folders can't be seen.`);
  const realCwds = (procs?.cwds ?? []).map(realpath);

  let removed = 0;
  let kept = 0;
  let failed = false;
  const keep = (/** @type {string} */ shown, /** @type {string} */ why) => {
    console.log(`keep    ${shown}  (${why})`);
    kept++;
  };
  for (const wt of repo.worktrees) {
    const real = realpath(wt.path);
    if (real === realMain) continue;
    const rel = realMain ? path.relative(realMain, real) : "";
    const shown = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : wt.path;

    if (wt.prunable) {
      if (wt.locked) keep(shown, "its folder is gone, and it is locked");
      else if (!deleted(wt, realMain)) keep(shown, "its folder and the folder around it are missing: a disk that isn't connected, perhaps");
      else if (!wt.branch && !gitTrue(repo, ["merge-base", "--is-ancestor", wt.head, def])) keep(shown, `its folder is gone, and its commits are on no branch and not in ${def}`);
      else if (!apply) {
        console.log(`remove  ${shown}  (its folder is gone; --apply drops git's record of it${wt.branch ? ", the branch stays" : ""})`);
        removed++;
      } else {
        // Not `git worktree prune`: that drops the record of every missing worktree, one on a disconnected disk too.
        const dropped = gitIn(["worktree", "remove", "--", wt.path], repo.here, { env: repo.env });
        if (dropped.status !== 0) {
          console.error(`  could not drop git's record of ${shown}:\n${dropped.stderr.trim()}`);
          failed = true;
          continue;
        }
        console.log(`pruned  ${shown}  (its folder was gone; git's record of it is dropped${wt.branch ? ", the branch stays" : ""})`);
        removed++;
      }
      continue;
    }

    /** @type {string[]} */
    const reasons = [];
    if (real === realHere) reasons.push("you are running this from it");
    if (wt.locked) reasons.push("locked");
    if (wt.branch === defaultBranch) reasons.push("has the default branch checked out");
    const state = inspect(repo, wt.path, rebuildable, repo.main);
    if (!state) reasons.push("could not read its status");
    else {
      if (state.changes > 0) reasons.push("uncommitted changes");
      if (state.lost.length > 0) reasons.push(`ignored files an install or build won't make again: ${state.lost.join(", ")}`);
    }
    const merged = mergedReason(repo, wt.head, def, defTree);
    if (!merged) reasons.push(`not merged into ${def}`);
    if (procs === null) reasons.push("in use, perhaps: running processes could not be checked");
    else if (realCwds.some((c) => c === real || c.startsWith(real + path.sep))) reasons.push("in use by a running process");
    // Asked last, and only of a worktree nothing else keeps: with twenty submodules it takes seconds.
    const submodules = reasons.length === 0 ? submoduleLosses(repo, wt.path) : { initialised: false, reasons: [] };
    reasons.push(...submodules.reasons);

    if (reasons.length > 0) {
      keep(shown, reasons.join("; "));
      continue;
    }
    console.log(`remove  ${shown}  (${merged})`);
    if (!apply) {
      removed++;
      continue;
    }
    // git refuses to remove a worktree that holds initialised submodules unless forced, however clean it is
    // (https://git-scm.com/docs/git-worktree#_bugs). Every reason to keep this one was checked above, inside
    // each submodule too, so forcing loses nothing.
    const force = submodules.initialised ? ["--force"] : [];
    const gone = gitIn(["worktree", "remove", ...force, "--", wt.path], repo.here, { env: repo.env });
    if (gone.status !== 0) {
      console.error(`  could not remove ${shown}:\n${gone.stderr.trim()}`);
      failed = true;
      kept++;
      continue;
    }
    removed++;
    if (wt.branch) {
      const branchGone = gitIn(["branch", "-D", "--", wt.branch], repo.here, { env: repo.env });
      if (branchGone.status !== 0) {
        console.error(`  removed ${shown}, but could not delete the branch ${wt.branch}:\n${branchGone.stderr.trim()}`);
        failed = true;
        continue;
      }
    }
    console.log(`  removed ${shown}${wt.branch ? ` and the branch ${wt.branch}` : ""}`);
  }

  if (apply) console.log(`Removed ${removed}, kept ${kept}.`);
  else console.log(`Would remove ${removed} and keep ${kept}. Nothing was changed: run \`metastack worktree clean --apply\` to remove the ones marked remove.`);
  return failed ? 1 : 0;
}

// ---- the command line ----

const USAGE = `usage: metastack worktree <command>
  create <name>     make a worktree on the branch <name>, from the up-to-date default branch, ready to use
  setup             make the checkout you are in ready: catch it up, link local env files, install dependencies
  fresh [--check]   catch the checkout you are in up with the default branch on origin; --check only reports
  clean [--apply]   list the finished worktrees and why the rest are kept; --apply removes the finished ones`;

/**
 * Runs one command and returns its exit code.
 * @param {string[]} argv the words after `worktree` @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [at]
 */
export function main(argv, { cwd = process.cwd(), env = process.env } = {}) {
  const [command, ...args] = argv;
  const only = (/** @type {string} */ flag) => {
    if (args.length === 0) return false;
    if (args.length === 1 && args[0] === flag) return true;
    throw new Exit(1, `${USAGE}\n(got ${JSON.stringify(argv.join(" "))})`);
  };
  if (command === "setup" && args.length === 1 && args[0] === "--from-hook") return setupFromHook(cwd, env);
  if (command === "setup" && args.length === 1 && args[0] === JOB) return setupJob(locate(cwd, env));
  if (command === "setup" && args.length === 0) return setup(locate(cwd, env));
  if (command === "fresh") return fresh(locate(cwd, env), only("--check"));
  if (command === "clean") return clean(locate(cwd, env), only("--apply"));
  if (command === "create" && args.length === 1) return create(locate(cwd, env), args[0]);
  throw new Exit(1, `${USAGE}\n(got ${JSON.stringify(argv.join(" "))})`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    console.error(`metastack: ${e.message}`);
    process.exitCode = e.code;
  }
}
