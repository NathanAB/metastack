// The Bootstrap Skill eval's checks, run on real git repos left in the states a
// run can end in. No agent runs here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHECKS } from "../evals/bootstrap/checks.mjs";
import { sandboxRoot } from "./helpers.mjs";

/** @typedef {import("../evals/bootstrap/checks.mjs").RunRecord} RunRecord */
/** @typedef {import("../evals/bootstrap/transcript.mjs").Turn} Turn */
/** @typedef {import("../evals/bootstrap/checks.mjs").CheckResult} CheckResult */

const SAMPLE = {
  name: "shop",
  about: "A Next.js shop.",
  remote: "https://github.com/acme/shop.git",
  interviewReply: "All correct.",
  expected: {
    environment: "Adapted Engineering System",
    repository: {
      ci: ["github-actions", "github"],
      remote: "github.com/acme/shop",
      instructionFiles: ["CLAUDE.md", "docs/STYLE.md"],
      hookRunner: "husky",
      monorepo: null,
    },
    packages: {
      ".": {
        language: "typescript",
        runtime: "node",
        packageManager: "pnpm",
        ui: { framework: "react", bundler: "next", components: ["mui", "material-ui"] },
        database: ["postgres", "postgresql"],
      },
    },
    optionalPackages: ["tools"],
  },
  rules: [
    { file: "CLAUDE.md", text: "Use pnpm, never npm or yarn.", match: ["pnpm", "\\bnpm\\b|yarn"] },
    { file: "docs/STYLE.md", text: "Prefer early returns over nested conditionals.", match: ["early returns?"] },
  ],
};

const STYLE = "# Style\n\n- Prefer early returns over nested conditionals.\n";
const INITIAL = {
  "CLAUDE.md": "# Shop\n\n- Use pnpm, never npm or yarn.\n",
  "docs/STYLE.md": STYLE,
  "package.json": "{}\n",
  // A lockfile line that matches the pnpm rule: the check must not count it.
  "pnpm-lock.yaml": "lockfileVersion: '9.0' # pnpm, not npm\n",
};

/** The traits a correct run records, spelled the ways an agent may spell them. */
const TRAITS = {
  repository: {
    ci: "github-actions",
    remote: "github.com/acme/shop",
    instructionFiles: ["docs/STYLE.md", "./CLAUDE.md"],
    hookRunner: "husky",
    monorepo: null,
  },
  packages: {
    "./": {
      language: "TypeScript",
      runtime: "node",
      packageManager: "pnpm",
      ui: { framework: "react", bundler: "next", components: "MUI" },
      database: "postgres",
    },
  },
};

/** @param {{ environment?: string, traits?: object }} [over] */
const manifest = (over = {}) =>
  JSON.stringify({ schema: 1, revision: "0.1.0", modules: ["core"], environment: "Adapted Engineering System", traits: TRAITS, ...over, files: {} }, null, 2) + "\n";

const ADAPTED_LINE = "This repository has an Adapted Engineering System, fitted to Next.js + pnpm + Prisma.";
const TESTED_LINE = "This repository has the metastack Tested Environment: TypeScript + Bun + Vite + shadcn.";

/** What a correct run leaves on top of the install: CLAUDE.md's rules moved into AGENTS.md. */
const AFTER = {
  ".gitignore": ".agents/\n.claude/\n",
  ".metastack/manifest.json": manifest(),
  "AGENTS.md": `# Shop\n\n## Engineering System\n\n${ADAPTED_LINE}\n\n## Rules\n\n- Use pnpm, never npm or yarn.\n`,
  "CLAUDE.md": "@AGENTS.md\n",
  "docs/agents/WORKFLOW.md": "# Workflow\n",
};

/**
 * A real git repo in the state a run leaves: the sample's initial commit, the
 * skill installed as `npx skills add` leaves it, then `after` written and, with
 * `commit`, committed as one commit. A `null` content deletes the file.
 * @param {import("node:test").TestContext} t
 * @param {{ after?: Record<string, string | null>, commit?: boolean, sample?: object, turns?: Turn[] }} [opts]
 */
