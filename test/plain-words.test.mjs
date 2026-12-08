// Glossary terms name things for the people and agents building Metastack.
// Nothing a user of Metastack reads may carry one: what the scripts print, the
// files written into a repository, the changelog an update shows, the README.
// The skill's own instructions (SKILL.md, references/, each module's guide.md)
// are read by the agent running the bootstrap, so they keep the terms.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { glossaryTerms } from "../evals/plain-words.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKILL = path.join(ROOT, "skills", "metastack");

/**
 * Code with its comments removed, so only what it can print is left. The two
 * values of the manifest's `environment` field are data that repositories
 * already hold, so a string that is exactly one of them is left out too.
 */
function withoutComments(code) {
  return code
    .replace(/(["'`])(?:Tested Environment|Adapted Engineering System)\1/g, '""')
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ""))
    .join("\n");
}

/** @param {string} dir @returns {string[]} every file under it */
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

const CODE = /\.(?:mjs|js|cjs|ts)$/;
/** A module's files a repository ends up holding or an agent reads aloud: everything but its guide. */
const moduleFiles = walk(path.join(SKILL, "modules")).filter((f) => path.basename(f) !== "guide.md");
const scripts = walk(path.join(SKILL, "scripts"));
const docs = [path.join(SKILL, "CHANGELOG.md"), path.join(ROOT, "README.md")];

test("the check finds a term mid-sentence and leaves plain English alone", () => {
  assert.deepEqual(glossaryTerms("Each guardrail is proven. Guardrails are optional.\nAn update keeps your files."), []);
  assert.equal(glossaryTerms("The Installer wrote the Manifest.\nEach enabled Guardrail has a Guardrail Proof.").length, 4);
  assert.match(glossaryTerms("See the root map.")[0], /say "AGENTS\.md"/);
  assert.deepEqual(glossaryTerms(withoutComments("// The Installer\n/** the Manifest */ const a = 1;\nlog(`done`);")), []);
  assert.equal(glossaryTerms(withoutComments('log("The Installer is done");')).length, 1);
});

for (const file of [...moduleFiles, ...scripts, ...docs]) {
  const name = path.relative(ROOT, file);
  test(`no glossary term reaches a user through ${name}`, () => {
    const text = fs.readFileSync(file, "utf8");
    const code = CODE.test(file) || path.basename(file) === "pre-commit" || !path.extname(file);
    assert.deepEqual(glossaryTerms(code ? withoutComments(text) : text), []);
  });
}
