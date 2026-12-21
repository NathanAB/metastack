// The one workflow guide of a machine: core's workflow.md with each
// `{{metastack:<name>}}` replaced. A name is a block (the Plan and Build steps
// and the joins between packs from modules/core/routing.json, each naming only
// installed skills; the user-only skills installed; the section of every
// opt-in module) or a machine-wide choice from modules/core/choices.json. The
// guide is in every Harness's context in every repository, bootstrapped or
// not, so nothing in it depends on one repository. Same choices and skills,
// same bytes.

import fs from "node:fs";
import path from "node:path";
import { Exit, readMachineRecord } from "./layout.mjs";
import { recordedChoice, selectSkills, validateCatalog } from "./skills.mjs";

/**
 * @typedef {{ needs: string[], text: string }} Rule   text that renders only when every skill it needs is installed
 * @typedef {Record<string, { question: string, default: string, values: Record<string, string> }>} ChoiceDefs
 */

const CORE = "core";

/** @param {string} pkg @returns {ChoiceDefs} the machine-wide choices the guide states */
export function choiceDefs(pkg) {
  return JSON.parse(fs.readFileSync(path.join(pkg, "modules", CORE, "choices.json"), "utf8"));
}

/**
 * The recorded choices, overlaid by the ones given now, with every missing
 * choice at its default. A bad given choice is an error. A recorded choice
 * this revision retired is dropped, and a recorded value it no longer offers
 * falls back to the default, each with a note for the output.
 * @param {ChoiceDefs} defs @param {Record<string, string>} recorded @param {Record<string, string>} given
 */
export function resolveChoices(defs, recorded, given) {
  for (const [name, value] of Object.entries(given)) {
    if (!Object.hasOwn(defs, name)) throw new Exit(1, `there is no choice named "${name}"; the choices are ${Object.keys(defs).join(", ")}.`);
    if (!Object.hasOwn(defs[name].values, value)) throw new Exit(1, `the choice "${name}" has no value "${value}"; it offers ${Object.keys(defs[name].values).join(", ")}.`);
  }
  /** @type {string[]} */
  const notes = [];
  /** @type {Record<string, string>} */
  const kept = {};
  for (const [name, value] of Object.entries(recorded)) {
    if (!Object.hasOwn(defs, name)) notes.push(`Dropped the recorded choice "${name}": this Metastack revision no longer has it.`);
    else if (!Object.hasOwn(defs[name].values, value)) notes.push(`The recorded choice "${name}" was "${value}", which this revision no longer offers; it is now "${defs[name].default}", the default.`);
    else kept[name] = value;
  }
  const merged = { ...kept, ...given };
  return { choices: Object.fromEntries(Object.entries(defs).map(([name, def]) => [name, merged[name] ?? def.default])), notes };
}

/** @param {string} pkg */
const readCatalog = (pkg) => validateCatalog(JSON.parse(fs.readFileSync(path.join(pkg, "catalog.json"), "utf8")));

/**
 * The skills this machine gets, by name: the one place the guide asks
 * skills.mjs, which decides it from the choice the Machine Record keeps.
 * @param {string} pkg @param {NodeJS.ProcessEnv} [env] @returns {string[]}
 */
export function machineSkills(pkg, env = process.env) {
  const catalog = readCatalog(pkg);
  return selectSkills(catalog, recordedChoice(catalog, readMachineRecord(env)?.skills?.choice).choice);
}

/** The section of every opt-in module that has one, in the order of their names, each ending in a blank line. */
function moduleSections(/** @type {string} */ pkg) {
  const modules = path.join(pkg, "modules");
  return fs
    .readdirSync(modules)
    .sort()
    .map((m) => path.join(modules, m, "workflow.md"))
    .filter((file) => path.basename(path.dirname(file)) !== CORE && fs.existsSync(file))
    .map((file) => fs.readFileSync(file, "utf8").trimEnd() + "\n\n")
    .join("");
}

/**
 * The text for each block marker of the guide.
 * @param {{ pkg: string, skills: Iterable<string> }} args `skills` names the skills installed on the machine
 * @returns {Record<string, string>}
 */
function guideBlocks({ pkg, skills }) {
  const names = new Set(skills);
  const catalog = readCatalog(pkg);
  const userOnly = catalog.sources
    .flatMap((e) => e.skills)
    .filter((s) => s.userOnly && names.has(s.name))
    .map((s) => `- \`/${s.name}\`: ${s.suggest}\n`);
  /** @type {{ steps: Record<string, Rule[]>, joins: Rule[] }} */
  const routing = JSON.parse(fs.readFileSync(path.join(pkg, "modules", CORE, "routing.json"), "utf8"));
  const fits = (/** @type {Rule} */ r) => r.needs.every((n) => names.has(n));
  // Each step: its first variant whose skills are all installed; the last needs none.
  const steps = Object.fromEntries(Object.entries(routing.steps).map(([step, variants]) => [step, variants.find(fits)?.text ?? ""]));
  return {
    ...steps,
    "user-only-skills": (userOnly.length > 0 ? userOnly.join("") : "None is installed on this machine.\n") + "\n",
    joins: routing.joins.filter(fits).map((j) => `- ${j.text}\n`).join("") + "\n",
    sections: moduleSections(pkg),
    // The design system section's note on the shadcn skill, only where that skill is installed.
    "shadcn-pin": names.has("shadcn")
      ? "\n\n`shadcn`'s skill runs `npx shadcn@latest`, which is not pinned to the version the repository uses. Run the version in `package.json` instead: `bunx shadcn@<version> add <component>` with Bun, `npx shadcn@<version> add <component>` with npm."
      : "",
  };
}

/**
 * The machine's workflow guide. A block on a line of its own replaces that
 * line and the blank line after it. Every other marker is replaced in a second
 * pass, which also reaches a marker inside a module's section.
 * @param {{ pkg: string, choices: Record<string, string>, skills: Iterable<string> }} args `choices` as resolveChoices returns them
 * @returns {string}
 */
export function renderGuide({ pkg, choices, skills }) {
  const defs = choiceDefs(pkg);
  const blocks = guideBlocks({ pkg, skills });
  const template = fs.readFileSync(path.join(pkg, "modules", CORE, "workflow.md"), "utf8");
  const text = template.replace(/^\{\{metastack:([^}]*)\}\}\n\n/gm, (line, name) => (Object.hasOwn(blocks, name) ? blocks[name] : line));
  return text.replace(/\{\{metastack:([^}]*)\}\}/g, (_, name) => {
    if (Object.hasOwn(blocks, name)) return blocks[name];
    if (!Object.hasOwn(defs, name)) throw new Exit(1, `the workflow guide names "${name}", which is neither one of its parts nor a choice in modules/${CORE}/choices.json.`);
    return defs[name].values[choices[name]];
  });
}

/**
 * The workflow guide of this machine: these choices, and the skills its Machine Record gives it.
 * @param {{ pkg: string, env?: NodeJS.ProcessEnv, choices: Record<string, string> }} args
 */
export const machineGuide = ({ pkg, env = process.env, choices }) => renderGuide({ pkg, choices, skills: machineSkills(pkg, env) });
