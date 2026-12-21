// The `metastack` command: that each command reaches its script with the
// right arguments and hands back the script's exit code. The scripts here are
// stand-ins that print what they were run with, so no command does its work.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { revisionOf } from "../skills/metastack/scripts/machine.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

const SCRIPTS = path.join(PACKAGE, "scripts");
const COMMANDS = ["setup", "check", "update", "remove", "repo", "worktree", "skills", "fit", "doctor", "version", "help"];

/**
 * A copy of Metastack holding the real command and a stand-in for each named
 * script, which prints its own name and arguments and exits with `code`.
 * @param {import("node:test").TestContext} t @param {string[]} scripts @param {number} [code]
 */
function copy(t, scripts, code = 0) {
  const { root, env } = sandboxRoot(t);
  const dir = path.join(root, "metastack", "scripts");
  fs.mkdirSync(dir, { recursive: true });
  for (const real of ["metastack.mjs", "layout.mjs"]) fs.copyFileSync(path.join(SCRIPTS, real), path.join(dir, real));
  for (const name of scripts) {
    fs.writeFileSync(path.join(dir, name), `console.log(JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]));\nprocess.exitCode = ${code};\n`);
  }
  return (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [path.join(dir, "metastack.mjs"), ...args], { env, encoding: "utf8" });
}

test("each command runs its script with the remaining arguments", (t) => {
  const run = copy(t, ["machine.mjs", "update.mjs", "install.mjs", "worktree.mjs", "skills.mjs", "doctor.mjs"]);
  for (const [args, ran] of /** @type {[string[], string[]][]} */ ([
    [["setup", "--packs", "security,infra", "--choice", "commit-approval=maintainer"], ["machine.mjs", "setup", "--packs", "security,infra", "--choice", "commit-approval=maintainer"]],
    [["check"], ["machine.mjs", "check"]],
    [["remove"], ["machine.mjs", "remove"]],
    [["update", "--local"], ["update.mjs", "--local"]],
    [["repo", "--answers", ".metastack/answers.json"], ["install.mjs", "--answers", ".metastack/answers.json"]],
    [["repo"], ["install.mjs"]],
    [["worktree", "create", "fix/login"], ["worktree.mjs", "create", "fix/login"]],
    [["worktree", "clean", "--apply"], ["worktree.mjs", "clean", "--apply"]],
    [["skills", "offer", "--full"], ["skills.mjs", "offer", "--full"]],
    [["doctor", "--fix"], ["doctor.mjs", "--fix"]],
  ])) {
    const r = run(...args);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), ran, args.join(" "));
  }
});

test("the command exits with its script's exit code", (t) => {
  const run = copy(t, ["machine.mjs", "skills.mjs"], 3);
  assert.equal(run("setup").status, 3);
  assert.equal(run("skills", "apply").status, 3);
});

test("a command whose script this copy lacks says it isn't available here", (t) => {
  const run = copy(t, ["machine.mjs"]);
  for (const command of ["doctor", "worktree"]) {
    const r = run(command, "x");
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`^metastack: the ${command} command isn't available in this copy of Metastack: .*${command}\\.mjs doesn't exist\\.$`, "m"));
    assert.equal(r.stdout, "");
  }
});

test("no arguments or help prints a short usage that names every command", (t) => {
  const run = copy(t, []);
  const usage = run().stdout;
  assert.equal(run().status, 0);
  for (const how of ["help", "--help"]) assert.equal(run(how).stdout, usage);
  const lines = usage.trimEnd().split("\n");
  assert.ok(lines.length <= 14, `the usage is ${lines.length} lines`);
  assert.deepEqual(lines.flatMap((l) => l.match(/^ {2}([a-z]+) {2,}\S/)?.[1] ?? []), COMMANDS);
});

test("a command that doesn't exist is an error that shows the usage", (t) => {
  const r = copy(t, ["machine.mjs"])("install");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^metastack: there is no command named "install"\.\nusage: metastack <command>/);
  assert.equal(r.stdout, "");
});

test("version prints the revision and the folder this copy runs from", (t) => {
  const { env } = sandboxRoot(t);
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, "metastack.mjs"), "version"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Metastack ${revisionOf(PACKAGE)}, running from ${PACKAGE}\n`);
});
