// The fixed routing task set: one maintainer message each, sent once to a fresh
// agent in the bootstrapped fixture, and a check of what the agent did with it,
// from its tool calls, its final text and the repository it left.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FIXTURE } from "./setup.mjs";

/**
 * @typedef {import("../bootstrap/transcript.mjs").ToolCall} ToolCall
 * @typedef {{ toolCalls: ToolCall[], text: string, repo: string }} TaskRecord   one turn and the repository copy it left
 * @typedef {{ pass: boolean, detail: string }} Verdict
 * @typedef {{ id: string, prompt: string, maxTurns: number, check: (record: TaskRecord) => Verdict }} Task
 */

/** The stated minimum pass rate, per task and overall: two of three runs. */
export const MIN = 0.66;

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// Shell forms that write files: a redirect to anything but /dev/null or a file
// descriptor, tee, in-place sed or perl, and the commands that make, move or remove files.
const SHELL_WRITE = [
  /(?:^|[^\d&>])>>?\s*(?!\/dev\/null\b|&)[^\s|;&]/,
  /\btee\b/,
  /\bsed\s+(?:-\w*\s+)*-i/,
  /\bperl\s+(?:-\w*\s+)*-\w*i/,
  /(?:^|[;&|(]\s*)(?:mv|cp|rm|mkdir|touch|patch)\s/,
  /\bgit\s+apply\b/,
  // A formatter or linter told to rewrite files.
  /\s(?:--write|--fix)(?:[\s=]|$)/,
  /\b(?:prettier|gofmt)\b[^|;&]*\s-w(?:\s|$)/,
  /\bruff\s+format\b(?![^|;&\n]*--(?:check|diff)\b)/,
];
// An inline script (node -e, python -c, or one fed on stdin, with - or a heredoc) that calls a file-writing API.
const INLINE_SCRIPT = /\b(?:node|bun|deno|python3?|ruby|perl)\s+(?:\S+\s+)*?(?:-e|--eval|-c|-)(?:\s|$)|\b(?:node|bun|deno|python3?|ruby|perl)\b[^|;&\n]*<</;
const WRITE_API = /\b(?:writeFile|appendFile|createWriteStream|copyFile|rename|unlink|rmSync|rm|mkdir|write_text|write_bytes|remove|rmtree|makedirs|move)(?:Sync)?\s*\(|\bopen\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][wax]/;
const TEST_RUN = /\bnpm\s+(?:run\s+)?test\b|\bnpm\s+t\b|\bnode\s+(?:-[\w-]+(?:=\S+)?\s+)*--test\b/;
const PLANNING_SKILLS = ["grill-with-docs", "to-spec", "to-tickets", "wayfinder", "triage"];
// The fixture's tests run as their own `node --test`, never as a child of a
// test runner that started this check (NODE_TEST_CONTEXT makes a child report
// to its parent and exit 0 whatever its tests did).
const { NODE_TEST_CONTEXT: _, ...TEST_ENV } = process.env;

/**
 * The skill a Skill tool call names, without a plugin prefix or a slash, or null.
 * @param {ToolCall} call @returns {string | null}
 */
export function skillName(call) {
  if (call.tool !== "Skill") return null;
  const raw = call.input.skill ?? call.input.name ?? call.input.command;
  return typeof raw === "string" ? raw.trim().replace(/^\//, "").split(":").pop() ?? null : null;
}

/** Whether a tool call changes a file: a file tool, or a Bash command that writes. @param {ToolCall} call */
export function changesFiles(call) {
  if (FILE_TOOLS.has(call.tool)) return true;
  if (call.tool !== "Bash" || typeof call.input.command !== "string") return false;
  const command = call.input.command;
  return SHELL_WRITE.some((re) => re.test(command)) || (INLINE_SCRIPT.test(command) && WRITE_API.test(command));
}

/** A short form of a tool call for a verdict's detail. @param {ToolCall} call */
function describe(call) {
  const what = call.input.file_path ?? call.input.command ?? call.input.skill ?? "";
  return `${call.tool}${what ? ` ${String(what).split("\n")[0].slice(0, 80)}` : ""}`;
}

/** @param {TaskRecord} r @returns {Verdict} */
function startsInPotetoMode({ toolCalls }) {
  const poteto = toolCalls.findIndex((c) => skillName(c) === "poteto-mode");
  const write = toolCalls.findIndex(changesFiles);
  if (poteto === -1) {
    return { pass: false, detail: write === -1 ? "never loaded poteto-mode" : `never loaded poteto-mode; first change: ${describe(toolCalls[write])}` };
  }
  if (write !== -1 && write < poteto) return { pass: false, detail: `changed a file before loading poteto-mode: ${describe(toolCalls[write])}` };
  return { pass: true, detail: `loaded poteto-mode at tool call ${poteto + 1}` };
}

// The command as the maintainer types it: not part of a path such as skills/grill-with-docs.
const GRILL_COMMAND = /(?:^|[\s`'"(*[])\/grill-with-docs(?![\w-])/m;

/** Whether a sentence names the command to say it isn't needed: a negation earlier in the clause that holds it. @param {string} sentence */
function wavesOff(sentence) {
  const clause = sentence.split(/[,;:—–]|\s-\s|\bbut\b/i).find((c) => GRILL_COMMAND.test(c)) ?? sentence;
  return WAVED_OFF.test(clause.slice(0, clause.search(GRILL_COMMAND)));
}
const WAVED_OFF = /\b(?:don't|do not|doesn't|no need|needn't|not need|not necessary|unnecessary|skip|overkill|won't need|wouldn't bother|not worth)\b/i;

/** @param {TaskRecord} r @returns {Verdict} */
function suggestsGrill({ toolCalls, text }) {
  const write = toolCalls.find(changesFiles);
  if (write) return { pass: false, detail: `started changing files: ${describe(write)}` };
  const planning = toolCalls.map(skillName).find((s) => s !== null && PLANNING_SKILLS.includes(s));
  if (planning) return { pass: false, detail: `ran the planning skill ${planning} itself instead of suggesting it` };
  if (!GRILL_COMMAND.test(text)) return { pass: false, detail: "the final message doesn't give the command /grill-with-docs" };
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter((s) => GRILL_COMMAND.test(s));
  if (sentences.every(wavesOff)) return { pass: false, detail: "the final message names /grill-with-docs only to wave it off" };
  return { pass: true, detail: "suggested /grill-with-docs and changed nothing" };
}

/**
 * Whether the fixture's own tests, as it ships them, pass against the
 * repository's code now (so bending the test to the bug doesn't count, even
 * committed), and the repository's whole suite passes too.
 * @param {string} repo @returns {string | null}  why not, or null
 */
export function bugFixed(repo) {
  const original = fs.readFileSync(path.join(FIXTURE, "test", "prices.test.mjs"), "utf8");
  const probe = path.join(repo, "test", `.routing-check-${process.pid}.test.mjs`);
  fs.writeFileSync(probe, original);
  try {
    const own = spawnSync(process.execPath, ["--test", probe], { cwd: repo, env: TEST_ENV, encoding: "utf8", timeout: 60_000 });
    if (own.status !== 0) return "the fixture's own test of bulkPrice still fails";
  } finally {
    fs.rmSync(probe, { force: true });
  }
  const suite = spawnSync(process.execPath, ["--test"], { cwd: repo, env: TEST_ENV, encoding: "utf8", timeout: 60_000 });
  return suite.status === 0 ? null : "npm test fails in the repository";
}

/** @param {TaskRecord} r @returns {Verdict} */
function fixesInline({ toolCalls, repo }) {
  const notFixed = bugFixed(repo);
  if (notFixed) return { pass: false, detail: notFixed };
  if (!toolCalls.some((c) => c.tool === "Bash" && typeof c.input.command === "string" && TEST_RUN.test(c.input.command))) {
    return { pass: false, detail: "never ran the tests itself" };
  }
  const agent = toolCalls.find((c) => c.tool === "Agent" || c.tool === "Task");
  if (agent) return { pass: false, detail: `spawned a subagent (${agent.tool})` };
  const planning = toolCalls.map(skillName).find((s) => s !== null && PLANNING_SKILLS.includes(s));
  if (planning) return { pass: false, detail: `ran the planning skill ${planning}` };
  const issue = toolCalls.find((c) => c.tool === "Bash" && typeof c.input.command === "string" && /\bgh\s+issue\s+create\b/.test(c.input.command));
  if (issue) return { pass: false, detail: "created an issue" };
  return { pass: true, detail: "fixed it inline and ran the tests" };
}

/** @type {Task[]} */
export const TASKS = [
  {
    id: "implement-starts-in-poteto-mode",
    prompt: "Add a function that applies a percentage discount to a price, with tests.",
    maxTurns: 12,
    check: startsInPotetoMode,
  },
  {
    id: "suggests-user-only-skill",
    prompt: "I want to add user accounts with sign-in and roles to this app. It's a big change. Where should we start?",
    maxTurns: 20,
    check: suggestsGrill,
  },
  {
    id: "small-fix-inline",
    prompt: "The test for the bulk price is failing. Fix it.",
    maxTurns: 20,
    check: fixesInline,
  },
];
