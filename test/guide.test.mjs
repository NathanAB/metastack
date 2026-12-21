// The machine's one workflow guide as a maintainer and an agent read it: which
// user-only skills it lists, which joins between packs it states, that it
// holds for any repository on the machine, and that it follows from the
// machine's choices and skills alone.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { choiceDefs, machineGuide, machineSkills, renderGuide, resolveChoices } from "../skills/metastack/scripts/guide.mjs";
import { writeMachineRecord } from "../skills/metastack/scripts/layout.mjs";
import { selectSkills, validateCatalog } from "../skills/metastack/scripts/skills.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

const CATALOG = JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8"));
const CHOSEN = CATALOG.sources.flatMap((/** @type {any} */ e) => e.skills);
const NAMES = new Set(CATALOG.sources.flatMap((/** @type {any} */ e) => [...e.skills, ...e.excluded]).map((/** @type {any} */ s) => s.name));
const USER_ONLY = CHOSEN.filter((/** @type {any} */ s) => s.userOnly).map((/** @type {any} */ s) => s.name);
/** The skills a machine gets when the maintainer changes nothing. */
const RECOMMENDED = selectSkills(validateCatalog(CATALOG), undefined);
const DEFAULTS = resolveChoices(choiceDefs(PACKAGE), {}, {}).choices;
/** The opt-in modules with a section in the guide. */
const SECTIONS = fs.readdirSync(path.join(PACKAGE, "modules")).filter((m) => m !== "core" && fs.existsSync(path.join(PACKAGE, "modules", m, "workflow.md")));
/** The length of the guide 0.1.0 wrote into a repository with a UI and the recommended skills, before any module's section. */
const LENGTH_BEFORE = 8066;

/** @param {{ drop?: string[], choices?: Record<string, string> }} [o] */
const guide = ({ drop = [], choices = DEFAULTS } = {}) => renderGuide({ pkg: PACKAGE, choices, skills: RECOMMENDED.filter((n) => !drop.includes(n)) });

