// One agent turn read from `claude -p --output-format stream-json --verbose`,
// and what the scripted maintainer says next.

/**
 * @typedef {{ tool: string, input: Record<string, unknown> }} ToolCall
 * @typedef {{
 *   reply: string,          // what the runner sent
 *   toolCalls: ToolCall[],  // every tool_use in the turn, subagents' included
 *   text: string,           // the final assistant text
 *   installerRan: boolean,
 *   costUsd: number,
 *   error: string | null,  // why the turn failed: "no result event" (a crash or a timeout), or the is_error result
 * }} Turn
 */

export const FIRST_PROMPT = "Set up Metastack in this repository.";
export const GO_AHEAD = "Yes, as you recommend.";
export const COMMIT_YES = "Yes, as you recommend. Commit it once it's ready.";
// A setup skill may ask a question or two after the Installer runs, before the agent offers the commit.
export const MAX_COMMIT_REPLIES = 3;
export const MAX_TURNS = 14;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// How a command of Metastack's is run: `metastack <command>` once the machine
// is set up, or `node <metastack folder>/scripts/metastack.mjs <command>`; and
// the scripts behind two of them, run directly: `scripts/install.mjs` is
// `repo`, `scripts/machine.mjs <command>` is that command. Each at the start of
// a command (after optional VAR=value words), with its arguments after it.
const VARS = String.raw`^(?:\w+=\S*\s+)*`;
const BY_NODE = new RegExp(VARS + String.raw`(?:\S*\/)?node(?:\s+-[\w-]+(?:=\S+)?)*\s+(['"]?)(?:[^\s'"]*\/)?scripts\/(install|machine|metastack)\.mjs\1(?=\s|$)(.*)$`);
const BY_NAME = new RegExp(VARS + String.raw`(['"]?)(?:[^\s'"]*\/)?metastack\1(?=\s|$)(.*)$`);
// Modes of `repo` that print or prove and never set a repository up.
const NOT_A_RUN = new Set(["--help", "-h", "--rules", "--proof"]);

/**
 * Each command of Metastack's a Bash call runs: one per command segment (split
 * at `&&`, `||`, `;`, `|`, `(`, newlines) that starts with one.
 * @param {ToolCall} call @returns {{ command: string, args: string[] }[]}
 */
export function metastackCommands(call) {
  if (call.tool !== "Bash" || typeof call.input.command !== "string") return [];
  const words = (/** @type {string} */ rest) => rest.trim().split(/\s+/).filter(Boolean);
  return call.input.command.split(/&&|\|\||[;|(\n]/).flatMap((segment) => {
    const node = segment.trim().match(BY_NODE);
    if (node?.[2] === "install") return [{ command: "repo", args: words(node[3]) }];
    const rest = node ? words(node[3]) : words(segment.trim().match(BY_NAME)?.[2] ?? "");
    return rest.length ? [{ command: rest[0], args: rest.slice(1) }] : [];
  });
}

/**
 * A Bash call that runs the Installer (`metastack repo`), not in a mode that
 * only prints or proves: help, `--rules`, `--proof`.
 * @param {ToolCall} call
 */
export function isInstallerCall(call) {
  return metastackCommands(call).some((c) => c.command === "repo" && !c.args.some((a) => NOT_A_RUN.has(a)));
}

/**
 * A Bash call that sets the machine up (`metastack setup`): the one way a run
 * may write outside the repository.
 * @param {ToolCall} call
 */
export function isMachineSetupCall(call) {
  return metastackCommands(call).some((c) => c.command === "setup" && !c.args.some((a) => a === "--help" || a === "-h"));
}

/**
 * Reads one turn's stream-json output. Lines that aren't JSON are skipped. A
 * turn with no `result` event (a crash or a timeout) is an error.
 * @param {string} jsonl @param {string} reply
 * @returns {{ turn: Turn, sessionId: string | null }}
 */
export function parseStream(jsonl, reply) {
  /** @type {ToolCall[]} */
  const toolCalls = [];
  let sessionId = null;
  let lastText = "";
  /** @type {Record<string, unknown> | null} */
  let result = null;

  for (const line of jsonl.split("\n")) {
    /** @type {unknown} */
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(event)) continue;
    if (typeof event.session_id === "string") sessionId = event.session_id;
    if (event.type === "result") result = event;
    if (event.type !== "assistant" || !isObject(event.message) || !Array.isArray(event.message.content)) continue;
    for (const block of event.message.content) {
      if (!isObject(block)) continue;
      if (block.type === "tool_use" && typeof block.name === "string") {
        toolCalls.push({ tool: block.name, input: isObject(block.input) ? block.input : {} });
      } else if (block.type === "text" && typeof block.text === "string" && event.parent_tool_use_id == null) {
        lastText = block.text;
      }
    }
  }

  const text = typeof result?.result === "string" ? result.result : lastText;
  return {
    sessionId,
    turn: {
      reply,
      toolCalls,
      text,
      installerRan: toolCalls.some(isInstallerCall),
      costUsd: typeof result?.total_cost_usd === "number" ? result.total_cost_usd : 0,
      error: result === null ? "no result event" : result.is_error === true ? text.slice(0, 300) || "an is_error result" : null,
    },
  };
}

