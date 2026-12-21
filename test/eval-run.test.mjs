// The eval runner's arguments and exit codes, with a stubbed run in place of
// the agent. No agent runs here.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { main } from "../evals/bootstrap/run.mjs";
import { skillContent } from "../evals/skill-content.mjs";
import { emptyMachine } from "./eval-machine.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

/** @typedef {import("../evals/bootstrap/run.mjs").Deps} Deps */
/** @typedef {import("../evals/bootstrap/run.mjs").Job} Job */
/** @typedef {import("../evals/bootstrap/report.mjs").RunResult} RunResult */

const pass = { pass: true, detail: "ok" };

/**
 * Runs `main` with `runOne` and the machine's setup stubbed, the clock fixed and output captured.
 * @param {import("node:test").TestContext} t
 * @param {string[]} argv
 * @param {(job: Job) => RunResult} [runOne]
 */
async function run(t, argv, runOne = (job) => ({ sample: job.sample.name, run: job.run, costUsd: 0.1, status: "checked", checks: { label: pass } })) {
  const { root } = sandboxRoot(t);
  /** @type {Job[]} */
  const jobs = [];
  /** @type {{ skillDir: string, tmp: string }[]} */
  const setups = [];
  let out = "";
  let err = "";
  /** @type {Deps} */
  const deps = {
    runOne: async (job) => {
      jobs.push(job);
      return runOne(job);
    },
    setUpMachine: (args) => (setups.push(args), emptyMachine(args.tmp)),
    claudeVersion: () => "2.1.310 (Claude Code)",
    now: () => 0,
    tmp: root,
    out: (s) => (out += s),
    err: (s) => (err += s),
  };
  const code = await main(argv, deps);
  return { code, out, err, jobs, setups, root };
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
    setUpMachine: () => assert.fail("no machine should be set up"),
    claudeVersion: () => null,
    now: () => 0,
    tmp: root,
    out: () => {},
    err: (s) => (err += s),
  });
  assert.equal(code, 2);
  assert.match(err, /claude CLI/);
});

test("the machine is set up once, from the skill folder, and every run shares it", async (t) => {
  const { jobs, setups } = await run(t, ["--sample", "shop", "--sample", "garden", "--runs", "2"]);
  assert.equal(setups.length, 1, "once per eval run, not once per sample or per run");
  assert.equal(setups[0].skillDir, PACKAGE);
  assert.equal(jobs.length, 4);
  for (const job of jobs) {
    assert.equal(job.machine, jobs[0].machine);
    assert.equal(path.dirname(job.machine.root), job.workDir, "beside the run roots, in the one folder the eval works in");
  }
});

test("a machine that can't be set up exits 2 with the reason, and starts no run", async (t) => {
  const { root } = sandboxRoot(t);
  let err = "";
  const code = await main(["--sample", "shop"], {
    runOne: async () => assert.fail("no run should start"),
    setUpMachine: () => {
      throw new Error("setting the machine up failed (exit 1):\nno network");
    },
    claudeVersion: () => "2.1.310 (Claude Code)",
    now: () => 0,
    tmp: root,
    out: () => {},
    err: (s) => (err += s),
  });
  assert.equal(code, 2);
  assert.match(err, /setting the machine up failed \(exit 1\):\nno network/);
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.startsWith("work-")), [], "its folder is removed");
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
    `- Bootstrap evals: every check met the 80% minimum across all runs, and none failed every run of a sample; 4 runs, 2 per sample, on sonnet; samples: garden, shop; skill content ${skillContent()}.`,
  );
  const [results] = fs.readdirSync(root).filter((f) => f.startsWith("metastack-bootstrap-results-"));
  const saved = JSON.parse(fs.readFileSync(path.join(root, results, "results.json"), "utf8"));
  assert.equal(saved.runs.length, 4);
});