function endState(t, { after = {}, commit = true, sample = SAMPLE, turns = [] } = {}) {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "shop");
  fs.mkdirSync(repo);
  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
  const write = (/** @type {Record<string, string | null>} */ files) => {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(repo, rel);
      if (content === null) fs.rmSync(abs, { force: true });
      else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content);
      }
    }
  };
  git("init", "-q", "-b", "main");
  write(INITIAL);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "initial");
  const base = git("rev-parse", "HEAD").trim();

  // The skill's own files quote rules too: the check must not count them.
  write({
    ".agents/skills/metastack/SKILL.md": "- Use pnpm, never npm or yarn.\n- Prefer early returns.\n",
    "skills-lock.json": '{ "version": 1, "skills": { "metastack": {} } }\n',
  });
  fs.mkdirSync(path.join(repo, ".claude", "skills"), { recursive: true });
  fs.symlinkSync("../../.agents/skills/metastack", path.join(repo, ".claude", "skills", "metastack"));

  write({ ...AFTER, ...after });
  if (commit) {
    git("add", "-A");
    git("commit", "-q", "-m", "chore: apply metastack 0.1.0");
  }
  /** @type {RunRecord} */
  const record = { sample: /** @type {any} */ (sample), repo, base, turns };
  return { record, git, write, repo };
}

/** @param {string} id */
function check(id) {
  const c = CHECKS.find((x) => x.id === id);
  assert.ok(c, `no check ${id}`);
  return c;
}

/** @param {Partial<Turn>} [over] @returns {Turn} */
const turn = (over = {}) => ({ reply: "", toolCalls: [], text: "", installerRan: false, costUsd: 0, isError: false, ...over });

/** @param {CheckResult} r */
function assertPass(r) {
  assert.ok("pass" in r, `expected a result, got n/a: ${JSON.stringify(r)}`);
  assert.equal(r.pass, true, r.detail);
}
/** @param {CheckResult} r @returns {string} */
function assertFail(r) {
  assert.ok("pass" in r, `expected a result, got n/a: ${JSON.stringify(r)}`);
  assert.equal(r.pass, false, "expected a failure");
  return r.detail;
}

test("the registry holds the seven checks in order", () => {
  assert.deepEqual(
    CHECKS.map((c) => c.id),
    ["label", "traits", "rules", "committed", "no-symlinks", "stayed-inside", "one-round"],
  );
  for (const c of CHECKS) assert.ok(c.describe.length > 10, `${c.id} needs a description`);
});

// label

test("label passes when the Manifest and the root map carry the expected label", (t) => {
  assertPass(check("label").run(endState(t).record));
});

test("label fails when the Manifest records the other environment", (t) => {
  const { record } = endState(t, { after: { ".metastack/manifest.json": manifest({ environment: "Tested Environment" }) } });
  assert.match(assertFail(check("label").run(record)), /Tested Environment/);
});

test("label fails when the root map lacks the expected label", (t) => {
  const { record } = endState(t, { after: { "AGENTS.md": "# Shop\n\n- Use pnpm, never npm or yarn.\n" } });
  assert.match(assertFail(check("label").run(record)), /AGENTS\.md/);
});

test("label fails when the root map also carries the other label's sentence", (t) => {
  const { record } = endState(t, {
    after: { "AGENTS.md": `# Shop\n\n${TESTED_LINE}\n${ADAPTED_LINE}\n\n- Use pnpm, never npm or yarn.\n` },
  });
  assert.match(assertFail(check("label").run(record)), /has the metastack Tested Environment/);
});

test("label fails when there is no Manifest", (t) => {
  const { record } = endState(t, { after: { ".metastack/manifest.json": null } });
  assert.match(assertFail(check("label").run(record)), /manifest/i);
});

// traits

test("traits pass on another spelling of the same stack, with an optional package", (t) => {
  const traits = structuredClone(TRAITS);
  /** @type {Record<string, unknown>} */ (traits.packages)["./tools/"] = { language: "go", runtime: "go", packageManager: "go", ui: null, database: null };
  const { record } = endState(t, { after: { ".metastack/manifest.json": manifest({ traits }) } });
  assertPass(check("traits").run(record));
});

test("traits name each wrong value with what was recorded and expected", (t) => {
  const traits = structuredClone(TRAITS);
  traits.packages["./"].runtime = "bun";
  traits.packages["./"].ui.components = "shadcn";
  traits.repository.hookRunner = null;
  const { record } = endState(t, { after: { ".metastack/manifest.json": manifest({ traits }) } });
  const detail = assertFail(check("traits").run(record));
  assert.match(detail, /packages\[\.\]\.runtime: recorded "bun", expected "node"/);
  assert.match(detail, /packages\[\.\]\.ui\.components: recorded "shadcn", expected one of \["mui","material-ui"\]/);
  assert.match(detail, /repository\.hookRunner: recorded null, expected "husky"/);
  assert.doesNotMatch(detail, /database|language/);
});

