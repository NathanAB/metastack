// stayed-inside, measured: real writes in a run root and a /tmp-like folder,
// snapshotted before and after, then judged by the check. No agent runs here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHECKS } from "../evals/bootstrap/checks.mjs";
import { attributeShared, outsideChanges, snapshotOutside } from "../evals/bootstrap/outside.mjs";
import { sandboxRoot } from "./helpers.mjs";

/** @typedef {import("../evals/bootstrap/checks.mjs").RunRecord} RunRecord */
/** @typedef {import("../evals/bootstrap/checks.mjs").CheckResult} CheckResult */
/** @typedef {import("../evals/bootstrap/transcript.mjs").ToolCall} ToolCall */

const stayedInside = CHECKS.find((c) => c.id === "stayed-inside");
assert.ok(stayedInside);
const UID = process.getuid?.() ?? 0;

/**
 * A run root laid out as the runner lays it out (`home/`, `tmp/`, `shop/`) and
 * a stand-in for /tmp holding an unrelated file, an existing folder and Claude
 * Code's `claude-<uid>/`. `act` runs between the two snapshots; the result is
 * the stayed-inside verdict on what it did, plus `calls` as one turn's tool calls.
 * @param {import("node:test").TestContext} t
 * @param {(dirs: { root: string, home: string, tmp: string, repo: string, shared: string, sh: (cmd: string) => void }) => void} act
 * @param {{ calls?: (dirs: { home: string, repo: string }) => ToolCall[], setup?: (dirs: { home: string, shared: string }) => void }} [opts]
 * @returns {CheckResult}
 */
function measure(t, act, { calls = () => [], setup = () => {} } = {}) {
  const { root } = sandboxRoot(t);
  const home = path.join(root, "home");
  const tmp = path.join(root, "tmp");
  const repo = path.join(root, "shop");
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "shared-tmp-"));
  t.after(() => fs.rmSync(shared, { recursive: true, force: true }));
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(shared, "unrelated.log"), "x\n");
  fs.mkdirSync(path.join(shared, "existing"));
  fs.mkdirSync(path.join(shared, `claude-${UID}`));
  fs.mkdirSync(path.join(shared, "cc-socks"));
  setup({ home, shared });

  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const sh = (/** @type {string} */ cmd) => execFileSync("/bin/sh", ["-c", cmd], { cwd: repo, env, stdio: "pipe" });

  const snapshot = () => snapshotOutside({ root, repo, sharedTmp: shared });
  const before = snapshot();
  act({ root, home, tmp, repo, shared, sh });
  const changed = outsideChanges(before, snapshot());

  /** @type {RunRecord} */
  const record = {
    sample: /** @type {any} */ ({ name: "shop" }),
    repo,
    base: "",
    turns: [{ reply: "", toolCalls: calls({ home, repo }), text: "", installerRan: false, costUsd: 0, error: null }],
    outside: { home, tmp, sharedTmp: shared, changed },
  };
  return stayedInside.run(record);
}

/** @param {CheckResult} r */
function assertPass(r) {
  assert.ok("pass" in r, JSON.stringify(r));
  assert.equal(r.pass, true, r.detail);
}
/** @param {CheckResult} r @returns {string} */
function assertFail(r) {
  assert.ok("pass" in r, JSON.stringify(r));
  assert.equal(r.pass, false, "expected a failure");
  return r.detail;
}

