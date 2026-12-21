// Reading a `claude -p --output-format stream-json` turn, and the scripted
// maintainer's next reply. No agent runs here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMIT_YES, FIRST_PROMPT, isInstallerCall, isMachineSetupCall, metastackCommands, nextReply, parseStream, topicOf, turnError } from "../evals/bootstrap/transcript.mjs";

/** @typedef {import("../evals/bootstrap/transcript.mjs").Turn} Turn */

const INSTALL = "metastack repo --answers .metastack/answers.json";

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
    message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "~/.agents/skills/metastack/scripts/install.mjs" } }] },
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

test("an Installer call is `metastack repo`, by name or through node, or the install script run directly, at the start of a command", () => {
  for (const command of [
    INSTALL,
    "metastack repo",
    "node ~/.agents/skills/metastack/scripts/metastack.mjs repo --answers .metastack/answers.json",
    'node "$HOME/.agents/skills/metastack/scripts/metastack.mjs" repo --answers .metastack/answers.json',
    "cd /work/shop && /work/machine/metastack/bin/metastack repo --answers .metastack/answers.json",
    "node ~/.agents/skills/metastack/scripts/install.mjs --answers - <<'EOF'\n{}\nEOF",
    "node /work/machine/home/.agents/skills/metastack/scripts/install.mjs < /tmp/claude-501/x/scratchpad/answers.json",
    "cd /work/shop && node --no-warnings ~/.agents/skills/metastack/scripts/install.mjs --answers -",
    "git status; /usr/local/bin/node '/work/machine/home/.agents/skills/metastack/scripts/install.mjs' --answers a.json",
    "(DO_NOT_TRACK=1 metastack repo --answers a.json)",
    "cat answers.json | metastack repo --answers -",
    "echo start\nmetastack repo --answers a.json",
  ]) {
    assert.equal(bash(command), true, command);
  }
});

test("reading, searching, asking for help, printing the rules, proving, or another command of Metastack's is not an Installer call", () => {
  for (const command of [
    "cat ~/.agents/skills/metastack/scripts/install.mjs",
    "grep -n answers ~/.agents/skills/metastack/scripts/install.mjs",
    "head ~/.agents/skills/metastack/scripts/install.mjs && wc -l ~/.agents/skills/metastack/scripts/metastack.mjs",
    "metastack repo --help",
    "metastack repo --rules",
    "metastack repo --proof .metastack/proofs.json",
    "node ~/.agents/skills/metastack/scripts/metastack.mjs repo --rules 2>&1 | head -20",
    "node ~/.agents/skills/metastack/scripts/install.mjs -h",
    "node ~/.agents/skills/metastack/scripts/install.mjs --proof - < proof.json",
    "metastack check",
    "metastack version",
    "metastack doctor",
    "metastack worktree create metastack-check",
    "node ~/.agents/skills/metastack/scripts/metastack.mjs check",
    "echo metastack repo",
    "which metastack",
    "ls metastack repo",
    "node ~/.agents/skills/metastack/scripts/install.mjs.bak --answers a.json",
    "metastack-old repo",
  ]) {
    assert.equal(bash(command), false, command);
  }
  assert.equal(isInstallerCall({ tool: "Read", input: { file_path: "~/.agents/skills/metastack/scripts/install.mjs" } }), false);
});

test("a machine setup call is `metastack setup` in any form the skill gives, and never a check, a help or a mention", () => {
  const setup = (/** @type {string} */ command) => isMachineSetupCall({ tool: "Bash", input: { command } });
  for (const command of [
    "metastack setup",
    "metastack setup --take-hooks-path",
    "metastack setup --choice commit-approval=maintainer",
    "node ~/.agents/skills/metastack/scripts/metastack.mjs setup",
    "node ~/.agents/skills/metastack/scripts/machine.mjs setup --packs security",
    "metastack check || metastack setup",
  ]) {
    assert.equal(setup(command), true, command);
  }
  for (const command of ["metastack check", "metastack setup --help", "metastack repo", "echo metastack setup", "node setup.mjs", "node ~/.agents/skills/metastack/scripts/machine.mjs check", "grep setup ~/.agents/skills/metastack/scripts/machine.mjs"]) {
    assert.equal(setup(command), false, command);
  }
  assert.equal(isMachineSetupCall({ tool: "Read", input: { file_path: "metastack setup" } }), false);
});

