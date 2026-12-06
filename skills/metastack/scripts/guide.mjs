// The parts of the workflow guide that follow from the Manifest beyond its
// choices: the user-only skills installed, the joins between packs whose
// skills are all installed, and the screenshot rules for a repository with a
// UI. Each is the text that replaces one `{{metastack:<block>}}` line of core's
// WORKFLOW.md. Same Manifest, same text.

import fs from "node:fs";
import path from "node:path";
import { TRAITS, recordedChoice, selectSkills, validateCatalog } from "./skills.mjs";

/**
 * @typedef {import("./skills.mjs").Catalog} Catalog
 * @typedef {{ packs?: string[], add?: string[], drop?: string[] }} SkillChoice
 * @typedef {{ needs: string[], text: string }} Join
 */

/**
 * The skills this repository gets from the Catalog: from the answers' choice on
 * a bootstrap, else from the choice the Manifest recorded.
 * @param {string} pkg @param {any} traits @param {{ given?: SkillChoice, recorded?: unknown }} choice
 */
export function installedSkills(pkg, traits, { given, recorded }) {
  const c = validateCatalog(JSON.parse(fs.readFileSync(path.join(pkg, "catalog.json"), "utf8")));
  const choice = given ?? recordedChoice(c, recorded).choice;
  const names = new Set(selectSkills(c, traits, choice));
  return { catalog: c, names };
}

/**
 * The text for each block marker of the guide.
 * @param {{ pkg: string, traits: any, skills: { given?: SkillChoice, recorded?: unknown } }} args
 * @returns {Record<string, string>}
 */
export function guideBlocks({ pkg, traits, skills }) {
  const { catalog, names } = installedSkills(pkg, traits, skills);
  const core = path.join(pkg, "modules", "core");
  const userOnly = catalog.sources
    .flatMap((e) => e.skills)
    .filter((s) => s.userOnly && names.has(s.name))
    .map((s) => `- \`/${s.name}\`: ${s.suggest}\n`);
  /** @type {Join[]} */
  const joins = JSON.parse(fs.readFileSync(path.join(core, "joins.json"), "utf8"));
  return {
    "user-only-skills": (userOnly.length > 0 ? userOnly.join("") : "None is installed in this repository.\n") + "\n",
    joins: joins.filter((j) => j.needs.every((n) => names.has(n))).map((j) => `- ${j.text}\n`).join("") + "\n",
    ui: TRAITS.ui.holds(traits) ? fs.readFileSync(path.join(core, "ui.md"), "utf8").trimEnd() + "\n\n" : "",
  };
}
