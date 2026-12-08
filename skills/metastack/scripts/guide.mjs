// The parts of the workflow guide that follow from the Manifest beyond its
// choices: the Plan and Build steps and the joins between packs, each naming
// only installed skills (modules/core/routing.json), the user-only skills
// installed, and the screenshot rules for a repository with a UI. Each is the
// text that replaces one `{{metastack:<block>}}` of core's WORKFLOW.md. Same
// Manifest, same text.

import fs from "node:fs";
import path from "node:path";
import { TRAITS, recordedChoice, selectSkills, validateCatalog } from "./skills.mjs";

/**
 * @typedef {import("./skills.mjs").Catalog} Catalog
 * @typedef {{ packs?: string[], add?: string[], drop?: string[] }} SkillChoice
 * @typedef {{ needs: string[], without?: string[], text: string }} Rule   text that renders only when every skill it needs is installed and no module it is `without` is enabled (that module's own section says it)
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
 * @param {{ pkg: string, traits: any, modules?: string[], skills: { given?: SkillChoice, recorded?: unknown } }} args
 * @returns {Record<string, string>}
 */
export function guideBlocks({ pkg, traits, modules = [], skills }) {
  const { catalog, names } = installedSkills(pkg, traits, skills);
  const core = path.join(pkg, "modules", "core");
  const userOnly = catalog.sources
    .flatMap((e) => e.skills)
    .filter((s) => s.userOnly && names.has(s.name))
    .map((s) => `- \`/${s.name}\`: ${s.suggest}\n`);
  /** @type {{ steps: Record<string, Rule[]>, joins: Rule[] }} */
  const routing = JSON.parse(fs.readFileSync(path.join(core, "routing.json"), "utf8"));
  const fits = (/** @type {Rule} */ r) => r.needs.every((n) => names.has(n)) && !(r.without ?? []).some((m) => modules.includes(m));
  // Each step: its first variant whose skills are all installed; the last needs none.
  const steps = Object.fromEntries(Object.entries(routing.steps).map(([step, variants]) => [step, variants.find(fits)?.text ?? ""]));
  return {
    ...steps,
    "user-only-skills": (userOnly.length > 0 ? userOnly.join("") : "None is installed in this repository.\n") + "\n",
    joins: routing.joins.filter(fits).map((j) => `- ${j.text}\n`).join("") + "\n",
    ui: TRAITS.ui.holds(traits) ? fs.readFileSync(path.join(core, "ui.md"), "utf8").trimEnd() + "\n\n" : "",
    // The design system section's note on the shadcn skill, only where that skill is installed.
    "shadcn-pin": names.has("shadcn")
      ? "\n\n`shadcn`'s skill runs `npx shadcn@latest`, which is not pinned to the version the repository uses. Run the version in `package.json` instead, through the repository's package runner: `bunx shadcn@<version> add <component>` with Bun, `npx shadcn@<version> add <component>` with npm."
      : "",
  };
}