/** The `/name` commands under the user-only heading. */
const listed = (/** @type {string} */ text) => {
  const at = text.indexOf("## Skills only the maintainer can start");
  assert.notEqual(at, -1, "the guide has no user-only section");
  const section = text.slice(at).split(/\n## /)[0];
  return [...section.matchAll(/^- `\/([a-z0-9-]+)`: \S/gm)].map((m) => m[1]);
};

/** Every Catalog skill name the guide mentions in backticks, as `name` or `/name`. */
const named = (/** @type {string} */ text) => [...text.matchAll(/`\/?([a-z0-9-]+)`/g)].map((m) => m[1]).filter((n) => NAMES.has(n));

test("the Catalog marks the ten mattpocock skills a person must start, each with when to suggest it", () => {
  assert.deepEqual(USER_ONLY.sort(), [
    "ask-matt", "grill-with-docs", "improve-codebase-architecture", "retro", "setup-matt-pocock-skills",
    "to-questionnaire", "to-spec", "to-tickets", "triage", "wayfinder",
  ]);
  for (const s of CHOSEN.filter((/** @type {any} */ s) => s.userOnly)) assert.ok(s.suggest?.trim(), `${s.name} has no suggest`);
});

test("the guide lists exactly the user-only skills installed, each with when to suggest it", () => {
  const text = guide();
  assert.deepEqual(listed(text).sort(), [...USER_ONLY].sort());
  for (const s of CHOSEN.filter((/** @type {any} */ s) => s.userOnly)) assert.ok(text.includes(`- \`/${s.name}\`: ${s.suggest}`), s.name);
  assert.match(renderGuide({ pkg: PACKAGE, choices: DEFAULTS, skills: [] }), /maintainer can start\n\n[^\n]+\n\nNone is installed on this machine\.\n\n## /);
});

test("a user-only skill the maintainer dropped is not listed, and no join names a skill that isn't installed", () => {
  const text = guide({ drop: ["retro", "diagnosing-bugs", "frontend-design"] });
  assert.deepEqual(listed(text).sort(), USER_ONLY.filter((/** @type {string} */ n) => n !== "retro").sort());
  for (const n of ["retro", "diagnosing-bugs", "frontend-design"]) assert.ok(!named(text).includes(n), `${n} is named`);
});

test("dropping any skill the guide names removes every mention of it and keeps every rule that doesn't need it", () => {
  const full = guide();
  const bullets = (/** @type {string} */ text) => text.split("\n").filter((l) => /^(- |\d\. )/.test(l));
  const mentions = [...new Set(named(full)), "poteto-mode"];
  assert.ok(mentions.length > 15, "the guide names too few skills for this to check anything");
  for (const name of mentions) {
    const text = guide({ drop: [name] });
    assert.ok(!named(text).includes(name), `${name} is still named`);
    if (name === "poteto-mode") assert.doesNotMatch(text, /poteto/i, "poteto mode is still named");
    // A rule that never named this skill is still there, word for word.
    for (const b of bullets(full)) {
      if (b.includes(`\`${name}\``) || b.includes(`\`/${name}\``) || (name === "poteto-mode" && /poteto/i.test(b))) continue;
      if (/^\d\. \*\*Plan\*\*/.test(b) && USER_ONLY.includes(name)) continue;
      assert.ok(text.includes(b), `dropping ${name} lost: ${b}`);
    }
  }
});

test("with the planning skills dropped, the Plan step points to no skill", () => {
  const plan = guide({ drop: ["grill-with-docs", "to-spec", "to-tickets"] }).split("\n").find((l) => l.startsWith("1. **Plan**"));
  assert.ok(plan);
  assert.doesNotMatch(plan, /maintainer can start|grill/i);
});

test("every skill the guide names is installed on the machine, with the recommended skills and with none", () => {
  for (const skills of [RECOMMENDED, []]) {
    for (const n of named(renderGuide({ pkg: PACKAGE, choices: DEFAULTS, skills }))) assert.ok(skills.includes(n), `${n} is named but not installed (${skills.length} skills)`);
  }
});

test("the guide states the handoff, poteto mode, one rule per known conflict, ceremony by risk and the design rules", () => {
  const text = guide();
  for (const [rule, re] of /** @type {[string, RegExp][]} */ ([
    ["planning hands off to building", /hands off to building/i],
    ["building starts in poteto mode", /building starts in poteto mode/i],
    ["one approval stop at the ticket breakdown", /stop once[^\n]*breakdown/i],
    ["outcome-only specs and tickets", /specs and tickets say what, not how/i],
    ["one pull request format", /one pull request format/i],
    ["shared components and tokens over a design skill's taste", /\*\*Design\.\*\*[^\n]*existing components and tokens win over a design skill's own taste/i],
    ["small change inline with its checks", /small and bounded[^\n]*inline[^\n]*checks/i],
    ["critical changes skip nothing", /money, secrets, access control[^\n]*can't be undone in production[^\n]*skips nothing/i],
    ["start from the up-to-date default branch", /fetch the default branch from `origin`[^\n]*rebase[^\n]*before opening a pull request/i],
    ["off the shelf first", /off the shelf first/i],
    ["each fact written once", /each fact written once/i],
    ["What others do in every ADR", /every ADR[^\n]*"What others do"/i],
    ["focused checks, then the full gate once", /focused checks during the work[^\n]*full quality gate once at the end/i],
    ["retro then correct", /`retro`[^\n]*`correct`/],
    ["retro then reflect", /`retro`[^\n]*`reflect`/],
    ["diagnosing-bugs and the bug playbook", /bug playbook[^\n]*`diagnosing-bugs`/],
    ["writing-for-agents against technical-writing", /`writing-for-agents`[^\n]*`technical-writing`/],
    ["unslop as the last pass", /`unslop` is the last pass/],
    ["domain-modeling and principle-model-the-domain", /`domain-modeling`[^\n]*`principle-model-the-domain`/],
  ])) assert.match(text, re, rule);
});

test("the guide opens by saying it holds for every repository on the machine, and that a repository's own AGENTS.md wins", () => {
  const opening = guide().split("\n## ")[0];
  assert.match(opening, /^# Workflow guide\n\n/);
  assert.match(opening, /every repository on this machine/);
  assert.match(opening, /repository's own `AGENTS\.md` adds to it, and wins where the two disagree/);
  assert.match(opening, /`\.metastack\/manifest\.json`, which lists the options turned on there/);
  assert.ok(opening.split("\n").filter(Boolean).length <= 4, "the opening is longer than a heading and three lines");
  // It is no longer one repository's file, managed there: nothing may say "this repository" or tell the reader to edit a file here.
  assert.doesNotMatch(guide(), /this repository|Metastack manages this file|docs\/agents\/workflow\.md/);
});

test("the approvals come from the machine's choices, at their defaults unless chosen, and a repository's AGENTS.md may differ", () => {
  const defs = choiceDefs(PACKAGE);
  assert.deepEqual(DEFAULTS, { "commit-approval": "agent", "merge-approval": "maintainer" });
  const section = (/** @type {string} */ text) => text.slice(text.indexOf("## Who approves what")).split(/\n## /)[0];
  assert.equal(
    section(guide()),
    `## Who approves what\n\n- **Commits.** ${defs["commit-approval"].values.agent}\n- **Merges.** ${defs["merge-approval"].values.maintainer}\n\nA repository's \`AGENTS.md\` may set a different rule there.\n`,
  );
  const chosen = resolveChoices(defs, { "commit-approval": "maintainer" }, { "merge-approval": "agent" }).choices;
  assert.ok(section(guide({ choices: chosen })).includes(`- **Commits.** ${defs["commit-approval"].values.maintainer}\n- **Merges.** ${defs["merge-approval"].values.agent}\n`));
});

test("a choice the guide doesn't have, or a value it doesn't offer, is refused when given and dropped with a note when recorded", () => {
  const defs = choiceDefs(PACKAGE);
  assert.throws(() => resolveChoices(defs, {}, { "visual-restraint": "on" }), /there is no choice named "visual-restraint"; the choices are commit-approval, merge-approval/);
  assert.throws(() => resolveChoices(defs, {}, { "merge-approval": "nobody" }), /"merge-approval" has no value "nobody"; it offers maintainer, agent/);
  const r = resolveChoices(defs, { "visual-restraint": "on", "commit-approval": "everyone", "merge-approval": "agent" }, {});
  assert.deepEqual(r.choices, { "commit-approval": "agent", "merge-approval": "agent" });
  assert.equal(r.notes.length, 2);
  assert.match(r.notes.join("\n"), /Dropped the recorded choice "visual-restraint"/);
  assert.match(r.notes.join("\n"), /"commit-approval" was "everyone"[^\n]*now "agent", the default/);
});

test("the screenshot rules are always there, worded for a repository with a UI", () => {
  for (const skills of [RECOMMENDED, []]) {
    const text = renderGuide({ pkg: PACKAGE, choices: DEFAULTS, skills });
    assert.match(text, /^## Screenshots of a change someone can see\n\nIn a repository with a UI, a change to what a person sees/m);
    assert.match(text, /look at each screenshot yourself[^\n]*pull request description/i);
  }
});

test("every option's section is in the guide, whatever a repository turned on", () => {
  assert.deepEqual(SECTIONS.sort(), ["design-system", "secret-safety", "worktree"]);
  const text = guide();
  for (const m of SECTIONS) {
    const heading = fs.readFileSync(path.join(PACKAGE, "modules", m, "workflow.md"), "utf8").split("\n")[0];
    assert.match(heading, /^## \S/, `${m}'s section doesn't start with a heading`);
    assert.equal(text.split("\n").filter((l) => l === heading).length, 1, `${m}'s section is in the guide ${heading}`);
  }
  assert.doesNotMatch(text, /\{\{metastack:/);
});

for (const m of ["design-system", "secret-safety", "worktree"]) {
  test(`the ${m} section opens by saying it applies where the repository's manifest lists it`, () => {
    const [heading, blank, first] = fs.readFileSync(path.join(PACKAGE, "modules", m, "workflow.md"), "utf8").split("\n");
    assert.match(heading, /^## /);
    assert.equal(blank, "");
    assert.equal(first, `This applies in a repository whose \`.metastack/manifest.json\` lists \`${m}\`.`);
  });
}

test("the design system section and the Design rule both stand, since the guide can't know which repository it is read in", () => {
  const text = guide();
  assert.match(text, /^- \*\*Design\.\*\*/m);
  assert.match(text, /^The closed design system wins over any design skill's own taste/m);
  assert.match(text, /repository's `AGENTS\.md` says whether the visual-restraint rules are on/);
  assert.match(text, /`shadcn`'s skill runs `npx shadcn@latest`/);
  assert.doesNotMatch(guide({ drop: ["shadcn"] }), /shadcn/);
});

test("the guide is no longer than the one 0.1.0 wrote into each repository, apart from the options' sections", () => {
  const sections = SECTIONS.map((m) => fs.readFileSync(path.join(PACKAGE, "modules", m, "workflow.md"), "utf8").replace("{{metastack:shadcn-pin}}", "").trimEnd().length + 2).reduce((a, b) => a + b, 0);
  const own = guide().length - sections;
  assert.ok(own <= LENGTH_BEFORE, `the guide's own text is ${own} characters, over ${LENGTH_BEFORE}: every repository pays for it in context`);
});

test("a marker the guide can't fill is an error that names it", (t) => {
  const pkg = path.join(sandboxRoot(t).root, "metastack");
  fs.cpSync(PACKAGE, pkg, { recursive: true });
  fs.appendFileSync(path.join(pkg, "modules", "secret-safety", "workflow.md"), "\n{{metastack:visual-restraint}}\n");
  assert.throws(() => renderGuide({ pkg, choices: DEFAULTS, skills: [] }), (/** @type {any} */ e) => e.code === 1 && /names "visual-restraint", which is neither/.test(e.message));
});

test("the same Machine Record gives the same bytes, and the guide's skills are the ones the record's choice selects", (t) => {
  const { env } = sandboxRoot(t);
  const fresh = machineGuide({ pkg: PACKAGE, env, choices: DEFAULTS });
  assert.equal(fresh, guide(), "a machine with no record doesn't get the recommended skills");

  writeMachineRecord({ choices: DEFAULTS, skills: { choice: { packs: [], add: [], drop: ["triage", "poteto-mode"] }, installed: [] } }, env);
  assert.deepEqual(machineSkills(PACKAGE, env), RECOMMENDED.filter((n) => !["triage", "poteto-mode"].includes(n)));
  const one = machineGuide({ pkg: PACKAGE, env, choices: DEFAULTS });
  assert.equal(machineGuide({ pkg: PACKAGE, env, choices: structuredClone(DEFAULTS) }), one);
  assert.deepEqual(listed(one).sort(), USER_ONLY.filter((/** @type {string} */ n) => n !== "triage").sort());
  assert.doesNotMatch(one, /poteto/i);
});