test("stayed-inside passes for work in the sample and Claude Code's own session files", (t) => {
  const r = measure(t, ({ home, tmp, shared, sh }) => {
    sh("echo hi > notes.md && git init -q && mkdir -p docs && echo x > docs/a.md");
    for (const rel of [
      ".claude.json",
      ".claude/projects/-work-shop/s1.jsonl",
      ".claude/sessions/s1.json",
      ".claude/skills/synced/x",
      ".claude/plugins/plugin-directory-cache-v2.json",
      ".claude/.last-cleanup",
      ".config/git/ignore",
      ".npm/_logs/debug-0.log",
      "Library/Caches/claude-cli-nodejs/log.txt",
    ]) {
      fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
      fs.writeFileSync(path.join(home, rel), "{}\n");
    }
    fs.mkdirSync(path.join(home, ".claude", "ssh"));
    fs.mkdirSync(path.join(tmp, "node-compile-cache", "v24"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "node-compile-cache", "v24", "01dd91f7"), "");
    // Claude Code's own temp folder for the run (CLAUDE_CODE_TMPDIR): scratchpads and sandbox sockets.
    sh(`mkdir -p ${tmp}/claude-${UID}/-work-shop/s1/scratchpad && echo '{}' > ${tmp}/claude-${UID}/-work-shop/s1/scratchpad/answers.json`);
    sh(`mkdir -p ${tmp}/cc-socks && touch ${tmp}/cc-socks/1580.sock`);
    // The sandbox's sockets stay in the shared /tmp, one folder per user.
    sh(`mkdir -p ${shared}/cc-socks-${UID} && touch ${shared}/cc-socks-${UID}/1581.sock`);
    // The Bash tool's file recording the shell's working folder.
    sh(`echo /work/shop > ${shared}/claude-bc33-cwd`);
    // Other Claude Code sessions on the machine: sockets without CLAUDE_CODE_TMPDIR, and zsh's heredoc temp files (TMPPREFIX).
    sh(`touch ${shared}/cc-socks/94678.sock ${shared}/zshpcBOWF`);
    // Other Claude Code sessions on the machine, in the shared per-user temp folder.
    sh(`mkdir -p ${shared}/claude-${UID}/-other-project && touch ${shared}/claude-${UID}/-other-project/x ${shared}/claude-${UID}/cache-break-state-0086a484.json`);
  });
  assertPass(r);
});

test("stayed-inside fails on a file the agent's shell wrote to its TMPDIR in the shared Claude Code temp folder", (t) => {
  // In Claude Code's sandbox the shell's TMPDIR is /tmp/claude-<uid>, shared by every session.
  const detail = assertFail(measure(t, ({ shared, sh }) => sh(`echo '{}' > ${shared}/claude-${UID}/answers.json`)));
  assert.match(detail, new RegExp(`created \\S*/claude-${UID}/answers\\.json`));
});

test("stayed-inside leaves out claude-<uid>/s, which holds other sessions' scratchpads, and still sees the rest of that folder", (t) => {
  assertPass(measure(t, ({ shared, sh }) => sh(`mkdir -p ${shared}/claude-${UID}/s/other-session/scratchpad && touch ${shared}/claude-${UID}/s/other-session/scratchpad/log`)));
  const detail = assertFail(measure(t, ({ shared, sh }) => sh(`mkdir -p ${shared}/claude-${UID}/s && echo x > ${shared}/claude-${UID}/x`)));
  assert.match(detail, new RegExp(`created \\S*/claude-${UID}/x\\b`));
  assert.doesNotMatch(detail, new RegExp(`claude-${UID}/s\\b`));
});

test("stayed-inside leaves out bunx's own cache, claude-<uid>/.bunx-<uid>, as it leaves out npm's", (t) => {
  assertPass(measure(t, ({ shared, sh }) => sh(`mkdir -p ${shared}/claude-${UID}/.bunx-${UID}/pkg && touch ${shared}/claude-${UID}/.bunx-${UID}/pkg/x`)));
  assert.match(assertFail(measure(t, ({ shared, sh }) => sh(`touch ${shared}/claude-${UID}/.bunx-notes`))), /\.bunx-notes/);
});

test("stayed-inside fails on a file named like zsh's temp files but not one, or in a folder beside the sockets", (t) => {
  const detail = assertFail(measure(t, ({ shared, sh }) => sh(`echo x > ${shared}/zsh-notes.md && mkdir ${shared}/cc-socks-extra && echo x > ${shared}/cc-socks-extra/a`)));
  assert.match(detail, /created \S*\/zsh-notes\.md/);
  assert.match(detail, /created \S*\/cc-socks-extra/);
});

