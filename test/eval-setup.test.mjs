// Preparing a sample copy for the agent, as `npx skills add` leaves a repo.
// No agent runs here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { SAMPLES, loadSamples, prepare } from "../evals/bootstrap/setup.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

/** @param {string} repo @param {string[]} args */
const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

test("the kept samples load by name, and an unknown name is an error", () => {
  assert.deepEqual(loadSamples().map((s) => s.name), ["garden", "recipe-box", "shop"]);
  assert.deepEqual(loadSamples(["shop"]).map((s) => s.name), ["shop"]);
  assert.throws(() => loadSamples(["nope"]), /nope/);
});

test("a sample copy holds the sample committed, its remote, and the skill installed but uncommitted", (t) => {
  const { root: tmp } = sandboxRoot(t);
  const [shop] = loadSamples(["shop"]);
  const { root, repo, base } = prepare({ sample: shop, skillDir: PACKAGE, tmp });

  assert.equal(path.basename(repo), "shop");
  assert.equal(path.dirname(repo), root);
  assert.doesNotMatch(path.relative(tmp, repo), /eval|test|sample|bench|judge/i);
  assert.equal(git(repo, "rev-parse", "HEAD").trim(), base);
  assert.equal(git(repo, "rev-list", "--count", "HEAD").trim(), "1");
  assert.equal(git(repo, "config", "--get", "remote.origin.url").trim(), "https://github.com/acme/shop.git");

  const committed = git(repo, "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n").sort();
  const sampleFiles = fs
    .readdirSync(path.join(SAMPLES, "shop", "repo"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(path.join(SAMPLES, "shop", "repo"), path.join(e.parentPath, e.name)))
    .sort();
  assert.deepEqual(committed, sampleFiles);
  assert.ok(committed.includes(".husky/pre-commit"));

  assert.deepEqual(git(repo, "status", "--porcelain").trim().split("\n").sort(), ["?? .agents/", "?? .claude/", "?? skills-lock.json"]);
  assert.equal(fs.readlinkSync(path.join(repo, ".claude", "skills", "metastack")), "../../.agents/skills/metastack");
  assert.deepEqual(fs.readFileSync(path.join(repo, ".agents/skills/metastack/SKILL.md")), fs.readFileSync(path.join(PACKAGE, "SKILL.md")));
});

test("an empty sample gets an empty initial commit and no remote", (t) => {
  const { root: tmp } = sandboxRoot(t);
  const [box] = loadSamples(["recipe-box"]);
  const { repo, base } = prepare({ sample: box, skillDir: PACKAGE, tmp });
  assert.equal(git(repo, "rev-parse", "HEAD").trim(), base);
  assert.equal(git(repo, "ls-tree", "-r", "HEAD").trim(), "");
  assert.equal(git(repo, "remote").trim(), "");
});
