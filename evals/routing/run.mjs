#!/usr/bin/env node
// Sets Metastack up on a machine of its own, once, then sends each routing task
// to a real Claude Code agent in a copy of the fixture repository on that
// machine, one turn each, checks what the agent did, and prints the
// pass rate per task and overall, then the line a release pastes into the
// CHANGELOG. Exits 1 when a rate is below --min or no run completed.
// Uses the signed-in Claude Code account's usage: run it on demand, never in CI.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { belowMinimum, formatReport, summarize } from "../bootstrap/report.mjs";
import { agentEnv, claudeArgs, setUpMachine } from "../bootstrap/setup.mjs";
import { parseStream } from "../bootstrap/transcript.mjs";
import { buildTemplate, prepare } from "./setup.mjs";
import { MIN, TASKS } from "./tasks.mjs";
import { skillContent } from "../skill-content.mjs";

/**
 * @typedef {import("./tasks.mjs").Task} Task
 * @typedef {import("../bootstrap/transcript.mjs").Turn} Turn
 * @typedef {import("../bootstrap/report.mjs").RunResult} RunResult
 * @typedef {{ runs: number, model: string, min: number, tasks: Task[], skill: string, concurrency: number, keep: boolean, dryRun: boolean }} Options
 * @typedef {import("../bootstrap/setup.mjs").Machine} Machine
 * @typedef {{ task: Task, run: number, opts: Options, template: string, machine: Machine, resultsDir: string, workDir: string }} Job
 * @typedef {{
 *   runOne: (job: Job) => Promise<RunResult>,
 *   setUpMachine: (args: { skillDir: string, tmp: string }) => Machine,   // once per eval run; every run shares it
 *   buildTemplate: (args: { machine: Machine, tmp: string }) => { root: string, repo: string },
 *   claudeVersion: () => string | null,
 *   now: () => number,
 *   tmp: string,
 *   out: (s: string) => void,
 *   err: (s: string) => void,
 * }} Deps
 */

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TURN_TIMEOUT_MS = 15 * 60 * 1000;
// The one check id each task reports under, so the report reads one row per task.
const CHECK = "routed";

const USAGE = `Usage: node evals/routing/run.mjs [options]   (or: npm run eval:routing -- [options])

  --runs <n>          runs per task (default 3)
  --model <name>      model for the agent (default sonnet)
  --min <rate>        minimum pass rate, per task and overall, 0 to 1 (default ${MIN})
  --task <id>         run only this task; repeat for more (default: all)
  --skill <dir>       the skill folder to set the machine up from (default skills/metastack)
  --concurrency <n>   runs at once (default 3)
  --keep              keep the repository copies after checking
  --dry-run           set the machine up, prepare the repository and one copy, print the first claude command, and stop

Tasks: ${TASKS.map((t) => t.id).join(", ")}
`;

