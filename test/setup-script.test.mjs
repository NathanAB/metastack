// The setup script a repository gets when no install step wires its commit checks: one command for a fresh clone.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

const TEMPLATE = path.join(PACKAGE, "modules", "commit-gate", "repo-owned", "setup.sh");

/** A fresh clone holding the script, with its two settings filled. @param {import("node:test").TestContext} t */
function clone(t, { tools = "", install = "" } = {}) {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "repo");
  fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env });
  const text = fs.readFileSync(TEMPLATE, "utf8").replace("TOOLS='\n'", `TOOLS='\n${tools}\n'`).replace("INSTALL=''", `INSTALL='${install}'`);
  assert.notEqual(text, fs.readFileSync(TEMPLATE, "utf8"), "the template's two settings are where a repository fills them");
  fs.writeFileSync(path.join(repo, "scripts", "setup.sh"), text, { mode: 0o755 });
  const run = (/** @type {string[]} */ ...args) => spawnSync("sh", ["scripts/setup.sh", ...args], { cwd: repo, env, encoding: "utf8" });
  const hooksPath = () => spawnSync("git", ["config", "core.hooksPath"], { cwd: repo, env, encoding: "utf8" }).stdout.trim();
  return { repo, run, hooksPath };
}

test("the template is executable and names no glossary term", () => {
  assert.ok(fs.statSync(TEMPLATE).mode & 0o100);
  assert.doesNotMatch(fs.readFileSync(TEMPLATE, "utf8"), /Guardrail|Manifest|Installer|Metastack/);
});

test("a run with every tool present runs the install step, points git at .githooks and says Ready", (t) => {
  // A bootstrap left a contributor two manual steps: install two tools, then git config.
  const c = clone(t, { tools: "sh | the checks | install a shell", install: "touch installed.txt" });
  const r = c.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ok       sh\n/);
  assert.match(r.stdout, /\nReady\.\n$/);
  assert.ok(fs.existsSync(path.join(c.repo, "installed.txt")));
  assert.equal(c.hooksPath(), ".githooks");
  assert.equal(c.run().status, 0, "running it again is fine");
});

test("a missing tool is named with what needs it and the command that installs it, and the run exits 1", (t) => {
  const c = clone(t, { tools: "sh | the checks | install a shell\nno-such-scanner-here | the secret check | brew install no-such-scanner-here" });
  const r = c.run();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /missing  no-such-scanner-here: the secret check\n/);
  assert.match(r.stdout, /Not ready yet\. Run these, then run scripts\/setup\.sh again:\n  brew install no-such-scanner-here\n$/);
  assert.equal(c.hooksPath(), ".githooks", "git is still pointed at the checks, which then say what is missing");
});

test("--check changes nothing: no install step, no git setting, and it says what a run would do", (t) => {
  const c = clone(t, { install: "touch installed.txt" });
  const r = c.run("--check");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /missing  git pointed at the commit checks/);
  assert.equal(fs.existsSync(path.join(c.repo, "installed.txt")), false);
  assert.equal(c.hooksPath(), "");
  assert.equal(c.run().status, 0);
  assert.equal(c.run("--check").status, 0, "after a run, the check passes");
});

test("an install step that fails is reported, and an unknown argument is refused", (t) => {
  const c = clone(t, { install: "exit 3" });
  const r = c.run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /missing  the install step failed/);
  assert.equal(c.run("--force").status, 2);
});
