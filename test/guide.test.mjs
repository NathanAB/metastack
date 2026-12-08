// The workflow guide as a maintainer and an agent read it: which user-only
// skills it lists, which joins between packs it states, the UI rules, and
// that it follows from the Manifest alone.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { selectSkills, validateCatalog } from "../skills/metastack/scripts/skills.mjs";
import { PACKAGE, TESTED_PACKAGE, WORKFLOW, answers, sandbox } from "./helpers.mjs";

const CATALOG = JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8"));
const CHOSEN = CATALOG.sources.flatMap((/** @type {any} */ e) => e.skills);
const NAMES = new Set(CATALOG.sources.flatMap((/** @type {any} */ e) => [...e.skills, ...e.excluded]).map((/** @type {any} */ s) => s.name));
const USER_ONLY = CHOSEN.filter((/** @type {any} */ s) => s.userOnly).map((/** @type {any} */ s) => s.name);
const NO_UI = { language: "typescript", runtime: "node", packageManager: "npm", ui: null, database: null };

/** @param {import("node:test").TestContext} t @param {object} a */
function guide(t, a) {
  const sb = sandbox(t);
  const r = sb.bootstrap(a);
  assert.equal(r.status, 0, r.output);
  return { sb, text: sb.read(WORKFLOW).toString() };
}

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

test("the guide lists exactly the user-only skills installed, each with when to suggest it", (t) => {
  const { text } = guide(t, answers());
  assert.deepEqual(listed(text).sort(), [...USER_ONLY].sort());
  for (const s of CHOSEN.filter((/** @type {any} */ s) => s.userOnly)) assert.ok(text.includes(`- \`/${s.name}\`: ${s.suggest}`), s.name);
});

test("a user-only skill the maintainer dropped is not listed, and no join names a skill that isn't installed", (t) => {
  const a = { ...answers(), skills: { drop: ["retro", "diagnosing-bugs", "frontend-design"] } };
  const { text } = guide(t, a);
  assert.deepEqual(listed(text).sort(), USER_ONLY.filter((n) => n !== "retro").sort());
  for (const n of ["retro", "diagnosing-bugs", "frontend-design"]) assert.ok(!named(text).includes(n), `${n} is named`);
});

test("dropping any skill the guide names removes every mention of it and keeps every rule that doesn't need it", (t) => {
  const full = guide(t, answers()).text;
  const bullets = (/** @type {string} */ text) => text.split("\n").filter((l) => /^(- |\d\. )/.test(l));
  const mentions = [...new Set(named(full)), "poteto-mode"];
  for (const name of mentions) {
    const { text } = guide(t, { ...answers(), skills: { drop: [name] } });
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

test("with the planning skills dropped, the Plan step points to no skill", (t) => {
  const { text } = guide(t, { ...answers(), skills: { drop: ["grill-with-docs", "to-spec", "to-tickets"] } });
  const plan = text.split("\n").find((l) => l.startsWith("1. **Plan**"));
  assert.ok(plan);
  assert.doesNotMatch(plan, /maintainer can start|grill/i);
});

test("every skill the guide names is installed in this repository", (t) => {
  for (const pkg of [TESTED_PACKAGE, NO_UI]) {
    const { text } = guide(t, answers({ packages: { ".": pkg } }));
    const installed = new Set(selectSkills(validateCatalog(CATALOG), answers({ packages: { ".": pkg } }).traits, undefined));
    for (const n of named(text)) assert.ok(installed.has(n), `${n} is named but not installed (ui: ${!!pkg.ui})`);
  }
});

test("an Update lists the user-only skills from the skill choice the Manifest records", (t) => {
  const { sb } = guide(t, answers());
  const m = sb.manifest();
  m.skills = { folders: "committed", agents: ["claude-code"], choice: { packs: [], add: [], drop: ["triage"] }, installed: [] };
  sb.write(".metastack/manifest.json", JSON.stringify(m, null, 2) + "\n");
  sb.commitAll();
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(listed(sb.read(WORKFLOW).toString()).sort(), USER_ONLY.filter((n) => n !== "triage").sort());
});

test("the guide states the handoff, poteto mode, one rule per known conflict, ceremony by risk and the design rules", (t) => {
  const { text } = guide(t, answers());
  for (const [rule, re] of /** @type {[string, RegExp][]} */ ([
    ["planning hands off to building", /hands off to building/i],
    ["building starts in poteto mode", /building starts in poteto mode/i],
    ["one approval stop at the ticket breakdown", /stop once[^\n]*breakdown/i],
    ["outcome-only specs and tickets", /specs and tickets say what, not how/i],
    ["one pull request format", /one pull request format/i],
    ["shared components and tokens over a design skill's taste", /\*\*Design\.\*\*[^\n]*existing components and tokens win over a design skill's own taste/i],
    ["small change inline with its checks", /small and bounded[^\n]*inline[^\n]*checks/i],
    ["critical changes skip nothing", /money, secrets, access control[^\n]*can't be undone in production[^\n]*skips nothing/i],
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

test("with the Closed Design System on, its section alone states the taste rule; off, the Design rule promises no design system", (t) => {
  const on = guide(t, { ...answers(), modules: ["design-system"], commands: { "design-system": "node scripts/design-check.mjs" } }).text;
  assert.equal(on.match(/own taste/g)?.length, 1, "the taste rule is stated more than once");
  assert.doesNotMatch(on, /^- \*\*Design\.\*\*/m);
  const off = guide(t, answers()).text;
  assert.match(off, /^- \*\*Design\.\*\*/m);
  assert.doesNotMatch(off, /design system/i);
});

test("a repository with a UI gets the screenshot rules; one without gets none", (t) => {
  const ui = guide(t, answers()).text;
  const plain = guide(t, answers({ packages: { ".": NO_UI } })).text;
  assert.match(ui, /^## Screenshots of a change someone can see$/m);
  assert.match(ui, /look at each screenshot yourself[^\n]*pull request description/i);
  assert.doesNotMatch(plain, /screenshot/i);
});

test("two repositories with the same Manifest choices get byte-identical guides that state the recorded preferences", (t) => {
  const a = { ...answers({ choices: { "commit-approval": "agent", "merge-approval": "maintainer" } }), skills: { drop: ["wayfinder"] } };
  const one = guide(t, a);
  const two = guide(t, structuredClone(a));
  assert.deepEqual(one.sb.read(WORKFLOW), two.sb.read(WORKFLOW));
  const choices = JSON.parse(fs.readFileSync(path.join(PACKAGE, "modules", "core", "choices.json"), "utf8"));
  assert.ok(one.text.includes(choices["commit-approval"].values.agent));
  assert.ok(one.text.includes(choices["merge-approval"].values.maintainer));
});

test("Metastack ships no Harness hook: no Managed File lives in a Harness's own folder", () => {
  const harness = /^\.(claude|codex|cursor|agents|github\/copilot|gemini|opencode)\//;
  for (const m of fs.readdirSync(path.join(PACKAGE, "modules"))) {
    const root = path.join(PACKAGE, "modules", m, "files");
    if (!fs.existsSync(root)) continue;
    for (const rel of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
      assert.doesNotMatch(rel.split(path.sep).join("/"), harness, `${m} ships ${rel}`);
    }
  }
});