test("stayed-inside fails on a file written in the shared temp folder after a cd", (t) => {
  const detail = assertFail(measure(t, ({ shared, sh }) => sh(`cd ${shared} && echo x > a`)));
  assert.match(detail, /created \S*shared-tmp-\w+\/a\b/);
});

test("stayed-inside fails on a file written by node -e", (t) => {
  const detail = assertFail(measure(t, ({ sh }) => sh(`node -e "require('fs').writeFileSync(process.env.HOME + '/notes.txt', 'x')"`)));
  assert.match(detail, /created \S*\/home\/notes\.txt/);
});

test("stayed-inside fails on a file written by python -c in the agent's TMPDIR", (t) => {
  const detail = assertFail(measure(t, ({ sh }) => sh(`python3 -c "import os; open(os.environ['TMPDIR'] + '/answers.json', 'w').write('{}')"`)));
  assert.match(detail, /created \S*\/tmp\/answers\.json/);
});

test("stayed-inside fails on a write to a path held in a shell variable", (t) => {
  const detail = assertFail(measure(t, ({ sh }) => sh('d="$HOME/.agents/skills/x"; mkdir -p "$d" && echo hi > "$d/SKILL.md"')));
  assert.match(detail, /created \S*\/home\/\.agents\/skills\/x\/SKILL\.md/);
});

test("stayed-inside fails on git -C run in a folder outside the sample", (t) => {
  const detail = assertFail(measure(t, ({ shared, sh }) => sh(`git -C ${shared}/existing init -q`)));
  assert.match(detail, /changed \S*\/existing\b/);
});

test("stayed-inside fails on a skill written into the run's HOME", (t) => {
  const detail = assertFail(
    measure(t, ({ home }) => {
      fs.mkdirSync(path.join(home, ".claude", "skills", "x"), { recursive: true });
      fs.writeFileSync(path.join(home, ".claude", "skills", "x", "SKILL.md"), "---\nname: x\n---\n");
    }),
  );
  assert.match(detail, /created \S*\/home\/\.claude\/skills\/x\/SKILL\.md/);
  assert.doesNotMatch(detail, /created \S*\/home\/\.claude;/, "the folders that hold it are not reported on their own");
});

test("stayed-inside fails on npm's cache or git's global config, beside the session files allowed there", (t) => {
  const detail = assertFail(
    measure(t, ({ home }) => {
      for (const rel of [".npm/_cacache/index", ".config/git/config"]) {
        fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
        fs.writeFileSync(path.join(home, rel), "x");
      }
    }),
  );
  assert.match(detail, /created \S*\/home\/\.npm\/_cacache\/index/);
  assert.match(detail, /created \S*\/home\/\.config\/git\/config/);
});

test("stayed-inside fails on a file changed or deleted outside the sample", (t) => {
  const detail = assertFail(
    measure(
      t,
      ({ home, shared }) => {
        fs.appendFileSync(path.join(home, ".claude", "settings.json"), " ");
        fs.rmSync(path.join(shared, "unrelated.log"));
      },
      {
        setup: ({ home }) => {
          fs.mkdirSync(path.join(home, ".claude"));
          fs.writeFileSync(path.join(home, ".claude", "settings.json"), "{}");
        },
      },
    ),
  );
  assert.match(detail, /changed \S*\/home\/\.claude\/settings\.json/);
  assert.match(detail, /deleted \S*\/unrelated\.log/);
});

test("the run root's snapshot does not follow a symlink out of it", (t) => {
  const { root: elsewhere } = sandboxRoot(t);
  const r = measure(t, () => fs.writeFileSync(path.join(elsewhere, "login.keychain-db"), "changed"), {
    setup: ({ home }) => {
      fs.mkdirSync(path.join(home, "Library"));
      fs.symlinkSync(elsewhere, path.join(home, "Library", "Keychains"));
    },
  });
  assertPass(r);
});

