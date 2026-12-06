// The real install path: `npx skills add` puts metastack into a repo, then the
// Installer runs from that copy. Needs the network, so it runs only with
// METASTACK_SKILLS_CLI=1.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CHECKOUT, WORKFLOW, answers, sandboxRoot } from "./helpers.mjs";

const SKILLS = "skills@1.10.1";

test("npx skills add installs metastack and its Installer bootstraps the repo", {
  skip: process.env.METASTACK_SKILLS_CLI !== "1" && "set METASTACK_SKILLS_CLI=1 to run",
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
