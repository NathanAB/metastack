// The Closed Design System module through the real Installer: offered only with
// a UI, on by default, declined or turned off leaving nothing, its section and
// optional visual-restraint rules in the workflow guide, and its Guardrail
// Proof on a stack that isn't the Tested Environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, TESTED_PACKAGE, WORKFLOW, answers, sandbox } from "./helpers.mjs";

const MODULE = path.join(PACKAGE, "modules", "design-system");
const DEF = fs.existsSync(path.join(MODULE, "module.json")) ? JSON.parse(fs.readFileSync(path.join(MODULE, "module.json"), "utf8")) : {};
const SECTION_HEADING = /^## UI: the closed design system$/m;
const RESTRAINT = /^\*\*Visual restraint\.\*\*/m;
const NO_UI = { ...TESTED_PACKAGE, ui: null };
const NEXT_UI = { language: "typescript", runtime: "node", packageManager: "pnpm", ui: { framework: "react", bundler: "next", components: null }, database: null };

/** @param {string[]} modules @param {object} [over] @param {Record<string, string>} [commands] */
const withModules = (modules, over, commands = modules.includes("design-system") ? { "design-system": "node scripts/design-check.mjs" } : {}) => ({
  ...answers(over),
  modules,
  commands,
});
const guide = (/** @type {ReturnType<typeof sandbox>} */ sb) => sb.read(WORKFLOW).toString();
const run = (/** @type {ReturnType<typeof sandbox>} */ sb, /** @type {string[]} */ args, input = "") => {
  const r = spawnSync(process.execPath, [path.join(sb.pkg, "scripts", "install.mjs"), ...args], { cwd: sb.repo, env: sb.env, encoding: "utf8", input });
  return { status: r.status, output: r.stdout + r.stderr };
};

test("the Closed Design System is a Guardrail on by default, run by a command, that needs a UI", () => {
  assert.equal(DEF.default, "on");
  assert.deepEqual(DEF.requires, ["ui"]);
  assert.equal(DEF.guardrail.trigger, "command");
  for (const kind of ["hardcoded-color", "inline-style", "one-off-component"]) assert.ok(DEF.guardrail.kinds.includes(kind), kind);
});

test("a repository without a UI is refused the module and gets none of its files", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["design-system"], { packages: { ".": NO_UI } }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /design-system[^\n]*"ui"/);
  assert.equal(sb.exists(MANIFEST), false);
  assert.equal(sb.exists(WORKFLOW), false);
});

test("a monorepo with one UI package among others may turn it on", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["design-system"], { packages: { "apps/web": TESTED_PACKAGE, "packages/db": { ...NO_UI, database: "postgres" } } }));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core", "design-system"]);
});

test("turned on, the workflow guide says the Closed Design System wins over design skills and names each UI skill", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["design-system"]));
  assert.equal(r.status, 0, r.output);
  const text = guide(sb);
  assert.match(text, SECTION_HEADING);
  assert.match(text, /The closed design system wins over any design skill's own taste/);
  const catalog = JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8"));
  for (const entry of catalog.sources.filter((/** @type {any} */ e) => e.pack === "ui")) {
    for (const skill of entry.skills) assert.match(text, new RegExp(`\`${skill.name}\``), skill.name);
  }
  assert.match(text, /npx shadcn@latest/);
  assert.doesNotMatch(text, RESTRAINT);
  assert.doesNotMatch(text, /\{\{metastack:/);
});

test("the visual-restraint rules are added only when the maintainer picks them", (t) => {
  const sb = sandbox(t);
  const choices = { "commit-approval": "maintainer", "merge-approval": "maintainer", "visual-restraint": "on" };
  const r = sb.bootstrap(withModules(["design-system"], { choices }));
  assert.equal(r.status, 0, r.output);
  assert.match(guide(sb), RESTRAINT);
  assert.match(guide(sb), /Each fact is shown once/);
  assert.match(guide(sb), /No decorative chrome/);
  assert.equal(sb.manifest().choices["visual-restraint"], "on");
});

test("declined, or turned off later, the module leaves nothing behind", (t) => {
  const declined = sandbox(t);
  assert.equal(declined.bootstrap(withModules([])).status, 0);
  assert.doesNotMatch(guide(declined), SECTION_HEADING);
  assert.doesNotMatch(guide(declined), /closed design system/i);
  assert.equal("design-system" in (declined.manifest().commands ?? {}), false);

  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["design-system"])).status, 0);
  sb.commitAll("on");
  const off = sb.bootstrap(withModules([]));
  assert.equal(off.status, 0, off.output);
  assert.doesNotMatch(guide(sb), SECTION_HEADING);
  assert.doesNotMatch(guide(sb), /closed design system/i);
  assert.doesNotMatch(guide(sb), RESTRAINT);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core"]);
  assert.equal("design-system" in (m.commands ?? {}), false);
  assert.equal("visual-restraint" in m.choices, false);
  assert.deepEqual(Object.values(m.files).filter((/** @type {any} */ e) => e.module === "design-system"), []);
});

