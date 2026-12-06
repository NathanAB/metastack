#!/usr/bin/env node
// Runs the metastack Bootstrap Skill with a real Claude Code agent on each
// sample, answers its interview from the sample's script, checks each result
// from the outside, and prints a pass rate per check. Exits 1 when a check's
// overall rate is below --min. Costs tokens: run it on demand, never in CI.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { commitsSince, runChecks } from "./checks.mjs";
import { belowMinimum, formatReport, summarize } from "./report.mjs";
import { agentEnv, claudeArgs, loadSamples, prepare } from "./setup.mjs";
import { FIRST_PROMPT, nextReply, parseStream } from "./transcript.mjs";

/**
 * @typedef {import("./checks.mjs").Sample} Sample
 * @typedef {import("./checks.mjs").RunRecord} RunRecord
 * @typedef {import("./transcript.mjs").Turn} Turn
 * @typedef {import("./report.mjs").RunResult} RunResult
 * @typedef {{ runs: number, model: string, min: number, samples: string[], skill: string, concurrency: number, keep: boolean, dryRun: boolean }} Options
 */

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TURN_TIMEOUT_MS = 15 * 60 * 1000;
const KEEP_CHARS = 2000;

const USAGE = `Usage: node evals/bootstrap/run.mjs [options]   (or: npm run eval -- [options])

  --runs <n>          runs per sample (default 3)
  --model <name>      model for the agent (default sonnet)
  --min <rate>        minimum pass rate per check, 0 to 1 (default 0.8)
  --sample <name>     run only this sample; repeat for more (default: all)
  --skill <dir>       the skill folder to install (default skills/metastack)
  --concurrency <n>   runs at once (default 3)
  --keep              keep the sample copies after checking
  --dry-run           prepare one copy of each sample, print it and the first prompt, and stop
`;

/** @param {string[]} argv @returns {Options} */
function options(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      runs: { type: "string", default: "3" },
      model: { type: "string", default: "sonnet" },
      min: { type: "string", default: "0.8" },
      sample: { type: "string", multiple: true, default: [] },
      skill: { type: "string", default: path.join(CHECKOUT, "skills", "metastack") },
      concurrency: { type: "string", default: "3" },
      keep: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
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
    concurrency: count("concurrency", values.concurrency),
    keep: values.keep,
    dryRun: values["dry-run"],
  };
}

/** @param {string} line */
const log = (line) => process.stderr.write(line + "\n");

/**
 * One `claude -p` turn in the sample copy. Its raw stream-json goes to `transcript`.
 * @param {{ repo: string, home: string, tmp: string, reply: string, sessionId: string | null, model: string, transcript: string }} args
 * @returns {Promise<{ turn: Turn, sessionId: string | null, exit: string }>}
 */
function runTurn({ repo, home, tmp, reply, sessionId, model, transcript }) {
  return new Promise((resolve) => {
    const child = spawn("claude", claudeArgs({ reply, sessionId, model }), {
      cwd: repo,
      env: agentEnv({ home, tmp }),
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
 * One run of one sample: prepare a copy, talk to the agent until it commits or
 * MAX_TURNS, check the result.
 * @param {{ sample: Sample, run: number, opts: Options, resultsDir: string }} job
 * @returns {Promise<RunResult & { record?: unknown, kept?: string }>}
 */
async function runOne({ sample, run, opts, resultsDir }) {
  const label = `${sample.name} #${run}`;
  const dir = path.join(resultsDir, `${sample.name}-${run}`);
  fs.mkdirSync(dir, { recursive: true });
  /** @type {string | null} */
  let root = null;
  try {
    const prepared = prepare({ sample, skillDir: opts.skill });
    root = prepared.root;
    const { repo, base, home, tmp } = prepared;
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
      const r = await runTurn({ repo, home, tmp, reply, sessionId, model: opts.model, transcript: path.join(dir, `turn-${n}.jsonl`) });
      turns.push(r.turn);
      sessionId = r.sessionId ?? sessionId;
      error = r.turn.isError ? `turn ${n} failed (${r.exit}): ${r.turn.text.slice(0, 300) || "no result event"}`
        : sessionId === null ? `turn ${n} gave no session to resume (${r.exit})`
        : null;
      if (error) break;
      reply = nextReply({ turns, committed: commitsSince(repo, base) > 0, interviewReply: sample.interviewReply });
    }
    /** @type {RunRecord} */
    const record = { sample, repo, base, turns };
    const costUsd = turns.reduce((s, t) => s + t.costUsd, 0);
    const kept = opts.keep ? { kept: repo } : {};
    if (error) {
      log(`${label}: error, ${error}`);
      return { sample: sample.name, run, costUsd, status: "error", error, record: slim(record), ...kept };
    }
    const checks = runChecks(record);
    const failed = Object.entries(checks).filter(([, c]) => "pass" in c && !c.pass).map(([id]) => id);
    log(`${label}: done in ${turns.length} turns, $${costUsd.toFixed(2)}${failed.length ? `, failed ${failed.join(", ")}` : ""}`);
    return { sample: sample.name, run, costUsd, status: "checked", checks, record: slim(record), ...kept };
  } catch (e) {
    const error = `the run crashed: ${e instanceof Error ? e.message : String(e)}`;
    log(`${label}: ${error}`);
    return { sample: sample.name, run, costUsd: 0, status: "error", error };
  } finally {
    if (root && !opts.keep) fs.rmSync(root, { recursive: true, force: true });
  }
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

async function main() {
  const opts = options(process.argv.slice(2));
  const samples = loadSamples(opts.samples);

  if (opts.dryRun) {
    for (const sample of samples) {
      const { repo } = prepare({ sample, skillDir: opts.skill });
      const argv = claudeArgs({ reply: FIRST_PROMPT, sessionId: null, model: opts.model });
      console.log(`${sample.name}: ${repo}\n  cd ${repo} && claude ${argv.map((a) => (/^[\w./,=-]+$/.test(a) ? a : `'${a}'`)).join(" ")}`);
    }
    console.log("\nThe copies are kept. Nothing was sent to an agent.");
    return 0;
  }

  const probe = spawnSync("claude", ["--version"], { encoding: "utf8" });
  if (probe.status !== 0) throw new Error("the claude CLI is not on PATH");

  const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), "metastack-bootstrap-results-"));
  const jobs = samples.flatMap((sample) => Array.from({ length: opts.runs }, (_, i) => ({ sample, run: i + 1, opts, resultsDir })));
  log(`${jobs.length} runs (${samples.map((s) => s.name).join(", ")} x ${opts.runs}) on ${opts.model}, ${opts.concurrency} at once. Transcripts: ${resultsDir}`);

  const started = Date.now();
  const results = await pool(jobs, opts.concurrency, runOne);
  const wallMs = Date.now() - started;

  const summary = summarize(results);
  const resultsFile = path.join(resultsDir, "results.json");
  fs.writeFileSync(
    resultsFile,
    JSON.stringify({ options: opts, claude: probe.stdout.trim(), wallMs, summary, runs: results }, null, 2) + "\n",
  );

  process.stdout.write(formatReport({ results, min: opts.min, wallMs }));
  const kept = results.flatMap((r) => (r.kept ? [`  ${r.sample} #${r.run}: ${r.kept}`] : []));
  if (kept.length) console.log(["\nSample copies kept:", ...kept].join("\n"));
  console.log(`\nResults: ${resultsFile}`);
  const completed = results.some((r) => r.status === "checked");
  return !completed || belowMinimum(summary, opts.min).length ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    log(e instanceof Error ? e.message : String(e));
    log(USAGE);
    process.exit(2);
  },
);
