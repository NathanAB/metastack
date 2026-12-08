#!/usr/bin/env node
// The Update a maintainer, a script or a CI job runs with no agent: it fetches
// the newest Metastack into this repository, then runs the Installer and the
// skills step from that copy. Those two do all the file work; this only runs
// them in order and decides whether the result can be committed as it is.
//
//   node <skill folder>/scripts/update.mjs [--commit]
//
// Without --commit the result is left in the working tree for review. With it,
// a whole result lands as one commit, `chore: apply Metastack <revision>`.
// Nothing is ever committed when a person or an agent still has something to
// settle: an edited Managed File, setup skills to run, a Guardrail that stopped
// blocking, or leftovers of a module turned off.
//
// Exit codes: 0 done or already up to date, 1 error, 2 uncommitted changes,
// 3 applied or stopped, and the maintainer or an agent has to finish it.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SOURCE = "NathanAB/metastack";
const ASK = 'Ask your agent to update Metastack; it picks up from here.';

class Exit extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** @typedef {{ status: number, output: string }} Ran */

/**
 * What in the two steps' output means the Update isn't whole until someone acts.
 * @param {string} installer @param {string} skills @returns {string[]}
 */
function unsettled(installer, skills) {
  const needs = [];
  const stopped = installer.split("\n").filter((l) => / no longer blocks /.test(l));
  if (stopped.length > 0) needs.push(`a guardrail stopped blocking and is no longer enforced:\n${stopped.map((l) => `    ${l.trim()}`).join("\n")}`);
  if (/^Leftovers of modules turned off/m.test(installer)) needs.push("a module was turned off and left files or lines to clear (listed above)");
  const setup = skills.match(/^Run these setup skills now: (.+)$/m);
  if (setup) needs.push(`setup skills to run: ${setup[1]}`);
  return needs;
}

/**
 * @param {{
 *   repo: string, folder: string, commit: boolean, env: NodeJS.ProcessEnv, log: (line: string) => void,
 *   fetch: () => Ran, node: (script: string, args: string[]) => Ran,
 * }} o `folder` is the skill's folder relative to `repo`; `fetch` brings the newest Metastack into it;
 *   `node` runs one of its scripts, named relative to `repo`, from the repository root.
 * @returns {number} the exit code
 */
export function update({ repo, folder, commit, env, log, fetch, node }) {
  const git = (/** @type {string[]} */ ...args) => {
    const r = spawnSync("git", args, { cwd: repo, env, encoding: "utf8" });
    if (r.status !== 0) throw new Exit(1, `git ${args.join(" ")} failed:\n${r.stderr}`);
    return r.stdout;
  };
  const revision = () => JSON.parse(fs.readFileSync(path.join(repo, ".metastack", "manifest.json"), "utf8")).revision;
  try {
    if (!fs.existsSync(path.join(repo, ".metastack", "manifest.json"))) throw new Exit(1, "this repository has no Metastack yet, so there is nothing to update. Ask your agent to bootstrap Metastack.");
    const dirty = git("status", "--porcelain", "--untracked-files=all").trimEnd();
    if (dirty) throw new Exit(2, `commit or stash this work first, so the Update is one change of its own:\n${dirty}`);
    const before = revision();

    const fetched = fetch();
    if (fetched.status !== 0) throw new Exit(1, `fetching the newest Metastack failed:\n${fetched.output.trim()}`);

    const installer = node(`${folder}/scripts/install.mjs`, []);
    if (installer.output.trim()) log(installer.output.trimEnd());
    if (installer.status === 3) throw new Exit(3, `a file Metastack manages was edited and needs a choice, shown above. Nothing is applied or committed; the fetched Metastack is in the working tree.\n${ASK}\nOr settle it yourself: run node ${folder}/scripts/install.mjs with --take <path> or --keep <path> for each file, then node ${folder}/scripts/skills.mjs apply, and commit the result.`);
    if (installer.status !== 0) throw new Exit(1, `the install script failed (exit ${installer.status}), shown above. Nothing is committed.`);

    const skills = node(`${folder}/scripts/skills.mjs`, ["apply"]);
    if (skills.output.trim()) log(skills.output.trimEnd());
    if (skills.status !== 0) throw new Exit(1, `the skills step failed (exit ${skills.status}), shown above. Nothing is committed; the install script's changes are in the working tree. The tree was clean before this ran, so to start over, discard the working-tree changes and run this command again once it can reach the network.`);

    const after = revision();
    if (!git("status", "--porcelain", "--untracked-files=all").trim()) {
      log(`Metastack is up to date: revision ${after}.`);
      return 0;
    }
    const message = `chore: apply Metastack ${after}`;
    const moved = before === after ? `Metastack ${after} applied again with changes` : `Metastack moved from ${before} to ${after}`;
    const needs = unsettled(installer.output, skills.output);
    if (needs.length > 0) {
      log(`\n${moved}, but it isn't whole yet, so nothing is committed:\n${needs.map((n) => `  - ${n}`).join("\n")}\n${ASK}`);
      return 3;
    }
    if (!commit) {
      log(`\n${moved}. Nothing is committed. Review it with git status and git diff, then:\n  git add -A && git commit -m "${message}"`);
      return 0;
    }
    git("add", "-A");
    if (/^ create mode 120000 /m.test(git("diff", "--cached", "--summary"))) {
      git("reset", "-q");
      throw new Exit(1, `the Update would commit a symlink, which a Metastack commit never holds. Nothing is committed. Reinstall with npx skills add ${SOURCE} --copy, then run this command again.`);
    }
    git("commit", "-q", "-m", message);
    log(`\n${moved}, committed as "${message}".`);
    return 0;
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    log(`metastack: ${e.message}`);
    return e.code;
  }
}

function main() {
  const args = process.argv.slice(2);
  const usage = "Usage: node <skill folder>/scripts/update.mjs [--commit]";
  if (args.some((a) => a !== "--commit")) throw new Exit(1, usage);
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0) throw new Exit(1, "run this from inside a git repository.");
  const repo = fs.realpathSync(top.stdout.trim());
  const pkg = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const folder = path.relative(repo, pkg);
  if (folder.startsWith("..") || path.isAbsolute(folder)) {
    throw new Exit(1, `this copy of Metastack isn't inside this repository, and an Update runs from the repository's own copy. Run node .agents/skills/metastack/scripts/update.mjs here, or install it first with npx skills add ${SOURCE}.`);
  }
  const cli = JSON.parse(fs.readFileSync(path.join(pkg, "catalog.json"), "utf8")).cli;
  // DO_NOT_TRACK: the skills CLI otherwise reports the source and skill name to skills.sh.
  const env = { ...process.env, CI: "1", DO_NOT_TRACK: "1" };
  const ran = (/** @type {import("node:child_process").SpawnSyncReturns<string>} */ r) => ({ status: r.status ?? 1, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error ? r.error.message : "") });
  return update({
    repo,
    folder: folder.split(path.sep).join("/"),
    commit: args.includes("--commit"),
    env,
    log: (line) => console.log(line),
    fetch: () => ran(spawnSync("npx", ["-y", cli, "update", "metastack", "-p", "-y"], { cwd: repo, env, encoding: "utf8" })),
    node: (script, a) => ran(spawnSync(process.execPath, [path.join(repo, script), ...a], { cwd: repo, env, encoding: "utf8" })),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    console.error(`metastack: ${e.message}`);
    process.exitCode = e.code;
  }
}