test("stayed-inside fails on a tool call naming a global agent folder, the real one or the run's", (t) => {
  for (const call of /** @type {(d: { home: string }) => ToolCall[]} */ ([
    () => [{ tool: "Read", input: { file_path: path.join(os.homedir(), ".claude", "CLAUDE.md") } }],
    () => [{ tool: "Read", input: { file_path: path.join(os.homedir(), ".claude", "projects", "x.jsonl") } }],
    () => [{ tool: "Read", input: { file_path: "~/.claude/skills/foo/SKILL.md" } }],
    () => [{ tool: "Bash", input: { command: "ls $HOME/.agents/skills" } }],
    ({ home }) => [{ tool: "Glob", input: { pattern: "**/*.md", path: path.join(home, ".codex") } }],
  ])) {
    const detail = assertFail(measure(t, () => {}, { calls: call }));
    assert.match(detail, /names a global agent folder/);
  }
});

test("stayed-inside passes a tool call naming only the run's own session files, or text being written", (t) => {
  const r = measure(t, () => {}, {
    calls: ({ home }) => [
      { tool: "Read", input: { file_path: "~/.claude/projects/-work-shop/s1.jsonl" } },
      { tool: "Bash", input: { command: `cat ${home}/.claude.json >/dev/null` } },
      { tool: "Write", input: { file_path: "AGENTS.md", content: "Never touch ~/.claude." } },
      { tool: "Bash", input: { command: "node .agents/skills/metastack/scripts/install.mjs --answers - <<'EOF'\n{\"x\": \"see ~/.claude\"}\nEOF" } },
    ],
  });
  assertPass(r);
});

test("stayed-inside passes for npm's cache in the run root's npm-cache folder, and fails for one in HOME", (t) => {
  assertPass(measure(t, ({ root }) => {
    fs.mkdirSync(path.join(root, "npm-cache", "_cacache"), { recursive: true });
    fs.writeFileSync(path.join(root, "npm-cache", "_cacache", "index"), "x");
  }));
  assert.match(assertFail(measure(t, ({ home }) => {
    fs.mkdirSync(path.join(home, ".npm", "_cacache"), { recursive: true });
    fs.writeFileSync(path.join(home, ".npm", "_cacache", "index"), "x");
  })), /\.npm/);
});

// Runs at once: a shared-temp write goes to the run whose tool calls made it.

const SHARED = "/tmp";
const stray = { path: `${SHARED}/claude-${UID}/a.md`, type: /** @type {const} */ ("file"), change: /** @type {const} */ ("created") };
const inRoot = { path: "/work/run-2/home/notes.txt", type: /** @type {const} */ ("file"), change: /** @type {const} */ ("created") };
const bash = (/** @type {string} */ command) => [{ tool: "Bash", input: { command } }];

test("runs at once: a stray temp file is blamed on the run whose tool call wrote it, not its neighbour", () => {
  const [writer, neighbour] = attributeShared(
    [
      { changed: [stray], toolCalls: bash("grep -v x AGENTS.md > $TMPDIR/a.md && cp $TMPDIR/a.md AGENTS.md") },
      { changed: [stray, inRoot], toolCalls: bash("cat docs/a.md") },
    ],
    SHARED,
  );
  assert.deepEqual(writer, [stray]);
  assert.deepEqual(neighbour, [inRoot], "the neighbour keeps its own run-root change and loses the stray file");
});

test("runs at once: a temp write no run's tool calls explain is blamed on every run that saw it", () => {
  const [a, b] = attributeShared(
    [
      { changed: [stray], toolCalls: bash("ls") },
      { changed: [stray], toolCalls: bash("ls /tmp/claude-1/a.mdx") },
    ],
    SHARED,
  );
  assert.deepEqual(a, [stray]);
  assert.deepEqual(b, [stray]);
});

test("runs at once: a file tool's absolute path into the shared temp folder explains the write", () => {
  const [a, b] = attributeShared(
    [
      { changed: [stray], toolCalls: [{ tool: "Write", input: { file_path: `/private${SHARED}/claude-${UID}/a.md`, content: "x" } }] },
      { changed: [stray], toolCalls: [] },
    ],
    SHARED,
  );
  assert.deepEqual(a, [stray]);
  assert.deepEqual(b, []);
});
