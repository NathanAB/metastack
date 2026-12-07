// The eval runner's arguments and exit codes, with a stubbed run in place of
// the agent. No agent runs here.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { main } from "../evals/bootstrap/run.mjs";
import { sandboxRoot } from "./helpers.mjs";

/** @typedef {import("../evals/bootstrap/run.mjs").Deps} Deps */
/** @typedef {import("../evals/bootstrap/run.mjs").Job} Job */
/** @typedef {import("../evals/bootstrap/report.mjs").RunResult} RunResult */

const pass = { pass: true, detail: "ok" };

/**
 * Runs `main` with `runOne` stubbed, the clock fixed and output captured.
 * @param {import("node:test").TestContext} t
 * @param {string[]} argv
 * @param {(job: Job) => RunResult} [runOne]
 */
async function run(t, argv, runOne = (job) => ({ sample: job.sample.name, run: job.run, costUsd: 0.1, status: "checked", checks: { label: pass } })) {
  const { root } = sandboxRoot(t);
  /** @type {Job[]} */
  const jobs = [];
  let out = "";
  let err = "";
  /** @type {Deps} */
  const deps = {
    runOne: async (job) => {
      jobs.push(job);
      return runOne(job);
    },
    claudeVersion: () => "2.1.310 (Claude Code)",
    now: () => 0,
    tmp: root,
    out: (s) => (out += s),
    err: (s) => (err += s),
  };
  const code = await main(argv, deps);
  return { code, out, err, jobs, root };
}

test("bad arguments exit 2 with the usage, and start no run", async (t) => {
  for (const argv of [["--runs", "0"], ["--runs", "two"], ["--min", "1.5"], ["--min", "x"], ["--sample", "nope"], ["--bogus"]]) {
    const { code, err, jobs } = await run(t, argv);
    assert.equal(code, 2, argv.join(" "));
    assert.match(err, /Usage: /, argv.join(" "));
    assert.equal(jobs.length, 0);
  }
  const { err } = await run(t, ["--sample", "nope"]);
  assert.match(err, /no sample named nope/);
});

test("--help prints the usage and exits 0", async (t) => {
  const { code, out, jobs } = await run(t, ["--help"]);
  assert.equal(code, 0);
  assert.match(out, /Usage: /);
  assert.equal(jobs.length, 0);
});

test("a missing claude CLI exits 2 before any run", async (t) => {
  const { root } = sandboxRoot(t);
  let err = "";
  const code = await main(["--sample", "shop"], {
    runOne: async () => assert.fail("no run should start"),
    claudeVersion: () => null,
    now: () => 0,
    tmp: root,
    out: () => {},
    err: (s) => (err += s),
  });
  assert.equal(code, 2);
  assert.match(err, /claude CLI/);
});

test("every check met exits 0, after the runs asked for", async (t) => {
  const { code, out, jobs, root } = await run(t, ["--sample", "shop", "--sample", "garden", "--runs", "2"]);
  assert.equal(code, 0, out);
  assert.deepEqual(
    jobs.map((j) => `${j.sample.name} #${j.run}`),
    ["garden #1", "garden #2", "shop #1", "shop #2"],
  );
  assert.match(out, /Every check met the minimum/);
  assert.equal(
    out.trimEnd().split("\n").at(-1),
    "- Bootstrap evals: every check met the 80% minimum on each sample; 4 runs, 2 per sample, on sonnet; samples: garden, shop.",
  );
  const [results] = fs.readdirSync(root).filter((f) => f.startsWith("metastack-bootstrap-results-"));
  const saved = JSON.parse(fs.readFileSync(path.join(root, results, "results.json"), "utf8"));
  assert.equal(saved.runs.length, 4);
});

test("runs go one at a time, so no run is blamed for another's write to the shared temp folder, and there's no --concurrency", async (t) => {
  let active = 0;
  let most = 0;
  const { root } = sandboxRoot(t);
  const code = await main(["--sample", "shop", "--sample", "garden", "--runs", "2"], {
    runOne: async (job) => {
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { sample: job.sample.name, run: job.run, costUsd: 0, status: "checked", checks: { label: pass } };
    },
    claudeVersion: () => "2.1.310 (Claude Code)",
    now: () => 0,
    tmp: root,
    out: () => {},
    err: () => {},
  });
  assert.equal(code, 0);
  assert.equal(most, 1);
  const { code: refused } = await run(t, ["--concurrency", "3"]);
  assert.equal(refused, 2);
});

test("with no --runs, each sample runs 5 times, so one stray failure still meets the 80% minimum", async (t) => {
  const { jobs } = await run(t, ["--sample", "shop"]);
  assert.equal(jobs.length, 5);
});

test("one check below the minimum for one sample exits 1, even when the overall rate meets it", async (t) => {
  const { code, out } = await run(t, ["--sample", "shop", "--sample", "garden", "--runs", "5", "--min", "0.7"], (job) => ({
    sample: job.sample.name,
    run: job.run,
    costUsd: 0,
    status: "checked",
    checks: { label: job.sample.name === "shop" && job.run <= 2 ? { pass: false, detail: "no" } : pass },
  }));
  assert.equal(code, 1);
  assert.match(out, /^  shop label: 3\/5 \(60\.0%\)$/m);
  assert.doesNotMatch(out, /Bootstrap evals:/);
  assert.doesNotMatch(out, /^  overall label/m);
});

test("runs that all ended in an error exit 1", async (t) => {
  const { code, out } = await run(t, ["--sample", "shop", "--runs", "2"], (job) => ({
    sample: job.sample.name,
    run: job.run,
    costUsd: 0,
    status: "error",
    error: "turn 1 failed (exit 1): API Error",
  }));
  assert.equal(code, 1);
  assert.match(out, /No run completed/);
});

test("a run whose function throws is an error run, not a crash of the whole eval", async (t) => {
  const { code, out } = await run(t, ["--sample", "shop", "--runs", "2"], (job) => {
    if (job.run === 1) throw new Error("disk full");
    return { sample: job.sample.name, run: job.run, costUsd: 0, status: "checked", checks: { label: pass } };
  });
  assert.equal(code, 0, out);
  assert.match(out, /shop #1: the run crashed: disk full/);
});

test("--dry-run prints each copy's command and the environment the agent gets: HOME, TMPDIR and npm's cache in the run root, and the skill-folder lock", async (t) => {
  const { code, out, jobs } = await run(t, ["--dry-run", "--sample", "recipe-box"]);
  assert.equal(code, 0);
  assert.equal(jobs.length, 0, "nothing was sent to an agent");
  const repo = /^recipe-box: (\S+)$/m.exec(out)?.[1] ?? "";
  const root = path.dirname(repo);
  assert.match(out, new RegExp(`HOME=${root}/home\\b`));
  assert.match(out, new RegExp(`TMPDIR=${root}/tmp\\b`));
  assert.match(out, new RegExp(`npm_config_cache=${root}/npm-cache\\b`));
  assert.ok(out.includes(`${repo}/.agents/skills`) && out.includes(`${repo}/.claude/skills`), "the lock paths");
  assert.ok(out.includes("node .agents/skills/metastack/scripts/skills.mjs apply --answers .metastack/answers.json"));
});
