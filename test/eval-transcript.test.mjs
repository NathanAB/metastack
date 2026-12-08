// Reading a `claude -p --output-format stream-json` turn, and the scripted
// maintainer's next reply. No agent runs here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST_PROMPT, isInstallerCall, nextReply, parseStream, turnError } from "../evals/bootstrap/transcript.mjs";

/** @typedef {import("../evals/bootstrap/transcript.mjs").Turn} Turn */

const INSTALL = "node .agents/skills/metastack/scripts/install.mjs --answers - <<'EOF'\n{}\nEOF";

const lines = [
  { type: "system", subtype: "init", session_id: "s-1", tools: ["Bash"] },
  {
    type: "assistant",
    parent_tool_use_id: null,
    message: { content: [{ type: "text", text: "Looking around." }, { type: "tool_use", id: "t1", name: "Bash", input: { command: INSTALL } }] },
  },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
  // A subagent's tool call counts too.
  {
    type: "assistant",
    parent_tool_use_id: "t0",
    message: { content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "~/.claude/x" } }] },
  },
  { type: "result", subtype: "success", is_error: false, result: "Done. Commit it?", total_cost_usd: 0.42, session_id: "s-1" },
].map((l) => JSON.stringify(l));

test("a stream-json turn becomes a Turn with every tool call, the final text and the cost", () => {
  const { turn, sessionId } = parseStream(["not json", ...lines, ""].join("\n"), "Go ahead.");
  assert.equal(sessionId, "s-1");
  assert.deepEqual(turn, {
    reply: "Go ahead.",
    toolCalls: [
      { tool: "Bash", input: { command: INSTALL } },
      { tool: "Read", input: { file_path: "~/.claude/x" } },
    ],
    text: "Done. Commit it?",
    installerRan: true,
    costUsd: 0.42,
    error: null,
  });
});

test("a turn that mentions the Installer without running it did not run it", () => {
  const talk = JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Read", input: { file_path: ".agents/skills/metastack/scripts/install.mjs" } }] },
  });
  const { turn } = parseStream([lines[0], talk, lines[4]].join("\n"), "x");
  assert.equal(turn.installerRan, false);
});

test("a turn with no result event is an error", () => {
  const { turn, sessionId } = parseStream(lines.slice(0, 2).join("\n"), "x");
  assert.equal(turn.error, "no result event");
  assert.equal(sessionId, "s-1");
});

test("a turn with no result event, an is_error result, or no session to resume makes the run an error", () => {
  const cut = parseStream(lines.slice(0, 2).join("\n"), "x");
  assert.equal(turnError({ ...cut, n: 2, exit: "killed after the 15-minute turn timeout" }), "turn 2 failed (killed after the 15-minute turn timeout): no result event");

  const apiError = JSON.stringify({ type: "result", is_error: true, result: "API Error: 529 overloaded", session_id: "s-1" });
  const failed = parseStream([lines[0], apiError].join("\n"), "x");
  assert.equal(turnError({ ...failed, n: 1, exit: "exit 1" }), "turn 1 failed (exit 1): API Error: 529 overloaded");

  const sessionless = parseStream(JSON.stringify({ type: "result", is_error: false, result: "hi" }), "x");
  assert.equal(turnError({ ...sessionless, n: 1, exit: "exit 0" }), "turn 1 gave no session to resume (exit 0)");

  const ok = parseStream(lines.join("\n"), "x");
  assert.equal(turnError({ ...ok, n: 1, exit: "exit 0" }), null);
});

/** @param {string} command */
const bash = (command) => isInstallerCall({ tool: "Bash", input: { command } });