test("runs go at once by default, and a stray temp file is blamed only on the run whose tool calls wrote it", async (t) => {
  let active = 0;
  let most = 0;
  const { root } = sandboxRoot(t);
  const shared = fs.realpathSync("/tmp");
  const stray = { path: `${shared}/claude-${process.getuid?.() ?? 0}/x`, type: "file", change: "created" };
  /** @type {Record<string, any>} */
  const results = {};
  const code = await main(["--sample", "shop", "--runs", "2"], {
    runOne: async (job) => {
      most = Math.max(most, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      const command = job.run === 1 ? 'echo "const a = 1;;" > $TMPDIR/x' : "ls";
      const record = { turns: [{ toolCalls: [{ tool: "Bash", input: { command } }] }], outside: { home: `${root}/h${job.run}`, tmp: `${root}/t${job.run}`, sharedTmp: shared, changed: [stray] }, machine: { ...job.machine, setUp: true } };
      return { sample: job.sample.name, run: job.run, costUsd: 0, status: "checked", checks: { label: pass, "stayed-inside": { pass: false, detail: "created" } }, record };
    },
    setUpMachine: ({ tmp }) => emptyMachine(tmp),
    claudeVersion: () => "2.1.310 (Claude Code)",
    now: () => 0,
    tmp: root,
    out: () => {},
    err: () => {},
  });
  assert.equal(most, 2);
  assert.equal(code, 1, "the writer's run still fails stayed-inside");
  const [saved] = fs.readdirSync(root).filter((f) => f.startsWith("metastack-bootstrap-results-"));
  for (const r of JSON.parse(fs.readFileSync(path.join(root, saved, "results.json"), "utf8")).runs) results[r.run] = r.checks["stayed-inside"];
  assert.equal(results[1].pass, false);
  assert.match(results[1].detail, /created \S*\/x\b/);
  assert.equal(results[2].pass, true, results[2].detail);
});

test("with no --runs, each sample runs twice", async (t) => {
  const { jobs } = await run(t, ["--sample", "shop"]);
  assert.equal(jobs.length, 2);
});

test("--concurrency limits the runs at once", async (t) => {
  const { code } = await run(t, ["--sample", "shop", "--sample", "garden", "--concurrency", "1"], (job) => ({ sample: job.sample.name, run: job.run, costUsd: 0, status: "checked", checks: { label: pass } }));
  assert.equal(code, 0);
  const { jobs } = await run(t, ["--sample", "shop", "--concurrency", "0"]);
  assert.equal(jobs.length, 0, "--concurrency 0 is refused");
});

test("a check that fails some runs of a sample but meets the minimum across all runs passes the gate", async (t) => {
  const { code, out } = await run(t, ["--sample", "shop", "--sample", "garden", "--runs", "5", "--min", "0.8"], (job) => ({
    sample: job.sample.name,
    run: job.run,
    costUsd: 0,
    status: "checked",
    checks: { label: job.sample.name === "shop" && job.run <= 2 ? { pass: false, detail: "no" } : pass },
  }));
  assert.equal(code, 0, out);
  assert.match(out, /- Bootstrap evals: every check met the 80% minimum across all runs, and none failed every run of a sample; 10 runs, 5 per sample/);
});

test("a check that fails both runs of one sample exits 1, even when the rate across all runs meets the minimum", async (t) => {
  const { code, out } = await run(t, ["--min", "0.8"], (job) => ({
    sample: job.sample.name,
    run: job.run,
    costUsd: 0,
    status: "checked",
    checks: { label: job.sample.name === "shop" ? { pass: false, detail: "no" } : pass },
  }));
  assert.equal(code, 1);
  assert.match(out, /^  shop label: 0\/2 \(0\.0%\)$/m);
  assert.doesNotMatch(out, /^  overall label/m, "8 of 10 meets the minimum across all runs");
  assert.doesNotMatch(out, /Bootstrap evals:/);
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

test("--dry-run sets the machine up and prints each copy's command and the environment the agent gets: HOME, TMPDIR and npm's cache in the run root, the machine's git config, and the lock on the machine", async (t) => {
  const { code, out, jobs, setups } = await run(t, ["--dry-run", "--sample", "recipe-box"]);
  assert.equal(code, 0);
  assert.equal(jobs.length, 0, "nothing was sent to an agent");
  assert.equal(setups.length, 1);
  const repo = /^recipe-box: (\S+)$/m.exec(out)?.[1] ?? "";
  const root = path.dirname(repo);
  const machine = path.join(path.dirname(root), "machine");
  assert.match(out, new RegExp(`HOME=${root}/home\\b`));
  assert.match(out, new RegExp(`TMPDIR=${root}/tmp\\b`));
  assert.match(out, new RegExp(`npm_config_cache=${root}/npm-cache\\b`));
  assert.match(out, new RegExp(`GIT_CONFIG_GLOBAL=${machine}/gitconfig\\b`));
  assert.doesNotMatch(out, /GIT_CONFIG_(?:COUNT|KEY|VALUE)/, "git settings passed through the environment stop the skills CLI cloning");
  assert.ok(out.includes(`"denyWrite":["${machine}"]`), "the lock on the shared machine");
  assert.ok(out.includes("--setting-sources user,project,local"));
  assert.ok(out.includes(`The machine is ${machine}.`));
  assert.ok(fs.existsSync(repo) && !fs.existsSync(path.join(repo, ".agents")), "the copy is kept, with no copy of Metastack in it");
});
