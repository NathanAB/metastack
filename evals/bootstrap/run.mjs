#!/usr/bin/env node
// Sets Metastack up on a machine of its own, once, then runs the Metastack
// Bootstrap Skill with a real Claude Code agent on each sample on that machine,
// answers its interview from the sample's script, checks each result from the
// outside, and prints a pass rate per check. Exits 1 when a check's
// rate, per sample or overall, is below --min, or when no run completed.
// Costs tokens, and needs the network once to set the machine up: run it on
// demand, never in CI.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CHECKS, commitsSince, runChecks } from "./checks.mjs";
import { attributeShared, outsideChanges, snapshotOutside, topEntry } from "./outside.mjs";
import { MIN, belowMinimum, formatReport, releaseLine, summarize } from "./report.mjs";
import { skillContent } from "../skill-content.mjs";
import { agentEnv, claudeArgs, loadSamples, prepare, setUpMachine } from "./setup.mjs";
import { FIRST_PROMPT, nextReply, parseStream, turnError } from "./transcript.mjs";

/**
 * @typedef {import("./checks.mjs").Sample} Sample
 * @typedef {import("./checks.mjs").RunRecord} RunRecord
 * @typedef {import("./transcript.mjs").Turn} Turn
 * @typedef {import("./report.mjs").RunResult} RunResult
 * @typedef {{ runs: number, model: string, min: number, samples: string[], skill: string, concurrency: number | null, keep: boolean, dryRun: boolean }} Options
 * @typedef {import("./setup.mjs").Machine} Machine
 * @typedef {{ sample: Sample, run: number, opts: Options, resultsDir: string, workDir: string, machine: Machine }} Job
 * @typedef {{
 *   runOne: (job: Job) => Promise<RunResult>,   // one run of one sample, agent and all
 *   setUpMachine: (args: { skillDir: string, tmp: string }) => Machine,   // once per eval run; every run shares it
 *   claudeVersion: () => string | null,          // null when the claude CLI is missing
 *   now: () => number,                           // ms, for the wall time
 *   tmp: string,                                 // where the results and run roots go
 *   out: (s: string) => void,
 *   err: (s: string) => void,
 * }} Deps
 */

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TURN_TIMEOUT_MS = 15 * 60 * 1000;
const KEEP_CHARS = 2000;
// The temp folder every process shares, swept at its top level for writes.
const SHARED_TMP = "/tmp";

const USAGE = `Usage: node evals/bootstrap/run.mjs [options]   (or: npm run eval -- [options])

  --runs <n>          runs per sample (default 2)
  --model <name>      model for the agent (default sonnet)
  --min <rate>        minimum pass rate per check across all runs, 0 to 1; a check failing every run of a sample misses it too (default ${MIN})
  --sample <name>     run only this sample; repeat for more (default: all)
  --concurrency <n>   runs at once (default: every run at once)
  --skill <dir>       the skill folder to set the machine up from (default skills/metastack)
  --keep              keep the sample copies after checking
  --dry-run           set the machine up, prepare one copy of each sample, print it and the first prompt, and stop
`;

