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
  assert.match(r.output, /\.metastack\/answers\.json/);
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

// The file is deleted only when it is the one path the skill writes and holds
// answers; anything else is refused and left as it was.
test("an answers path other than .metastack/answers.json is refused, naming that path, and the file is kept", (t) => {
  const sb = sandbox(t);
  sb.write("notes.md", "work in progress\n");
  sb.write("package.json", JSON.stringify(answers()));
  for (const given of ["notes.md", "package.json", ".git/HEAD"]) {
    const before = fs.readFileSync(path.join(sb.repo, given), "utf8");
    const r = sb.install(["--answers", given]);
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /\.metastack\/answers\.json/);
    assert.equal(fs.readFileSync(path.join(sb.repo, given), "utf8"), before, `${given} is kept`);
  }
  assert.equal(sb.exists(MANIFEST), false);
});

test("an answers file that isn't answers is refused and kept, so it can be fixed", (t) => {
  const sb = sandbox(t);
  sb.write(FILE, "not json\n");
  const r = sb.install(["--answers", FILE]);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /isn't valid JSON/);
  assert.equal(sb.exists(FILE), true);
});

test("a symlink at the answers path is refused, and neither it nor its target is deleted", (t) => {
  const sb = sandbox(t);
  sb.write("package.json", JSON.stringify(answers()));
  fs.mkdirSync(path.join(sb.repo, ".metastack"), { recursive: true });
  fs.symlinkSync("../package.json", path.join(sb.repo, FILE));
  const r = sb.install(["--answers", FILE]);
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /symlink/);
  assert.equal(sb.exists("package.json"), true);
  assert.ok(fs.lstatSync(path.join(sb.repo, FILE)).isSymbolicLink());

  fs.rmSync(path.join(sb.repo, ".metastack"), { recursive: true });
  fs.mkdirSync(path.join(sb.root, "elsewhere"));
  fs.writeFileSync(path.join(sb.root, "elsewhere", "answers.json"), JSON.stringify(answers()));
  fs.symlinkSync(path.join(sb.root, "elsewhere"), path.join(sb.repo, ".metastack"));
  const d = sb.install(["--answers", FILE]);
  assert.equal(d.status, 1, d.output);
  assert.equal(fs.existsSync(path.join(sb.root, "elsewhere", "answers.json")), true, "a file through a linked folder is kept");
});