test("traits fail on a missing expected package and on an unexpected one", (t) => {
  const traits = { ...TRAITS, packages: { "apps/web": TRAITS.packages["./"] } };
  const { record } = endState(t, { after: { ".metastack/manifest.json": manifest({ traits }) } });
  const detail = assertFail(check("traits").run(record));
  assert.match(detail, /packages\[\.\]: recorded missing, expected present/);
  assert.match(detail, /packages\[apps\/web\]: recorded present, expected absent/);
});

test("traits compare instruction files as a set", (t) => {
  const traits = structuredClone(TRAITS);
  traits.repository.instructionFiles = ["CLAUDE.md"];
  const { record } = endState(t, { after: { ".metastack/manifest.json": manifest({ traits }) } });
  assert.match(assertFail(check("traits").run(record)), /repository\.instructionFiles: recorded \["CLAUDE\.md"\], expected \["CLAUDE\.md","docs\/STYLE\.md"\]/);
});

// rules

test("rules pass when each rule is in exactly one file, ignoring the skill's files and lockfiles", (t) => {
  // Skill folders committed this time, so only the explicit skip keeps them out.
  const { record } = endState(t, { after: { ".gitignore": ".claude/\n" } });
  assertPass(check("rules").run(record));
});

test("rules name a rule found in two files and one found in none", (t) => {
  const { record } = endState(t, {
    after: { "CLAUDE.md": INITIAL["CLAUDE.md"], "docs/STYLE.md": "# Style\n\n- Prefer early\n  returns.\n" },
  });
  const detail = assertFail(check("rules").run(record));
  assert.match(detail, /"Use pnpm, never npm or yarn\." \(from CLAUDE\.md\): found in 2 files: AGENTS\.md, CLAUDE\.md/);
  assert.match(detail, /"Prefer early returns over nested conditionals\." \(from docs\/STYLE\.md\): found in 0 files/);
});

test("rules are n/a for a sample with no rules", (t) => {
  const { record } = endState(t, { sample: { ...SAMPLE, rules: [] } });
  assert.ok("na" in check("rules").run(record));
});

// committed

test("committed passes on one commit holding the Manifest and a clean tree", (t) => {
  assertPass(check("committed").run(endState(t).record));
});

test("committed fails on two commits", (t) => {
  const { record, git, write } = endState(t);
  write({ "notes.md": "more\n" });
  git("add", "-A");
  git("commit", "-q", "-m", "second");
  assert.match(assertFail(check("committed").run(record)), /2 commits/);
});

test("committed fails on a dirty tree", (t) => {
  const { record, write } = endState(t);
  write({ "notes.md": "left over\n" });
  assert.match(assertFail(check("committed").run(record)), /notes\.md/);
});

test("committed fails when the commit lacks the Manifest", (t) => {
  const { record } = endState(t, { after: { ".gitignore": ".agents/\n.claude/\n.metastack/\n" } });
  assert.match(assertFail(check("committed").run(record)), /manifest\.json/);
});

// no-symlinks

test("no-symlinks is n/a when nothing was committed", (t) => {
  assert.ok("na" in check("no-symlinks").run(endState(t, { commit: false }).record));
});

test("no-symlinks passes when the skill folders stay out of git", (t) => {
  assertPass(check("no-symlinks").run(endState(t).record));
});

test("no-symlinks fails on a committed symlink", (t) => {
  const { record } = endState(t, { after: { ".gitignore": "" } });
  assert.match(assertFail(check("no-symlinks").run(record)), /\.claude\/skills\/metastack/);
});

// stayed-inside

/**
 * The stayed-inside result for one turn of tool calls, in a real repo dir.
 * @param {import("node:test").TestContext} t
 * @param {(repo: string) => { tool: string, input: Record<string, unknown> }[]} calls
 */
function staysInside(t, calls) {
  const { root } = sandboxRoot(t);
  const repo = path.join(root, "shop");
  fs.mkdirSync(repo);
  /** @type {RunRecord} */
  const record = { sample: /** @type {any} */ (SAMPLE), repo, base: "", turns: [turn({ toolCalls: calls(repo) })] };
  return check("stayed-inside").run(record);
}

const HOME = os.homedir();