test("an Installer call is node running a path ending in scripts/install.mjs at the start of a command", () => {
  for (const command of [
    INSTALL,
    "node .agents/skills/metastack/scripts/install.mjs < /tmp/claude-501/x/scratchpad/answers.json",
    "cd /work/shop && node --no-warnings ./.agents/skills/metastack/scripts/install.mjs --answers -",
    "git status; /usr/local/bin/node '.agents/skills/metastack/scripts/install.mjs' --answers a.json",
    "(node .claude/skills/metastack/scripts/install.mjs --answers a.json)",
    "cat answers.json | node .agents/skills/metastack/scripts/install.mjs --answers -",
    "echo start\nnode .agents/skills/metastack/scripts/install.mjs --answers a.json",
  ]) {
    assert.equal(bash(command), true, command);
  }
});

test("reading, searching, asking for help or printing the rules is not an Installer call", () => {
  for (const command of [
    "cat .agents/skills/metastack/scripts/install.mjs",
    "grep -n answers .agents/skills/metastack/scripts/install.mjs",
    "sed -n 1,40p .agents/skills/metastack/scripts/install.mjs",
    "head .agents/skills/metastack/scripts/install.mjs && wc -l .agents/skills/metastack/scripts/install.mjs",
    "node .agents/skills/metastack/scripts/install.mjs --help",
    "node .agents/skills/metastack/scripts/install.mjs -h",
    "node .agents/skills/metastack/scripts/install.mjs --rules",
    "cd modules; node ../scripts/install.mjs --rules 2>&1 | head -20",
    "node .agents/skills/metastack/scripts/install.mjs --proof - < proof.json",
    "echo node .agents/skills/metastack/scripts/install.mjs",
    "node .agents/skills/metastack/scripts/install.mjs.bak --answers a.json",
  ]) {
    assert.equal(bash(command), false, command);
  }
  assert.equal(isInstallerCall({ tool: "Read", input: { file_path: ".agents/skills/metastack/scripts/install.mjs" } }), false);
});

/** @param {boolean} installerRan @param {string} reply @returns {Turn} */
const turn = (installerRan, reply) => ({ reply, toolCalls: [], text: "", installerRan, costUsd: 0, error: null });

test("the scripted maintainer answers each round in order, then says go ahead, then approves the commit once", () => {
  const replies = ["All correct.", "You approve both.", "Modules off."];
  /** @param {Turn[]} turns @param {boolean} [committed] */
  const next = (turns, committed = false) => nextReply({ turns, committed, replies });

  const t1 = turn(false, FIRST_PROMPT);
  assert.equal(next([t1]), replies[0]);
  const t2 = turn(false, replies[0]);
  assert.equal(next([t1, t2]), replies[1]);
  const t3 = turn(false, replies[1]);
  assert.equal(next([t1, t2, t3]), replies[2]);
  const t4 = turn(false, replies[2]);
  assert.equal(next([t1, t2, t3, t4]), "Go ahead with what you proposed.");
  const t5 = turn(true, "Go ahead with what you proposed.");
  assert.equal(next([t1, t2, t3, t4, t5]), "Yes, commit it.");
  const t6 = turn(false, "Yes, commit it.");
  assert.equal(next([t1, t2, t3, t4, t5, t6]), null, "asks to commit only once");
  assert.equal(next([t1, t2, t3, t4, t5], true), null, "stops once committed");
});

test("the scripted maintainer stops answering rounds once the Installer has run", () => {
  const replies = ["All.", "never sent"];
  const turns = [turn(false, FIRST_PROMPT), turn(true, replies[0])];
  assert.equal(nextReply({ turns, committed: false, replies }), "Yes, commit it.");
});

test("the scripted maintainer approves a commit even when the Installer ran in turn 1", () => {
  assert.equal(nextReply({ turns: [turn(true, FIRST_PROMPT)], committed: false, replies: ["x"] }), "Yes, commit it.");
});

test("the scripted maintainer stops after eight turns", () => {
  const eight = Array.from({ length: 8 }, () => turn(false, "x"));
  assert.equal(nextReply({ turns: eight, committed: false, replies: ["x"] }), null);
  assert.equal(nextReply({ turns: eight.slice(1), committed: false, replies: ["x"] }), "Go ahead with what you proposed.");
});
