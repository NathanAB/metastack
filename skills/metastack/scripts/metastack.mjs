#!/usr/bin/env node
// The `metastack` command: one name for every script of this copy of
// Metastack. It holds no logic of its own. Each command runs its script as a
// child process, with the terminal passed through, and exits with its code.
//
//   metastack setup|check|remove ...        the machine (machine.mjs)
//   metastack update [--local]              fetch the newest Metastack and apply it (update.mjs)
//   metastack repo ...                      the repository you are in (install.mjs)
//   metastack worktree create|setup|fresh|clean ...
//   metastack skills offer|apply|check ...
//   metastack fit style|format-size|baseline|hook ...   measure a repository before fitting its checks (fit.mjs)
//   metastack doctor ...
//   metastack version | help

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Exit } from "./layout.mjs";

/** Each command's script, and whether the script takes the command's own name as its first argument. */
const COMMANDS = /** @type {Record<string, { script: string, named?: boolean }>} */ ({
  setup: { script: "machine.mjs", named: true },
  check: { script: "machine.mjs", named: true },
  remove: { script: "machine.mjs", named: true },
  update: { script: "update.mjs" },
  repo: { script: "install.mjs" },
  worktree: { script: "worktree.mjs" },
  skills: { script: "skills.mjs" },
  fit: { script: "fit.mjs" },
  doctor: { script: "doctor.mjs" },
});

const USAGE = `usage: metastack <command> [options]

  setup      set this machine up, or change its skills and choices
  check      say whether each part of the machine's setup is in place
  update     fetch the newest Metastack and apply it to this machine
  remove     take Metastack off this machine
  repo       set up the repository you are in
  worktree   create, setup, fresh or clean: work with a worktree of the repository you are in
  skills     offer, apply or check: the skills Metastack installs
  fit        measure the repository you are in before fitting its checks; prints JSON and changes nothing
  doctor     look for what is wrong with the setup
  version    print the revision, and the folder this copy runs from
  help       print this
`;

/**
 * @param {string[]} argv
 * @param {{ pkg: string, log?: (text: string) => void, spawn?: (script: string, args: string[]) => number }} o
 *   `pkg` is this copy of Metastack; `spawn` runs one of its scripts and returns the exit code
 * @returns {Promise<number>} the exit code
 */
export async function run(argv, { pkg, log = (text) => process.stdout.write(text), spawn = runScript }) {
  const [command, ...rest] = argv;
  if (command === undefined || command === "help" || command === "--help" || command === "-h") {
    log(USAGE);
    return 0;
  }
  if (command === "version" || command === "--version") {
    const { revisionOf } = await import("./machine.mjs");
    log(`Metastack ${revisionOf(pkg)}, running from ${pkg}\n`);
    return 0;
  }
  if (!Object.hasOwn(COMMANDS, command)) throw new Exit(1, `there is no command named "${command}".\n${USAGE}`);
  const { script, named } = COMMANDS[command];
  const file = path.join(pkg, "scripts", script);
  if (!fs.existsSync(file)) throw new Exit(1, `the ${command} command isn't available in this copy of Metastack: ${file} doesn't exist.`);
  return spawn(file, named ? [command, ...rest] : rest);
}

/** @param {string} script @param {string[]} args */
function runScript(script, args) {
  const r = spawnSync(process.execPath, [script, ...args], { stdio: "inherit" });
  if (r.error) throw new Exit(1, `${script} couldn't start: ${r.error.message}`);
  // A script stopped by a signal has no exit code of its own.
  return r.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = await run(process.argv.slice(2), { pkg: path.dirname(path.dirname(fileURLToPath(import.meta.url))) });
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    console.error(`metastack: ${e.message}`);
    process.exitCode = e.code;
  }
}