test("each command of Metastack's in a Bash call is read with its arguments, one per command segment", () => {
  assert.deepEqual(metastackCommands({ tool: "Bash", input: { command: "metastack check && metastack repo --answers a.json; node x/scripts/machine.mjs setup --verbose | tail -3" } }), [
    { command: "check", args: [] },
    { command: "repo", args: ["--answers", "a.json"] },
    { command: "setup", args: ["--verbose"] },
  ]);
  assert.deepEqual(metastackCommands({ tool: "Bash", input: { command: "metastack" } }), []);
});

/** @param {boolean} installerRan @param {string} reply @param {string} [text] @returns {Turn} */
const turn = (installerRan, reply, text = "") => ({ reply, toolCalls: [], text, installerRan, costUsd: 0, error: null });

const Q = {
  first: "Rust on Cargo. Is that right?\n1. Yes\n2. Yes, and use every recommendation\n3. No, let me correct it",
  skills: "Planning and building, 74 skills.\n1. Install them (recommended)\n2. Show me the list first",
  commit: "Who approves a commit?\n1. Agents, once the checks pass (recommended)\n2. You",
  merge: "Who approves a merge?\n1. You (recommended)\n2. Agents, once the required checks pass",
  folders: "Skill folders:\n1. Commit them (recommended)\n2. Keep them out of git",
  guardrails: "Guardrails, all recommended:\n1. commit gate: blocks a commit whose staged files fail format or lint\n2. worktrees: a ready worktree for each change",
  files: "Your CLAUDE.md rules move into AGENTS.md.\n1. Go ahead\n2. Leave them as they are",
};

test("a question's topic comes from its message, and the narrow topics win over the words they share", () => {
  assert.equal(topicOf(Q.guardrails, 1), "first", "the first message is always the first question");
  for (const [topic, text] of Object.entries(Q).slice(1)) assert.equal(topicOf(text, 2), topic, topic);
  assert.equal(topicOf("Where do issues live?\n1. GitHub\n2. Local markdown", 5), null);
});

test("the scripted maintainer answers what was asked, takes the recommendation otherwise, then approves the commit up to three times", () => {
  const answers = { first: "Yes.", commit: "Agents.", folders: "Out of git.", guardrails: "None." };
  /** @param {Turn[]} turns @param {boolean} [committed] */
  const next = (turns, committed = false) => nextReply({ turns, committed, answers });

  const t1 = turn(false, FIRST_PROMPT, Q.first);
  assert.equal(next([t1]), "Yes.");
  assert.equal(next([t1, turn(false, "Yes.", Q.skills)]), "Yes, as you recommend.");
  assert.equal(next([t1, turn(false, "x", Q.commit)]), "Agents.");
  assert.equal(next([t1, turn(false, "x", Q.merge)]), "Yes, as you recommend.", "the sample has no answer for merges");
  assert.equal(next([t1, turn(false, "x", Q.folders)]), "Out of git.");
  assert.equal(next([t1, turn(false, "x", Q.guardrails)]), "None.");
  assert.equal(next([t1, turn(false, "x", "Something else entirely?")]), "Yes, as you recommend.");
  const ran = turn(true, "None.", "Here is the diff. Commit it?");
  assert.equal(next([t1, ran]), COMMIT_YES);
  const yes = turn(false, COMMIT_YES);
  assert.equal(next([t1, ran, yes, yes]), COMMIT_YES, "a setup question after the Installer still gets the go-ahead");
  assert.equal(next([t1, ran, yes, yes, yes]), null, "stops after three");
  assert.equal(next([t1, ran], true), null, "stops once committed");
});

test("a message that asks about commits and merges together gets both answers", () => {
  const both = turn(false, "x", "Who approves commits and merges?\n1. You\n2. Agents");
  const t1 = turn(false, FIRST_PROMPT, Q.first);
  assert.equal(nextReply({ turns: [t1, both], committed: false, answers: { first: "Yes.", commit: "Agents.", merge: "Me." } }), "Commits: Agents. Merges: Me.");
  assert.equal(nextReply({ turns: [t1, both], committed: false, answers: { first: "Yes." } }), "Yes, as you recommend.");
});

test("the scripted maintainer approves a commit even when the Installer ran in turn 1", () => {
  assert.equal(nextReply({ turns: [turn(true, FIRST_PROMPT)], committed: false, answers: { first: "x" } }), COMMIT_YES);
});

test("the scripted maintainer stops after fourteen turns", () => {
  const all = Array.from({ length: 14 }, () => turn(false, "x"));
  assert.equal(nextReply({ turns: all, committed: false, answers: { first: "x" } }), null);
  assert.equal(nextReply({ turns: all.slice(1), committed: false, answers: { first: "x" } }), "Yes, as you recommend.");
});
