#!/usr/bin/env node
// The Update a maintainer or a script runs with no agent: it fetches the
// newest Metastack into the machine's own copy, then runs the Machine Setup
// from that copy in a new process, since the code on disk has changed. The
// Machine Setup does all the file work; this runs the two in order and says
// what changed. No repository is involved, so there is nothing to commit.
//
//   node <metastack folder>/scripts/update.mjs [--local]
//
// --local skips the fetch and sets the machine up again from this copy. It is
// how a development checkout of Metastack is tried out on a machine.
//
// Exit codes: 0 done or already up to date, 1 error.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Exit, machinePaths, readMachineRecord, samePath } from "./layout.mjs";
import { ownPackage, readChangelog } from "./machine.mjs";

/** @typedef {{ status: number, output: string }} Ran */

/**
 * @param {{
 *   env: NodeJS.ProcessEnv, pkg: string, local: boolean, log: (line: string) => void,
 *   fetch: () => Ran, setup: () => Ran,
 * }} o `pkg` is the folder of the copy of Metastack that runs this; `fetch` brings the newest Metastack
 *   into the machine's copy; `setup` runs the Machine Setup from `pkg` as it is on disk after the fetch.
 * @returns {number} the exit code
 */
export function update({ env, pkg, local, log, fetch, setup }) {
  try {
    const paths = machinePaths(env);
    const before = readMachineRecord(env)?.revision;
    if (!before) throw new Exit(1, `Metastack isn't set up on this machine yet, so there is nothing to update. Set it up with node ${path.join(pkg, "scripts", "machine.mjs")} setup.`);
    if (!local) {
      if (!samePath(pkg, paths.pkg)) {
        throw new Exit(1, `this copy of Metastack, in ${pkg}, isn't the one installed for this machine, which is in ${paths.pkg}. Run metastack update to move that one, or pass --local to set the machine up again from this copy.`);
      }
      const fetched = fetch();
      if (fetched.status !== 0) throw new Exit(1, `fetching the newest Metastack failed, so nothing was changed:\n${fetched.output.trim()}`);
    }

    const ran = setup();
    if (ran.output.trim()) log(ran.output.trimEnd());
    if (ran.status !== 0) throw new Exit(1, `setting the machine up from ${local ? "this copy" : "the fetched copy"} failed (exit ${ran.status}), shown above. Settle what it names, then run metastack setup.`);

    const after = readMachineRecord(env)?.revision;
    if (after === before) {
      log(`Metastack is up to date: revision ${after}.`);
      return 0;
    }
    const sections = readChangelog(pkg);
    const recorded = sections.findIndex((s) => s.revision === before);
    log(`\nWhat changed since ${before}:\n\n${(recorded === -1 ? sections : sections.slice(0, recorded)).map((s) => s.text).join("\n\n")}\n`);
    log(`Metastack moved from ${before} to ${after}.`);
    return 0;
  } catch (e) {
    if (!(e instanceof Exit)) throw e;
    log(`metastack: ${e.message}`);
    return e.code;
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== "--local")) throw new Exit(1, "usage: update.mjs [--local]");
  const pkg = ownPackage();
  const cli = JSON.parse(fs.readFileSync(path.join(pkg, "catalog.json"), "utf8")).cli;
  // DO_NOT_TRACK: the skills CLI otherwise reports the source and skill name to skills.sh.
  const env = { ...process.env, CI: "1", DO_NOT_TRACK: "1" };
  const ran = (/** @type {import("node:child_process").SpawnSyncReturns<string>} */ r) => ({ status: r.status ?? 1, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error ? r.error.message : "") });
  return update({
    env: process.env,
    pkg,
    local: args.includes("--local"),
    log: (line) => console.log(line),
    fetch: () => {
      // A download prints nothing while it runs, and a silent command gets stopped partway.
      process.stderr.write("metastack: fetching the newest Metastack with the skills CLI. This can take a minute with no output; let it finish.\n");
      return ran(spawnSync("npx", ["-y", cli, "update", "metastack", "-g", "-y"], { cwd: machinePaths().home, env, encoding: "utf8" }));
    },
    setup: () => ran(spawnSync(process.execPath, [path.join(pkg, "scripts", "machine.mjs"), "setup"], { env: process.env, encoding: "utf8" })),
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