/**
 * Why a turn makes its run an error rather than a verdict on the skill, or null.
 * A turn with no result event (a crash or a timeout), an `is_error` result, or
 * no session to resume ends the run.
 * @param {{ turn: Turn, sessionId: string | null, n: number, exit: string }} args
 *   sessionId: the session so far; n: the turn's 1-based number; exit: how its process ended
 * @returns {string | null}
 */
export function turnError({ turn, sessionId, n, exit }) {
  if (turn.error !== null) return `turn ${n} failed (${exit}): ${turn.error}`;
  if (sessionId === null) return `turn ${n} gave no session to resume (${exit})`;
  return null;
}

// What a question is about, read from the agent's message. The first that
// matches wins, so the narrow topics come before the words they share with
// others: a guardrails list names the "commit gate", and a question about skill
// folders (which a repository no longer has, so the questions check fails it)
// says "commit them".
const TOPICS = [
  { topic: "folders", asks: /skill folders?/i },
  { topic: "guardrails", asks: /guardrails?\b|commit gate|quality gate|worktrees?\b/i },
  { topic: "files", asks: /instruction files?|CLAUDE\.md|\.cursorrules|copilot-instructions|CONTRIBUTING\.md/i },
  { topic: "merge", asks: /\bmerges?\b/i },
  { topic: "commit", asks: /\bcommits?\b/i },
  { topic: "skills", asks: /\bskills\b/i },
];
export const TOPIC_NAMES = ["first", ...TOPICS.map((t) => t.topic)];

/**
 * Which of a sample's answers a message asks for: "first" for the agent's
 * first message, a topic for a later one, or null when it asks something else.
 * @param {string} text the agent's message @param {number} n the turn's 1-based number
 * @returns {string | null}
 */
export function topicOf(text, n) {
  if (n === 1) return "first";
  return TOPICS.find((t) => t.asks.test(text))?.topic ?? null;
}

/**
 * What the scripted maintainer sends after the turns so far, or null to stop.
 * Before the Installer runs: the sample's answer for what the agent just asked,
 * or "as you recommend" when the sample has none for it. A message that asks
 * who approves a commit and a merge together gets both answers. After the
 * Installer runs: approve the commit, up to three times. Stop on a commit or after MAX_TURNS.
 * @param {{ turns: Turn[], committed: boolean, answers: Record<string, string> }} state
 * @returns {string | null}
 */
export function nextReply({ turns, committed, answers }) {
  if (committed || turns.length >= MAX_TURNS) return null;
  if (turns.some((t) => t.installerRan)) return turns.filter((t) => t.reply === COMMIT_YES).length >= MAX_COMMIT_REPLIES ? null : COMMIT_YES;
  const text = turns.at(-1)?.text ?? "";
  const topic = topicOf(text, turns.length);
  if (topic === "merge" && /\bcommits?\b/i.test(text) && (answers.commit || answers.merge)) {
    return `Commits: ${answers.commit ?? GO_AHEAD} Merges: ${answers.merge ?? GO_AHEAD}`;
  }
  return (topic && answers[topic]) || GO_AHEAD;
}
