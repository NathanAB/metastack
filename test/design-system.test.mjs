// The Closed Design System module through the real Installer: offered only with
// a UI, on by default, declined or turned off leaving nothing, its
// visual-restraint choice recorded for the workflow guide the machine renders,
// and its Guardrail Proof on a stack that isn't the Tested Environment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, TESTED_PACKAGE, answers, sandbox } from "./helpers.mjs";

const MODULE = path.join(PACKAGE, "modules", "design-system");
const DEF = fs.existsSync(path.join(MODULE, "module.json")) ? JSON.parse(fs.readFileSync(path.join(MODULE, "module.json"), "utf8")) : {};
const NO_UI = { ...TESTED_PACKAGE, ui: null };
const NEXT_UI = { language: "typescript", runtime: "node", packageManager: "pnpm", ui: { framework: "react", bundler: "next", components: null }, database: null };

/** @param {string[]} modules @param {object} [over] @param {Record<string, string>} [commands] */
const withModules = (modules, over, commands = modules.includes("design-system") ? { "design-system": "node scripts/design-check.mjs" } : {}) => ({
  ...answers(over),
  modules,
  commands,
});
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
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("a monorepo with one UI package among others may turn it on", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["design-system"], { packages: { "apps/web": TESTED_PACKAGE, "packages/db": { ...NO_UI, database: "postgres" } } }));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core", "design-system"]);
});

test("turned on, the Installer writes the Manifest and nothing else: the module's section of the workflow guide comes from the machine", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["design-system"]));
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), `?? ${MANIFEST}\n`);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core", "design-system"]);
  assert.deepEqual(m.commands, { "design-system": "node scripts/design-check.mjs" });
  assert.deepEqual(m.choices, { "visual-restraint": "off" }, "a choice nobody made is recorded at its default");
});

test("the visual-restraint rules are recorded only when the maintainer picks them, and only one of the module's options", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["design-system"], { choices: { "visual-restraint": "on" } }));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().choices, { "visual-restraint": "on" });

  const bad = sandbox(t);
  const refused = bad.bootstrap(withModules(["design-system"], { choices: { "visual-restraint": "sometimes" } }));
  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.stderr, /visual-restraint/);
  assert.equal(bad.exists(MANIFEST), false);
});

test("declined, or turned off later, the module leaves nothing behind", (t) => {
  const declined = sandbox(t);
  assert.equal(declined.bootstrap(withModules([])).status, 0);
  assert.deepEqual(declined.manifest().modules, ["core"]);
  assert.equal("design-system" in (declined.manifest().commands ?? {}), false);

  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["design-system"], { choices: { "visual-restraint": "on" } })).status, 0);
  sb.commitAll("on");
  const off = sb.bootstrap(withModules([]));
  assert.equal(off.status, 0, off.output);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core"]);
  assert.equal("design-system" in (m.commands ?? {}), false);
  assert.equal("visual-restraint" in m.choices, false);
  assert.deepEqual(Object.values(m.files).filter((module) => module === "design-system"), []);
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
  assert.equal(m.files["scripts/design-check.mjs"], "core");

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
