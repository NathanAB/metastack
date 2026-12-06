// The real install path: `npx skills add` puts metastack into a repo, then the
// Installer runs from that copy. Needs the network, so it runs only with
// METASTACK_SKILLS_CLI=1.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CHECKOUT, WORKFLOW, answers, sandbox, sandboxRoot } from "./helpers.mjs";

const SKILLS = "skills@1.10.1";
const NETWORK = process.env.METASTACK_SKILLS_CLI !== "1" && "set METASTACK_SKILLS_CLI=1 to run";

test("npx skills add installs metastack and its Installer bootstraps the repo", {
  skip: NETWORK,
  timeout: 300_000,
}, (t) => {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  const runEnv = { ...env, npm_config_cache: path.join(root, "npm-cache"), CI: "1" };
  /** @param {string} cmd @param {string[]} args @param {string} [input] */
  const run = (cmd, args, input) => {
    const r = spawnSync(cmd, args, { cwd: repo, env: runEnv, encoding: "utf8", input });
    return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error?.message ?? "") };
  };

  for (const args of [["init", "-q", "-b", "main"], ["commit", "-q", "--allow-empty", "-m", "initial"]]) {
    assert.equal(run("git", args).status, 0);
  }

  const add = run("npx", ["-y", SKILLS, "add", CHECKOUT, "-y", "-a", "claude-code", "codex"]);
  assert.equal(add.status, 0, add.output);
  const list = run("npx", ["-y", SKILLS, "list"]);
  assert.equal(list.status, 0, list.output);
  assert.match(list.output, /metastack/);

  const script = ".agents/skills/metastack/scripts/install.mjs";
  const install = run(process.execPath, [script, "--answers", "-"], JSON.stringify(answers()));
  assert.equal(install.status, 0, install.output);
  assert.ok(fs.existsSync(path.join(repo, WORKFLOW)), install.output);
});

const REV1 = "7739eaed7f8f3915437a8def198a6d0d7206dbc7";
const REV2 = "c31e1691f9d22911b0819d8bf8e4624fdf190a9f";
const FIXTURES = path.join(CHECKOUT, "test", "fixtures");

test("skills.mjs installs Catalog skills at their pins, and an Update moves and removes only its own", {
  skip: NETWORK,
  timeout: 600_000,
}, (t) => {
  const sb = sandbox(t);
  Object.assign(sb.env, { npm_config_cache: path.join(sb.root, "npm-cache"), CI: "1", DO_NOT_TRACK: "1" });
  assert.equal(sb.bootstrap().status, 0);
  fs.rmSync(path.join(sb.repo, "skills-lock.json"));
  /** @param {string} cmd @param {string[]} args @param {string} [input] */
  const run = (cmd, args, input) => {
    const r = spawnSync(cmd, args, { cwd: sb.repo, env: sb.env, encoding: "utf8", input });
    return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") + (r.error?.message ?? "") };
  };
  const script = path.join(sb.pkg, "scripts", "skills.mjs");
  const lock = () => JSON.parse(sb.read("skills-lock.json").toString()).skills;
  const pin = (/** @type {any} */ e) => e?.commit ?? e?.ref;

  const first = run(process.execPath, [script, "apply", "--answers", "-", "--catalog", path.join(FIXTURES, "catalog-mattpocock-1.json")],
    JSON.stringify({ ...answers(), skills: {}, skillFolders: "committed" }));
  assert.equal(first.status, 0, first.output);
  assert.equal(pin(lock().grilling), REV1);
  assert.equal(pin(lock().triage), REV1);
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "triage"]);
  // Committed folders are real copies, not links into a store outside the repo.
  assert.equal(fs.lstatSync(path.join(sb.repo, ".claude/skills/triage")).isSymbolicLink(), false);

  const own = run("npx", ["-y", SKILLS, "add", `mattpocock/skills#${REV1}`, "--skill", "grill-me", "-y"]);
  assert.equal(own.status, 0, own.output);
  const mine = lock()["grill-me"];
  assert.equal(pin(mine), REV1);
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "triage"]);

  const update = run(process.execPath, [script, "apply", "--catalog", path.join(FIXTURES, "catalog-mattpocock-2.json")]);
  assert.equal(update.status, 0, update.output);
  assert.match(update.output, /triage: removed/);
  assert.equal(pin(lock().grilling), REV2);
  assert.equal(lock().triage, undefined);
  for (const dir of [".agents/skills/triage", ".claude/skills/triage"]) assert.equal(sb.exists(dir), false, dir);
  assert.deepEqual(lock()["grill-me"], mine);
  assert.ok(sb.exists(".agents/skills/grill-me/SKILL.md"));
  assert.deepEqual(sb.manifest().skills.installed, ["grilling"]);
});

// The release gate: CI runs this, so a Catalog entry that no longer resolves at its pin fails the build.
test("every Catalog entry resolves at its pin", { skip: NETWORK, timeout: 300_000 }, () => {
  const r = spawnSync(process.execPath, [path.join(CHECKOUT, "skills", "metastack", "scripts", "skills.mjs"), "check"], {
    encoding: "utf8",
    env: process.env,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /^FAIL/m);
});
