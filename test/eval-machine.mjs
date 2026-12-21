// A machine for the eval tests: Metastack really set up on it by this
// checkout's Machine Setup, in a temp folder, with the skills step stood in for
// so nothing is downloaded. Laid out as evals/bootstrap/setup.mjs lays one out.
import fs from "node:fs";
import path from "node:path";
import { machineAt, machineEnv } from "../evals/bootstrap/setup.mjs";
import { machinePaths, readMachineRecord, writeMachineRecord } from "../skills/metastack/scripts/layout.mjs";
import { setup } from "../skills/metastack/scripts/machine.mjs";
import { entryOf, selectSkills, validateCatalog } from "../skills/metastack/scripts/skills.mjs";
import { PACKAGE } from "./helpers.mjs";

export const CATALOG = validateCatalog(JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8")));
/** The skills a machine gets with nothing asked for and nothing dropped. */
export const CHOSEN = selectSkills(CATALOG, null);

/**
 * The skills step's stand-in: every skill the given Catalog chooses, in the
 * machine's own folder, recorded at that Catalog's pin, and linked for each
 * coding agent. Run again with another Catalog, it moves the pins.
 * @param {{ env: NodeJS.ProcessEnv, catalog?: unknown }} args
 */
export function installSkills({ env, catalog: raw }) {
  const catalog = raw ? validateCatalog(raw) : CATALOG;
  const chosen = selectSkills(catalog, null);
  const at = machinePaths(env);
  const folders = [path.join(at.home, ".agents", "skills"), path.join(at.home, ".claude", "skills")];
  for (const name of chosen) {
    fs.mkdirSync(path.join(at.storeSkills, name), { recursive: true });
    fs.writeFileSync(path.join(at.storeSkills, name, "SKILL.md"), `# ${name}\n`);
    for (const folder of folders) {
      fs.mkdirSync(folder, { recursive: true });
      fs.rmSync(path.join(folder, name), { recursive: true, force: true });
      fs.symlinkSync(path.join(at.storeSkills, name), path.join(folder, name), "dir");
    }
  }
  const skills = Object.fromEntries(chosen.map((n) => [n, { source: entryOf(catalog, n).source, commit: entryOf(catalog, n).revision }]));
  fs.writeFileSync(path.join(at.store, "skills-lock.json"), JSON.stringify({ version: 1, skills }, null, 2) + "\n");
  writeMachineRecord({ ...readMachineRecord(env), skills: { choice: { packs: [], add: [], drop: [] }, installed: chosen, sources: skills, links: Object.fromEntries(folders.map((f) => [f, chosen])) } }, env);
  return { lines: [], installed: chosen, setup: [] };
}

/**
 * Sets Metastack up on a machine under `<tmp>/machine`, offline.
 * @param {string} tmp @returns {import("../evals/bootstrap/setup.mjs").Machine}
 */
export function offlineMachine(tmp) {
  const machine = machineAt(path.join(fs.realpathSync(tmp), "machine"));
  fs.mkdirSync(path.join(machine.home, ".claude", "skills"), { recursive: true });
  fs.cpSync(PACKAGE, machine.pkg, { recursive: true });
  fs.symlinkSync("../../.agents/skills/metastack", path.join(machine.home, ".claude", "skills", "metastack"));
  fs.writeFileSync(machine.gitConfig, "");
  setup({ env: { PATH: process.env.PATH, ...machineEnv(machine) }, pkg: machine.pkg, log: () => {}, applySkills: /** @type {any} */ (installSkills) });
  return machine;
}

/**
 * A machine with only its folders, for a test that never reads what is on it.
 * @param {string} tmp @returns {import("../evals/bootstrap/setup.mjs").Machine}
 */
export function emptyMachine(tmp) {
  const machine = machineAt(path.join(fs.realpathSync(tmp), "machine"));
  fs.mkdirSync(path.join(machine.home, ".claude"), { recursive: true });
  fs.mkdirSync(machine.metastackHome, { recursive: true });
  fs.writeFileSync(machine.gitConfig, "");
  return machine;
}
