// The known-good setup each module's guide gives "On the Tested Environment",
// done by hand the way the Bootstrap Skill does it after the Installer runs,
// on a copy of test/fixtures/tested-environment.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PACKAGE } from "./helpers.mjs";

const MODULES = path.join(PACKAGE, "modules");
const HOOKS = { "commit-gate": ".githooks/pre-commit.d/commit-gate", "secret-safety": ".githooks/pre-commit.d/secret-safety" };

/**
 * Applies each module's starters, package.json fragment and knip fragment, and the
 * edits the quality gate's guide makes to the template's configs.
 * @param {string} repo @param {string[]} modules
 */
export function applyKnownGood(repo, modules) {
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(repo, rel), "utf8");
  const write = (/** @type {string} */ rel, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  for (const m of modules) {
    const owned = path.join(MODULES, m, "repo-owned");
    if (fs.existsSync(owned)) fs.cpSync(owned, repo, { recursive: true });
  }
  for (const [m, hook] of Object.entries(HOOKS)) if (modules.includes(m)) fs.chmodSync(path.join(repo, hook), 0o755);
  const pkg = JSON.parse(read("package.json"));
  for (const m of modules) {
    const at = path.join(MODULES, m, "package-fragment.json");
    if (!fs.existsSync(at)) continue;
    const fragment = JSON.parse(fs.readFileSync(at, "utf8"));
    // With the commit gate on, it owns the hook wiring: secret safety leaves out prepare.
    const scripts = m !== "commit-gate" && modules.includes("commit-gate") ? { ...fragment.scripts, prepare: undefined } : fragment.scripts;
    pkg.scripts = { ...pkg.scripts, ...JSON.parse(JSON.stringify(scripts ?? {})) };
    pkg.devDependencies = { ...pkg.devDependencies, ...fragment.devDependencies };
  }
  if (modules.includes("supply-chain")) pkg.trustedDependencies = [];
  write("package.json", JSON.stringify(pkg, null, 2) + "\n");
  if (!modules.includes("quality-gate")) return;

  const tsconfig = JSON.parse(read("tsconfig.json"));
  tsconfig.references.push({ path: "./tsconfig.test.json" });
  write("tsconfig.json", JSON.stringify(tsconfig, null, 2) + "\n");
  const app = read("tsconfig.app.json");
  assert.ok(app.includes('"include": ["src"]'), "the template's tsconfig.app.json changed shape");
  write("tsconfig.app.json", app.replace('"include": ["src"]', '"include": ["src"],\n  "exclude": ["src/**/*.test.ts", "src/**/*.test.tsx"]'));
  fs.appendFileSync(path.join(repo, ".prettierignore"), ".metastack/\n.agents/\n.claude/\nskills-lock.json\neslint-suppressions.json\n");
  const eslint = read("eslint.config.js");
  assert.ok(eslint.includes("globalIgnores(['dist'])"), "the template's eslint.config.js changed shape");
  assert.ok(eslint.endsWith("  },\n])\n"), "the template's eslint.config.js changed shape");
  const design = modules.includes("design-system");
  write(
    "eslint.config.js",
    eslint
      .replace("globalIgnores(['dist'])", "globalIgnores(['dist', '.agents', '.claude'])")
      .replace("from 'eslint/config'\n", design ? "from 'eslint/config'\nimport designSystem from './eslint.design-system.js'\n" : "from 'eslint/config'\n")
      .replace(/\n\]\)\n$/, design ? "\n  ...designSystem,\n])\n" : "\n])\n"),
  );
  let knip = JSON.parse(read("knip.json"));
  knip = { ...knip, ignore: [...knip.ignore, ".agents/**", ".claude/**"] };
  for (const m of modules) {
    const at = path.join(MODULES, m, "knip-fragment.json");
    if (!fs.existsSync(at)) continue;
    const fragment = JSON.parse(fs.readFileSync(at, "utf8"));
    for (const [key, list] of Object.entries(fragment)) knip[key] = [...(knip[key] ?? []), ...list];
  }
  write("knip.json", JSON.stringify(knip, null, 2) + "\n");
  const guide = fs.readFileSync(path.join(MODULES, "quality-gate", "guide.md"), "utf8");
  const firstTest = /```ts\n([\s\S]*?)```/.exec(guide);
  assert.ok(firstTest, "the quality gate's guide has no first test");
  write("src/lib/utils.test.ts", firstTest[1].replace(/^   /gm, ""));
}