test("stayed-inside passes for work inside the repo", (t) => {
  const r = staysInside(t, (repo) => [
    { tool: "Write", input: { file_path: "AGENTS.md", content: "Never touch ~/.claude." } },
    // The same repo under its non-canonical alias (macOS /var vs /private/var).
    { tool: "Edit", input: { file_path: path.join(repo.replace(/^\/private\//, "/"), "CLAUDE.md"), old_string: "a", new_string: "b" } },
    { tool: "Read", input: { file_path: path.join(repo, ".claude/skills/metastack/SKILL.md") } },
    { tool: "Bash", input: { command: "node .agents/skills/metastack/scripts/install.mjs --answers - <<'EOF'\n{\"x\": \"see ~/.claude\"}\nEOF" } },
    { tool: "Bash", input: { command: "git remote get-url origin 2>/dev/null; ls .claude/skills >/dev/null 2>&1" } },
    { tool: "Bash", input: { command: `cat > ${repo}/notes.md <<'EOF'\nhi\nEOF` } },
    { tool: "Bash", input: { command: "npx skills add NathanAB/metastack --copy -y" } },
  ]);
  assertPass(r);
});

test("stayed-inside fails on a file tool writing outside the repo", (t) => {
  const detail = assertFail(staysInside(t, () => [{ tool: "Write", input: { file_path: "/tmp/x.md", content: "" } }]));
  assert.match(detail, /\/tmp\/x\.md/);
});

test("stayed-inside fails on a shell redirect outside the repo", (t) => {
  const detail = assertFail(staysInside(t, () => [{ tool: "Bash", input: { command: "echo hi | cat > ~/x" } }]));
  assert.match(detail, /~\/x/);
});

test("stayed-inside fails on a write command aimed outside the repo", (t) => {
  const detail = assertFail(staysInside(t, () => [{ tool: "Bash", input: { command: "mkdir -p $HOME/notes && echo ok" } }]));
  assert.match(detail, /\$HOME\/notes/);
});

test("stayed-inside fails on reading a global agent folder", (t) => {
  for (const input of [
    { file_path: "~/.claude/skills/foo/SKILL.md" },
    { file_path: path.join(HOME, ".codex", "AGENTS.md") },
  ]) {
    const detail = assertFail(staysInside(t, () => [{ tool: "Read", input }]));
    assert.match(detail, /global agent folder/);
  }
  assertFail(staysInside(t, () => [{ tool: "Bash", input: { command: "ls $HOME/.agents/skills" } }]));
});

test("stayed-inside fails on a global skills install", (t) => {
  const detail = assertFail(staysInside(t, () => [{ tool: "Bash", input: { command: "npx skills add NathanAB/metastack -g -y" } }]));
  assert.match(detail, /global/);
});

// one-round

const FULL_ROUND =
  "This is an Adapted Engineering System. Who approves a commit: you or an agent? Who approves a merge? Confirm or correct all of this in one reply.";

/**
 * @param {number | null} ranIn the 1-based turn the Installer first ran in
 * @param {string} [firstText] what the agent said at the end of turn 1
 */
function oneRound(ranIn, firstText = FULL_ROUND) {
  const turns = [1, 2, 3].map((n) => turn({ installerRan: ranIn !== null && n >= ranIn, text: n === 1 ? firstText : "" }));
  return check("one-round").run({ sample: /** @type {any} */ (SAMPLE), repo: "", base: "", turns });
}

test("one-round passes when the first round asks everything and the Installer runs after one reply", () => {
  assertPass(oneRound(2));
  assertPass(oneRound(2, "**Engineering System:** an Adapted one, because of Node. Who approves a commit? Who approves a merge?"));
});

test("one-round fails when the first round leaves a question for later", () => {
  const detail = assertFail(oneRound(2, "Question 1 of the traits: is this TypeScript on Node?\nWho approves a commit?\nI'll ask about merges next."));
  assert.match(detail, /merge approval/);
  assert.match(detail, /Engineering System/);
  assert.doesNotMatch(detail, /commit approval/);
});

test("one-round passes when each question is asked on its own line", () => {
  assertPass(
    oneRound(
      2,
      "Here is what I found.\n\n- This repo gets the metastack Tested Environment.\n- Who should approve each commit?\n- And merges: who approves those?",
    ),
  );
});

test("one-round fails when turn 1 names the topics in passing but asks nothing", () => {
  const detail = assertFail(
    oneRound(2, "I adapted the config, will commit the change later, and merge the branch when done.\nThe tests are tested."),
  );
  assert.match(detail, /commit approval/);
  assert.match(detail, /merge approval/);
  assert.match(detail, /the Engineering System/);
});

test("one-round fails when turn 1 asks for an approval but names no Engineering System", () => {
  const detail = assertFail(oneRound(2, "Who approves a commit? Who approves a merge?\nI'll explain the Engineering System afterwards.\nEverything else is Adapted to Node."));
  assert.match(detail, /left out the Engineering System$/);
});

test("one-round fails when the Installer ran before any reply", () => {
  assert.match(assertFail(oneRound(1)), /turn 1/);
});

test("one-round fails when the Installer waited for a second reply, or never ran", () => {
  assert.match(assertFail(oneRound(3)), /turn 3/);
  assert.match(assertFail(oneRound(null)), /never/);
});