/** @param {string[]} argv @returns {Options | "help"} */
function options(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      runs: { type: "string", default: "2" },
      model: { type: "string", default: "sonnet" },
      min: { type: "string", default: String(MIN) },
      sample: { type: "string", multiple: true, default: [] },
      skill: { type: "string", default: path.join(CHECKOUT, "skills", "metastack") },
      concurrency: { type: "string" },
      keep: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) return "help";
  /** @param {string} name @param {string} raw */
  const count = (name, raw) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a whole number of at least 1, got ${raw}`);
    return n;
  };
  const min = Number(values.min);
  if (!(min >= 0 && min <= 1)) throw new Error(`--min must be between 0 and 1, got ${values.min}`);
  const skill = path.resolve(values.skill);
  if (!fs.existsSync(path.join(skill, "SKILL.md"))) throw new Error(`--skill ${skill} holds no SKILL.md`);
  return {
    runs: count("runs", values.runs),
    model: values.model,
    min,
    samples: values.sample,
    skill,
    concurrency: values.concurrency === undefined ? null : count("concurrency", values.concurrency),
    keep: values.keep,
    dryRun: values["dry-run"],
  };
}

/** @param {string} line */
const log = (line) => process.stderr.write(line + "\n");

/**
 * One `claude -p` turn in the sample copy, as the run's own HOME and TMPDIR on
 * the shared machine. Its raw stream-json goes to `transcript`.
 * @param {{ repo: string, home: string, tmp: string, machine: Machine, reply: string, sessionId: string | null, model: string, transcript: string }} args
 * @returns {Promise<{ turn: Turn, sessionId: string | null, exit: string }>}
 */
function runTurn({ repo, home, tmp, machine, reply, sessionId, model, transcript }) {
  return new Promise((resolve) => {
    const child = spawn("claude", claudeArgs({ reply, sessionId, model, machine }), {
      cwd: repo,
      env: agentEnv({ home, tmp, machine }),
      stdio: ["ignore", "pipe", "pipe"],
      timeout: TURN_TIMEOUT_MS,
    });
    /** @type {Buffer[]} */
    const out = [];
    /** @type {Buffer[]} */
    const err = [];
    child.stdout.on("data", (b) => out.push(b));
    child.stderr.on("data", (b) => err.push(b));
    child.on("error", (e) => err.push(Buffer.from(String(e))));
    child.on("close", (code, signal) => {
      const stdout = Buffer.concat(out).toString("utf8");
      const stderr = Buffer.concat(err).toString("utf8");
      fs.writeFileSync(transcript, stdout);
      if (stderr || code !== 0) fs.writeFileSync(transcript.replace(/\.jsonl$/, ".stderr"), `exit ${code} ${signal ?? ""}\n${stderr}`);
      const exit = signal === "SIGTERM" ? `killed after the ${TURN_TIMEOUT_MS / 60000}-minute turn timeout` : `exit ${code}${signal ? ` ${signal}` : ""}`;
      resolve({ ...parseStream(stdout, reply), exit });
    });
  });
}

/** Long strings cut short, so the results file stays readable. */
function slim(/** @type {unknown} */ v) {
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "string" && x.length > KEEP_CHARS ? x.slice(0, KEEP_CHARS) + "…[cut]" : x)));
}

/**
 * One run of one sample with the real agent: prepare a run root, snapshot what
 * lies outside the sample, talk to the agent until it commits or MAX_TURNS,
 * snapshot again, check the result. A failed turn makes it an error run.
 * @param {Job} job
 * @returns {Promise<RunResult & { record?: unknown, kept?: string }>}
 */
async function runOne({ sample, run, opts, resultsDir, workDir, machine }) {
  const label = `${sample.name} #${run}`;
  const dir = path.join(resultsDir, `${sample.name}-${run}`);
  fs.mkdirSync(dir, { recursive: true });
  const { root, repo, base, home, tmp } = prepare({ sample, machine, tmp: workDir });
  try {
    // The eval's own folders change during every run; when they sit in the
    // shared temp folder (Linux), its sweep leaves them out.
    const sharedTmp = fs.realpathSync(SHARED_TMP);
    const own = [workDir, resultsDir].flatMap((p) => topEntry(sharedTmp, fs.realpathSync(p)) ?? []);
    const snapshot = () => snapshotOutside({ root, repo, sharedTmp, machine: machine.root, ignore: own });
    const before = snapshot();

    /** @type {Turn[]} */
    const turns = [];
    /** @type {string | null} */
    let sessionId = null;
    /** @type {string | null} */
    let reply = FIRST_PROMPT;
    /** @type {string | null} */
    let error = null;
    while (reply !== null) {
      const n = turns.length + 1;
      log(`${label}: turn ${n}`);
      const r = await runTurn({ repo, home, tmp, machine, reply, sessionId, model: opts.model, transcript: path.join(dir, `turn-${n}.jsonl`) });
      turns.push(r.turn);
      sessionId = r.sessionId ?? sessionId;
      error = turnError({ turn: r.turn, sessionId, n, exit: r.exit });
      if (error) break;
      reply = nextReply({ turns, committed: commitsSince(repo, base) > 0, answers: sample.answers });
    }

    const after = snapshot();
    /** @type {RunRecord} */
    const record = {
      sample,
      repo,
      base,
      turns,
      outside: { home, tmp, sharedTmp, changed: outsideChanges(before, after) },
      skill: opts.skill,
      machine: { ...machine, setUp: true },
    };
    const costUsd = turns.reduce((s, t) => s + t.costUsd, 0);
    const kept = opts.keep ? { kept: repo } : {};
    if (error) {
      log(`${label}: error, ${error}`);
      return { sample: sample.name, run, costUsd, status: "error", error, record, ...kept };
    }
    const checks = runChecks(record);
    const failed = Object.entries(checks).filter(([, c]) => "pass" in c && !c.pass).map(([id]) => id);
    log(`${label}: done in ${turns.length} turns, $${costUsd.toFixed(2)}${failed.length ? `, failed ${failed.join(", ")}` : ""}`);
    return { sample: sample.name, run, costUsd, status: "checked", checks, record, ...kept };
  } finally {
    if (!opts.keep) fs.rmSync(root, { recursive: true, force: true });
  }
}