/** @param {string[]} argv @returns {Options | "help"} */
export function options(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    options: {
      runs: { type: "string", default: "3" },
      model: { type: "string", default: "sonnet" },
      min: { type: "string", default: String(MIN) },
      task: { type: "string", multiple: true, default: [] },
      skill: { type: "string", default: path.join(CHECKOUT, "skills", "metastack") },
      concurrency: { type: "string", default: "3" },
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
  const unknown = values.task.filter((id) => !TASKS.some((t) => t.id === id));
  if (unknown.length) throw new Error(`no task named ${unknown.join(", ")}; tasks: ${TASKS.map((t) => t.id).join(", ")}`);
  const skill = path.resolve(values.skill);
  if (!fs.existsSync(path.join(skill, "SKILL.md"))) throw new Error(`--skill ${skill} holds no SKILL.md`);
  return {
    runs: count("runs", values.runs),
    model: values.model,
    min,
    tasks: values.task.length ? TASKS.filter((t) => values.task.includes(t.id)) : TASKS,
    skill,
    concurrency: count("concurrency", values.concurrency),
    keep: values.keep,
    dryRun: values["dry-run"],
  };
}

/** The `claude -p` arguments for a task's one turn. @param {Task} task @param {string} model @param {Machine} machine */
export const taskArgs = (task, model, machine) => [...claudeArgs({ reply: task.prompt, sessionId: null, model, machine }), "--max-turns", String(task.maxTurns)];

/** The rate cut to one decimal, never rounded up, as the report shows it. @param {number} passed @param {number} total */
const rate = (passed, total) => (Math.floor((passed * 1000) / total) / 10).toFixed(1);

/**
 * The line a release pastes into its CHANGELOG section, or null when no run completed.
 * @param {{ results: RunResult[], runs: number, model: string, min: number, content: string }} args   content: the skill content the runs used
 * @returns {string | null}
 */
export function changelogLine({ results, runs, model, min, content }) {
  const done = results.filter((r) => r.status === "checked");
  if (!done.length) return null;
  const passes = (/** @type {RunResult} */ r) => r.status === "checked" && "pass" in r.checks[CHECK] && r.checks[CHECK].pass;
  const passed = done.filter(passes).length;
  const tasks = [...new Set(done.map((r) => r.sample))].map((id) => {
    const mine = done.filter((r) => r.sample === id);
    return `${id} ${mine.filter(passes).length} of ${mine.length}`;
  });
  return `- Routing: ${passed} of ${done.length} runs passed (${rate(passed, done.length)}%), ${runs} runs per task on ${model}, minimum ${Number((min * 100).toPrecision(12))}%; per task: ${tasks.join(", ")}; skill content ${content}.`;
}

/** @param {string} line */
const log = (line) => process.stderr.write(line + "\n");

/**
 * The task's one turn in the repository copy. Stopping at --max-turns is a
 * verdict, not an error: the check judges what the agent did by then.
 * @param {{ task: Task, repo: string, home: string, tmp: string, machine: Machine, model: string, transcript: string }} args
 * @returns {Promise<{ turn: Turn, exit: string, maxTurns: boolean }>}
 */
function runTurn({ task, repo, home, tmp, machine, model, transcript }) {
  return new Promise((resolve) => {
    const child = spawn("claude", taskArgs(task, model, machine), {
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
      const { turn } = parseStream(stdout, task.prompt);
      const maxTurns = /"subtype"\s*:\s*"error_max_turns"/.test(stdout);
      resolve({ turn: maxTurns ? { ...turn, error: null } : turn, exit, maxTurns });
    });
  });
}

/**
 * One run of one task with the real agent.
 * @param {Job} job @returns {Promise<RunResult & { kept?: string }>}
 */
async function runOne({ task, run, opts, template, machine, resultsDir, workDir }) {
  const label = `${task.id} #${run}`;
  const { root, repo, home, tmp } = prepare({ template, machine, tmp: workDir });
  try {
    log(`${label}: started`);
    const r = await runTurn({ task, repo, home, tmp, machine, model: opts.model, transcript: path.join(resultsDir, `${task.id}-${run}.jsonl`) });
    const costUsd = r.turn.costUsd;
    const kept = opts.keep ? { kept: repo } : {};
    if (r.turn.error !== null) {
      const error = `the turn failed (${r.exit}): ${r.turn.error}`;
      log(`${label}: error, ${error}`);
      return { sample: task.id, run, costUsd, status: "error", error, ...kept };
    }
    const verdict = task.check({ toolCalls: r.turn.toolCalls, text: r.turn.text, repo });
    log(`${label}: ${verdict.pass ? "pass" : "fail"}${r.maxTurns ? " (stopped at max turns)" : ""}, $${costUsd.toFixed(2)}: ${verdict.detail}`);
    return { sample: task.id, run, costUsd, status: "checked", checks: { [CHECK]: verdict }, ...kept };
  } finally {
    if (!opts.keep) fs.rmSync(root, { recursive: true, force: true });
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

/** @type {Deps} */
const REAL = {
  runOne,
  setUpMachine,
  buildTemplate,
  claudeVersion: () => {
    const probe = spawnSync("claude", ["--version"], { encoding: "utf8" });
    return probe.status === 0 ? probe.stdout.trim() : null;
  },
  now: () => Date.now(),
  tmp: os.tmpdir(),
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
};

/** @param {string} a */
const quote = (a) => (/^[\w./,=-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`);

/**
 * The eval from its arguments to its exit code: 0 when every task and the
 * overall rate met the minimum, 1 when one did not or no run completed, 2 on a
 * usage error or a missing claude CLI.
 * @param {string[]} argv @param {Deps} [deps]
 * @returns {Promise<number>}
 */
export async function main(argv, deps = REAL) {
  /** @type {Options} */
  let opts;
  try {
    const parsed = options(argv);
    if (parsed === "help") {
      deps.out(USAGE);
      return 0;
    }
    opts = parsed;
  } catch (e) {
    deps.err(`${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
    return 2;
  }

  if (!opts.dryRun && deps.claudeVersion() === null) {
    deps.err("The claude CLI is not on PATH, or `claude --version` failed.\n");
    return 2;
  }

  const workDir = fs.realpathSync(fs.mkdtempSync(path.join(deps.tmp, "work-")));
  const content = skillContent(opts.skill);
  /** @type {Machine} */
  let machine;
  /** @type {{ root: string, repo: string }} */
  let template;
  try {
    deps.err("Setting Metastack up on a machine of its own, which every run shares. It downloads the skills once and can take a minute.\n");
    machine = deps.setUpMachine({ skillDir: opts.skill, tmp: workDir });
    template = deps.buildTemplate({ machine, tmp: workDir });
  } catch (e) {
    fs.rmSync(workDir, { recursive: true, force: true });
    deps.err(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }

  if (opts.dryRun) {
    const { repo, home, tmp } = prepare({ template: template.repo, machine, tmp: workDir });
    const task = opts.tasks[0];
    const env = agentEnv({ home, tmp, machine, parent: {} });
    deps.out(`Template: ${template.repo}\n${task.id}: ${repo}\n  cd ${repo} && env -i ${Object.entries(env).map(([k, v]) => `${k}=${quote(String(v))}`).join(" ")} claude ${taskArgs(task, opts.model, machine).map(quote).join(" ")}\n`);
    deps.out(`\nThe machine is ${machine.root}. It and the copies are kept. Nothing was sent to an agent.\n`);
    return 0;
  }

  const resultsDir = fs.mkdtempSync(path.join(deps.tmp, "metastack-routing-results-"));
  const jobs = opts.tasks.flatMap((task) => Array.from({ length: opts.runs }, (_, i) => ({ task, run: i + 1, opts, template: template.repo, machine, resultsDir, workDir })));
  deps.err(`${jobs.length} runs (${opts.tasks.map((t) => t.id).join(", ")} x ${opts.runs}) on ${opts.model}, ${opts.concurrency} at once. Transcripts: ${resultsDir}\n`);

  const started = deps.now();
  const results = await pool(jobs, opts.concurrency, (job) =>
    deps.runOne(job).catch(
      /** @returns {RunResult} */
      (e) => {
        const error = `the run crashed: ${e instanceof Error ? e.message : String(e)}`;
        deps.err(`${job.task.id} #${job.run}: ${error}\n`);
        return { sample: job.task.id, run: job.run, costUsd: 0, status: "error", error };
      },
    ),
  );
  const wallMs = deps.now() - started;
  if (!opts.keep) fs.rmSync(workDir, { recursive: true, force: true });

  const summary = summarize(results);
  // Only a run that meets the minimum, per task and overall, has a line to publish.
  const met = belowMinimum(summary, opts.min, { perSample: "rate" }).length === 0;
  const line = met ? changelogLine({ results, runs: opts.runs, model: opts.model, min: opts.min, content }) : null;
  const { tasks, ...shown } = opts;
  fs.writeFileSync(path.join(resultsDir, "results.json"), JSON.stringify({ options: { ...shown, tasks: tasks.map((t) => t.id) }, wallMs, summary, changelog: line, runs: results }, null, 2) + "\n");

  deps.out(formatReport({ results, min: opts.min, wallMs, perSample: "rate" }));
  const kept = results.flatMap((r) => ("kept" in r && typeof r.kept === "string" ? [`  ${r.sample} #${r.run}: ${r.kept}`] : []));
  if (kept.length) deps.out(["\nRepository copies kept:", ...kept].join("\n") + "\n");
  deps.out(`\nResults: ${path.join(resultsDir, "results.json")}\n`);
  if (line) deps.out(`\nFor the CHANGELOG:\n${line}\n`);
  return line === null ? 1 : 0;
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
