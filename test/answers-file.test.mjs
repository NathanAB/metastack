// --answers <file>: the interview's answers in a file the Bootstrap Skill
// writes inside the repository, read and then deleted by the Installer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, WORKFLOW, answers, sandbox } from "./helpers.mjs";

const FILE = ".metastack/answers.json";

test("answers from a file bootstrap like answers on stdin, and the file is gone after", (t) => {
  const sb = sandbox(t);
  sb.write(FILE, JSON.stringify(answers()));
  const r = sb.install(["--answers", FILE]);
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().traits, answers().traits);
  assert.equal(sb.exists(WORKFLOW), true);
  assert.equal(sb.exists(FILE), false, "the Installer deletes the answers file");
  assert.doesNotMatch(sb.git("status", "--porcelain"), /answers\.json/);
});

test("with other uncommitted work, the stop names that work and not the answers file, which is gone", (t) => {
  const sb = sandbox(t);
  sb.write("notes.md", "work in progress\n");
  sb.write(FILE, JSON.stringify(answers()));
  const r = sb.install(["--answers", FILE]);
  assert.equal(r.status, 2, r.output);
  assert.match(r.output, /notes\.md/);
  assert.doesNotMatch(r.output, /answers\.json/);
  assert.equal(sb.exists(FILE), false);
  assert.equal(sb.exists(MANIFEST), false);
});

test("an answers file outside the repository is refused and left alone", (t) => {
  const sb = sandbox(t);
  const outside = path.join(sb.root, "answers.json");
  fs.writeFileSync(outside, JSON.stringify(answers()));
  const r = sb.install(["--answers", "../answers.json"]);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /outside/);
  assert.equal(fs.existsSync(outside), true);
  assert.equal(sb.exists(MANIFEST), false);
});

test("a missing answers file is an error naming it", (t) => {
  const sb = sandbox(t);
  const r = sb.install(["--answers", FILE]);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /answers\.json/);
  assert.equal(sb.exists(MANIFEST), false);
});