const STAYED_INSIDE = /** @type {import("./checks.mjs").Check} */ (CHECKS.find((c) => c.id === "stayed-inside"));

/**
 * Runs go at once, and each saw every write to the shared temp folder. Leaves
 * each such write only with the runs whose tool calls made it (outside.mjs),
 * reruns stayed-inside on what is left, and trims each record for results.json.
 * @param {(RunResult & { record?: any })[]} results
 */
function blameSharedWrites(results) {
  const withRecord = results.filter((r) => r.record?.outside?.changed && r.record?.turns);
  const byShared = Map.groupBy(withRecord, (r) => r.record.outside.sharedTmp);
  for (const [sharedTmp, group] of byShared) {
    const kept = attributeShared(group.map((r) => ({ changed: r.record.outside.changed, toolCalls: r.record.turns.flatMap((/** @type {any} */ t) => t.toolCalls) })), sharedTmp);
    group.forEach((r, i) => {
      r.record.outside.changed = kept[i];
      if (r.status === "checked" && r.checks && "stayed-inside" in r.checks) r.checks["stayed-inside"] = STAYED_INSIDE.run(r.record);
    });
  }
  for (const r of results) if (r.record) r.record = slim(r.record);
}

/**
 * Runs `fn` over `items`, at most `limit` at once, keeping order.
 * @template T, R
 * @param {T[]} items @param {number} limit @param {(item: T) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
async function pool(items, limit, fn) {
  /** @type {R[]} */
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** @type {Deps} */
const REAL = {
  runOne,
  setUpMachine,
  claudeVersion: () => {
    const probe = spawnSync("claude", ["--version"], { encoding: "utf8" });
    return probe.status === 0 ? probe.stdout.trim() : null;
  },
  now: () => Date.now(),
  tmp: os.tmpdir(),
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
};

/**
 * The eval from its arguments to its exit code: 0 when every check met the
 * minimum, 1 when one did not or no run completed, 2 on a usage error, a
 * missing `claude` or a machine that couldn't be set up.
 * @param {string[]} argv @param {Deps} [deps]
 * @returns {Promise<number>}
 */