// A fitted check for a stack with no Tested Environment, as an agent might write it.
const FITTED = `import { execFileSync } from "node:child_process"
import fs from "node:fs"
const rules = [
  [/#[0-9a-f]{6}/i, "Hardcoded color: use a theme token from app/globals.css"],
  [/style=\\{/, "Inline style: use className with the theme's tokens"],
  [/<button/, "One-off <button>: use <Button> from @/components/ui/button"],
  [/-\\[\\d+px\\]/, "Arbitrary value: use a step of the theme's scale"],
]
let failed = false
for (const file of execFileSync("git", ["ls-files", "-co", "--exclude-standard", "app"], { encoding: "utf8" }).split("\\n").filter(Boolean)) {
  const text = fs.readFileSync(file, "utf8")
  for (const [pattern, message] of rules) if (pattern.test(text)) { console.error(file + ": " + message); failed = true }
}
process.exit(failed ? 1 : 0)
`;
const PLANTS = [
  ["hardcoded-color", "app/planted-color.tsx", 'export const C = () => <p className="text-[#ff0000]">x</p>\n', "Hardcoded color: use a theme token"],
  ["inline-style", "app/planted-style.tsx", "export const S = () => <p style={{ padding: 4 }}>x</p>\n", "Inline style: use className"],
  ["one-off-component", "app/planted-component.tsx", "export const B = () => <button>x</button>\n", "One-off <button>: use <Button>"],
  ["arbitrary-value", "app/planted-arbitrary.tsx", 'export const A = () => <p className="w-37">x</p>\n'.replace("w-37", "w-[37px]"), "Arbitrary value: use a step"],
];
const designProof = () => ({ guardrail: "design-system", violations: PLANTS.map(([kind, file, planted, fix]) => ({ kind, file, planted, fix })) });

test("on another UI stack, the fitted check is Repo-owned, the setup is Adapted, and it carries the same Proof", (t) => {
  const sb = sandbox(t);
  sb.write("scripts/design-check.mjs", FITTED);
  sb.write("app/page.tsx", 'import { Button } from "@/components/ui/button"\nexport default () => <Button>Go</Button>\n');
  sb.commitAll("next app");
  const r = sb.bootstrap(withModules(["design-system"], { packages: { ".": NEXT_UI }, repoOwned: ["AGENTS.md", "scripts/design-check.mjs"] }));
  assert.equal(r.status, 0, r.output);
  sb.commitAll("bootstrap");
  const m = sb.manifest();
  assert.equal(m.environment, "Adapted Engineering System");
  assert.equal(m.files["scripts/design-check.mjs"].kind, "repo-owned");

  const missing = designProof();
  missing.violations = missing.violations.filter((v) => v.kind !== "one-off-component");
  const refused = run(sb, ["--proof", "-"], JSON.stringify(missing));
  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.output, /one-off-component/);

  const proved = run(sb, ["--proof", "-"], JSON.stringify(designProof()));
  assert.equal(proved.status, 0, proved.output);
  const proof = sb.manifest().proofs["design-system"];
  assert.deepEqual(proof.violations.map((/** @type {any} */ v) => v.kind), PLANTS.map(([kind]) => kind));
  for (const [, file] of PLANTS) assert.equal(sb.exists(file), false, file);
  assert.equal(sb.git("status", "--porcelain"), " M .metastack/manifest.json\n");

  const rows = run(sb, ["--rules"]);
  assert.equal(rows.status, 0, rows.output);
  assert.match(rows.output, /The closed design system's check, `node scripts\/design-check\.mjs`/);
});
