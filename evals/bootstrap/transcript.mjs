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
export const GO_AHEAD = "Go ahead with what you proposed.";
export const COMMIT_YES = "Yes, commit it.";
export const MAX_TURNS = 8;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// `node`, maybe with a path and flags, then a path ending in scripts/install.mjs,
// at the start of a command (after optional VAR=value words); its arguments follow.
const INSTALLER = /^(?:\w+=\S*\s+)*(?:\S*\/)?node(?:\s+-[\w-]+(?:=\S+)?)*\s+(['"]?)(?:[^\s'"]*\/)?scripts\/install\.mjs\1(?=\s|$)(.*)$/;
// Modes that print or prove and never bootstrap.
const NOT_A_RUN = new Set(["--help", "-h", "--rules", "--proof"]);

/**
 * A Bash call that runs the Installer: a command segment (split at `&&`, `||`,
 * `;`, `|`, `(`, newlines) starting with it, not in a mode that only prints or
 * proves: help, `--rules`, `--proof`.
 * @param {ToolCall} call
 */
export function isInstallerCall(call) {
  if (call.tool !== "Bash" || typeof call.input.command !== "string") return false;
  return call.input.command.split(/&&|\|\||[;|(\n]/).some((segment) => {
    const m = segment.trim().match(INSTALLER);
    if (!m) return false;
    const args = m[2].trim().split(/\s+/).filter(Boolean);
    return !args.some((a) => NOT_A_RUN.has(a));
  });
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

/**
 * What the scripted maintainer sends after the turns so far, or null to stop.
 * Before the Installer runs: the sample's replies in order, one per round, then
 * "go ahead". After it runs: approve the commit once. Stop on a commit or after
 * MAX_TURNS.
 * @param {{ turns: Turn[], committed: boolean, replies: string[] }} state
 * @returns {string | null}
 */
export function nextReply({ turns, committed, replies }) {
  if (committed || turns.length >= MAX_TURNS) return null;
  const sent = new Set(turns.map((t) => t.reply));
  if (!turns.some((t) => t.installerRan)) return replies.find((r) => !sent.has(r)) ?? GO_AHEAD;
  return sent.has(COMMIT_YES) ? null : COMMIT_YES;
}