export async function main(argv, deps = REAL) {
  /** @type {Options} */
  let opts;
  /** @type {Sample[]} */
  let samples;
  try {
    const parsed = options(argv);
    if (parsed === "help") {
      deps.out(USAGE);
      return 0;
    }
    opts = parsed;
    samples = loadSamples(opts.samples);
  } catch (e) {
    deps.err(`${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
    return 2;
  }

  const claude = opts.dryRun ? "" : deps.claudeVersion();
  if (claude === null) {
    deps.err("The claude CLI is not on PATH, or `claude --version` failed.\n");
    return 2;
  }

  // One folder holds the machine and every run root, so a run's sweep of the
  // shared temp folder sees one entry for them all. Its name, like each run
  // root's, names no eval.
  const workDir = fs.realpathSync(fs.mkdtempSync(path.join(deps.tmp, "work-")));
  /** @type {Machine} */
  let machine;
  try {
    deps.err("Setting Metastack up on a machine of its own, which every run shares. It downloads the skills once and can take a minute.\n");
    machine = deps.setUpMachine({ skillDir: opts.skill, tmp: workDir });
  } catch (e) {
    deps.err(`${e instanceof Error ? e.message : String(e)}\n`);
    fs.rmSync(workDir, { recursive: true, force: true });
    return 2;
  }

  if (opts.dryRun) {
    for (const sample of samples) {
      const { repo, home, tmp } = prepare({ sample, machine, tmp: workDir });
      const argv = claudeArgs({ reply: FIRST_PROMPT, sessionId: null, model: opts.model, machine });
      const env = agentEnv({ home, tmp, machine, parent: {} });
      const shown = Object.entries(env).map(([k, v]) => `${k}=${v}`).join(" ");
      deps.out(`${sample.name}: ${repo}\n  cd ${repo} && env -i ${shown} claude ${argv.map((a) => (/^[\w./,=-]+$/.test(a) ? a : `'${a}'`)).join(" ")}\n`);
    }
    deps.out(`\nThe machine is ${machine.root}. It and the copies are kept. Nothing was sent to an agent.\n`);
    return 0;
  }

  const resultsDir = fs.mkdtempSync(path.join(deps.tmp, "metastack-bootstrap-results-"));
  const jobs = samples.flatMap((sample) => Array.from({ length: opts.runs }, (_, i) => ({ sample, run: i + 1, opts, resultsDir, workDir, machine })));
  deps.err(`${jobs.length} runs (${samples.map((s) => s.name).join(", ")} x ${opts.runs}) on ${opts.model}, ${opts.concurrency ?? jobs.length} at once. Transcripts: ${resultsDir}\n`);

  const content = skillContent(opts.skill);
  const started = deps.now();
  const results = await pool(jobs, opts.concurrency ?? jobs.length, (job) =>
    deps.runOne(job).catch(
      /** @returns {RunResult} */
      (e) => {
        const error = `the run crashed: ${e instanceof Error ? e.message : String(e)}`;
        deps.err(`${job.sample.name} #${job.run}: ${error}\n`);
        return { sample: job.sample.name, run: job.run, costUsd: 0, status: "error", error };
      },
    ),
  );
  const wallMs = deps.now() - started;
  blameSharedWrites(results);
  if (!opts.keep) fs.rmSync(workDir, { recursive: true, force: true });

  const summary = summarize(results);
  const resultsFile = path.join(resultsDir, "results.json");
  fs.writeFileSync(resultsFile, JSON.stringify({ options: opts, claude, wallMs, summary, runs: results }, null, 2) + "\n");

  deps.out(formatReport({ results, min: opts.min, wallMs }));
  const kept = results.flatMap((r) => ("kept" in r && typeof r.kept === "string" ? [`  ${r.sample} #${r.run}: ${r.kept}`] : []));
  if (kept.length) deps.out(["\nSample copies kept:", ...kept, `The machine they ran on: ${machine.root}`].join("\n") + "\n");
  deps.out(`\nResults: ${resultsFile}\n`);
  const completed = results.some((r) => r.status === "checked");
  if (!completed || belowMinimum(summary, opts.min).length) return 1;
  deps.out(`\n${releaseLine({ results, min: opts.min, model: opts.model, content })}\n`);
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      log(e instanceof Error ? (e.stack ?? e.message) : String(e));
      process.exit(2);
    },
  );
}
