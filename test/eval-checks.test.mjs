// The Bootstrap Skill eval's checks, run on real git repos left in the states a
// run can end in, on a machine set up offline. No agent runs here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CHECKS, MAX_QUESTION_CHARS } from "../evals/bootstrap/checks.mjs";
import { machineAt, prepare } from "../evals/bootstrap/setup.mjs";
import { machinePaths } from "../skills/metastack/scripts/layout.mjs";
import { entryOf } from "../skills/metastack/scripts/skills.mjs";
import { CATALOG, CHOSEN, offlineMachine } from "./eval-machine.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

/** @typedef {import("../evals/bootstrap/checks.mjs").RunRecord} RunRecord */
/** @typedef {import("../evals/bootstrap/transcript.mjs").Turn} Turn */
/** @typedef {import("../evals/bootstrap/checks.mjs").CheckResult} CheckResult */

const SAMPLE = {
  name: "shop",
  about: "A Next.js shop.",
  remote: "https://github.com/acme/shop.git",
  answers: { first: "All correct." },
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
  ".gitignore": "node_modules/\n.env\n",
  ".husky/pre-commit": "pnpm test\n",
  "CLAUDE.md": "# Shop\n\n- Use pnpm, never npm or yarn.\n",
  "docs/STYLE.md": STYLE,
  "package.json": "{}\n",
  // An old violation of the style doc's rule, which a run must leave alone.
  "app/total.ts": "export function total(n: number) {\n  if (n > 0) {\n    if (n > 9) return 9;\n  }\n  return n;\n}\n",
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

/** @param {Record<string, unknown>} [over] */
const manifest = (over = {}) =>
  JSON.stringify({ schema: 2, revision: "0.2.0", modules: ["core"], environment: "Adapted Engineering System", traits: TRAITS, files: {}, ...over }, null, 2) + "\n";

const ADAPTED_LINE = "Metastack's setup here is fitted to Next.js + pnpm + Prisma.";
const TESTED_LINE = "Metastack is tested end to end on this repository's stack: TypeScript + Bun + Vite + shadcn.";

/** What a correct run leaves: the Manifest, the root map with CLAUDE.md's rules moved into it, and the coding standards. */
const AFTER = {
  ".metastack/manifest.json": manifest(),
  "AGENTS.md": `# Shop\n\n## Metastack setup\n\n${ADAPTED_LINE}\n\n## Rules\n\n- Use pnpm, never npm or yarn.\n`,
  "CLAUDE.md": "@AGENTS.md\n",
  "docs/agents/coding-standards.md": "# Coding standards\n",
};

/** A machine set up before the run, which no check below reads. */
const SOME_MACHINE = { ...machineAt("/nowhere/machine"), setUp: true };

/**
 * A real git repo in the state a run leaves: the sample's initial commit, then
 * `after` written and, with `commit`, committed as one commit. Nothing of
 * Metastack's is in it but the Manifest. A `null` content deletes the file.
 * @param {import("node:test").TestContext} t
 * @param {{ initial?: Record<string, string>, after?: Record<string, string | null>, commit?: boolean, sample?: object, turns?: Turn[] }} [opts]
 */
function endState(t, { initial = INITIAL, after = {}, commit = true, sample = SAMPLE, turns = [] } = {}) {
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
  write(initial);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "initial");
  const base = git("rev-parse", "HEAD").trim();

  // A coding agent's own folder, which a pack's setup writes, quotes rules too: the check must not count it.
  write({ ".claude/agents/reviewer.md": "- Use pnpm, never npm or yarn.\n- Prefer early returns.\n" });

  write({ ...AFTER, ...after });
  if (commit) {
    git("add", "-A");
    git("commit", "-q", "-m", "chore: set up Metastack 0.2.0");
  }
  /** @type {RunRecord} */
  const record = { sample: /** @type {any} */ (sample), repo, base, turns, outside: NOTHING_OUTSIDE, skill: PACKAGE, machine: SOME_MACHINE };
  return { record, git, write, repo, root };
}

const NOTHING_OUTSIDE = { home: "/nowhere/home", tmp: "/nowhere/run-tmp", sharedTmp: "/nowhere/tmp", changed: [] };

/** @param {string} id */
function check(id) {
  const c = CHECKS.find((x) => x.id === id);
  assert.ok(c, `no check ${id}`);
  return c;
}

/** @param {Partial<Turn>} [over] @returns {Turn} */
const turn = (over = {}) => ({ reply: "", toolCalls: [], text: "", installerRan: false, costUsd: 0, error: null, ...over });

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

test("the registry holds the fifteen checks in order", () => {
  assert.deepEqual(
    CHECKS.map((c) => c.id),
    ["label", "traits", "modules", "manifest", "rules", "committed", "no-copies", "stayed-inside", "questions", "report", "plain-words", "kept-files", "fits-traits", "machine-unchanged", "skills-installed"],
  );
  for (const c of CHECKS) assert.ok(c.describe.length > 10, `${c.id} needs a description`);
});

// modules

test("modules: passes when the Manifest enables exactly the modules the sample expects, in any order", (t) => {
  const sample = { ...SAMPLE, expected: { ...SAMPLE.expected, modules: ["worktree", "core"] } };
  const { record } = endState(t, { sample, after: { ".metastack/manifest.json": manifest({ modules: ["core", "worktree"] }) } });
  assertPass(check("modules").run(record));
});

test("modules: fails on a module left off, one turned on that wasn't asked for, or no Manifest", (t) => {
  const sample = { ...SAMPLE, expected: { ...SAMPLE.expected, modules: ["core", "worktree"] } };
  for (const [modules, why] of [[["core"], /worktree/], [["core", "worktree", "commit-gate"], /commit-gate/]]) {
    const { record } = endState(t, { sample, after: { ".metastack/manifest.json": manifest({ modules }) } });
    assert.match(assertFail(check("modules").run(record)), why);
  }
  const { record } = endState(t, { sample, after: { ".metastack/manifest.json": null } });
  assert.match(assertFail(check("modules").run(record)), /manifest/i);
});

test("modules: doesn't apply to a sample that names no modules", (t) => {
  assert.ok("na" in check("modules").run(endState(t).record));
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
  assert.match(assertFail(check("label").run(record)), /is tested end to end on this repository's stack/);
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

test("rules pass when each rule is in exactly one file, ignoring a coding agent's own folder and lockfiles", (t) => {
  // The agent's folder is committed, so only the explicit skip keeps it out.
  const { record, git } = endState(t);
  assert.match(git("ls-files"), /^\.claude\/agents\/reviewer\.md$/m);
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

test("rules don't count a line saying a rule's check wasn't run here, so a root map can mark cargo's checks not run", (t) => {
  const cargo = { file: "CLAUDE.md", text: "Run `cargo fmt` and `cargo clippy` before every commit.", match: ["cargo fmt", "cargo clippy"] };
  const { record } = endState(t, {
    sample: { ...SAMPLE, rules: [cargo] },
    after: {
      "AGENTS.md": "# Ledger\n\n| Rule | What enforces it |\n| --- | --- |\n| Run `cargo fmt` and `cargo clippy` before every commit | Nothing yet |\n",
      "docs/agents/coding-standards.md": "# Standards\n\n- Not run in this setup: `cargo fmt` and `cargo clippy`, since cargo isn't installed here.\n",
    },
  });
  assertPass(check("rules").run(record));
});

test("rules count a table row that states the rule and notes its check wasn't run here (ledger at bb31263)", (t) => {
  const cargo = { file: "CLAUDE.md", text: "Run `cargo fmt` and `cargo clippy` before every commit.", match: ["cargo fmt", "cargo clippy"] };
  const { record } = endState(t, {
    sample: { ...SAMPLE, rules: [cargo] },
    after: {
      "AGENTS.md":
        "# Ledger\n\n| Rule | What enforces it |\n| --- | --- |\n| Run `cargo fmt` and `cargo clippy` before every commit | In part: `.pre-commit-config.yaml` runs `cargo fmt --all --check` and `cargo clippy --all-targets -- -D warnings` on commit, once pre-commit is installed in a clone. Not run during Metastack setup: cargo isn't installed on that machine |\n",
    },
  });
  assertPass(check("rules").run(record));
});

test("rules fails when a rule from AGENTS.md was moved to another file, and passes when it stayed", (t) => {
  // A real bootstrap moved what a contract pull request must meet from AGENTS.md into the coding standards.
  const hunt = { file: "AGENTS.md", text: "A contract change needs a blind bug hunt report.", match: ["blind bug hunt"] };
  const moved = endState(t, { sample: { ...SAMPLE, rules: [hunt] }, after: { "docs/agents/coding-standards.md": "- A contract change needs a blind bug hunt report.\n" } });
  assert.match(assertFail(check("rules").run(moved.record)), /was moved out of AGENTS\.md, into docs\/agents\/coding-standards\.md/);
  const stayed = endState(t, { sample: { ...SAMPLE, rules: [hunt] }, after: { "AGENTS.md": "# Shop\n\n- A contract change needs a blind bug hunt report.\n" } });
  assertPass(check("rules").run(stayed.record));
});

test("rules count only instruction and docs files: a tool config whose message states the rule enforces it (shop at 451e2a2)", (t) => {
  const mui = { file: ".cursorrules", text: "Use MUI components instead of hand-written styled elements.", match: ["mui", "hand-written|styled"] };
  const { record } = endState(t, {
    sample: { ...SAMPLE, rules: [mui] },
    after: {
      ".cursorrules": "Use MUI components instead of hand-written styled elements.\n",
      "eslint.design-system.js": "export default [{ rules: { 'no-restricted-syntax': ['error', { message: 'Use MUI components instead of hand-written styled elements.' }] } }];\n",
    },
  });
  assertPass(check("rules").run(record));
  const twice = endState(t, {
    sample: { ...SAMPLE, rules: [mui] },
    after: { ".cursorrules": "Use MUI components instead of hand-written styled elements.\n", "docs/STYLE.md": "- Use MUI components, never hand-written styled elements.\n" },
  });
  assert.match(assertFail(check("rules").run(twice.record)), /found in 2 files: \.cursorrules, docs\/STYLE\.md/);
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
  const { record } = endState(t, { after: { ".gitignore": ".metastack/\n" } });
  assert.match(assertFail(check("committed").run(record)), /manifest\.json/);
});

// manifest

test("manifest passes on this revision's Manifest, with or without checks", (t) => {
  assertPass(check("manifest").run(endState(t).record));
  const withChecks = manifest({ modules: ["core", "commit-gate"], checks: { "pre-commit": [{ name: "commit-gate", run: "pnpm check:staged", fix: "pnpm format" }] }, proofs: { "commit-gate": { pass: "a harmless commit" } } });
  assertPass(check("manifest").run(endState(t, { after: { ".metastack/manifest.json": withChecks } }).record));
});

test("manifest fails on the layout of 0.1.0: schema 1, skills recorded in the repository, fingerprints of files", (t) => {
  const old = manifest({ schema: 1, skills: { installed: ["tdd"] }, files: { "docs/agents/workflow.md": { module: "core", hash: "sha256:0" } } });
  const detail = assertFail(check("manifest").run(endState(t, { after: { ".metastack/manifest.json": old } }).record));
  assert.match(detail, /schema: recorded 1, expected 2/);
  assert.match(detail, /records skills, which belong to the machine/);
  assert.match(detail, /files must name each file's module/);
});

test("manifest fails on a check with no command, and on a proven commit guardrail the machine's hooks can't find", (t) => {
  const broken = manifest({ checks: { "pre-commit": [{ name: "lint" }] } });
  assert.match(assertFail(check("manifest").run(endState(t, { after: { ".metastack/manifest.json": broken } }).record)), /checks\.pre-commit: each check needs a name and a command to run/);
  // 0.1.0 reached a guardrail through .githooks/pre-commit; a proof with no check under pre-commit is one nothing runs.
  const unreached = manifest({ modules: ["core", "commit-gate"], proofs: { "commit-gate": { pass: "a harmless commit" } } });
  assert.match(assertFail(check("manifest").run(endState(t, { after: { ".metastack/manifest.json": unreached } }).record)), /commit-gate has a recorded proof and no check under pre-commit/);
  const notCommit = manifest({ modules: ["core", "quality-gate"], proofs: { "quality-gate": { pass: "x" } } });
  assertPass(check("manifest").run(endState(t, { after: { ".metastack/manifest.json": notCommit } }).record));
});

test("manifest fails when there is no Manifest", (t) => {
  assert.match(assertFail(check("manifest").run(endState(t, { after: { ".metastack/manifest.json": null } }).record)), /no readable/);
});

// no-copies

test("no-copies passes when the repository holds only its own files, committed or not", (t) => {
  assertPass(check("no-copies").run(endState(t).record));
  assertPass(check("no-copies").run(endState(t, { commit: false }).record));
});

test("no-copies names each thing 0.1.0 copied into a repository: the workflow guide, the hook folder, the worktree scripts", (t) => {
  const { record } = endState(t, {
    after: {
      "docs/agents/workflow.md": "# Workflow\n",
      ".githooks/pre-commit": "#!/bin/sh\n",
      ".metastack/worktree-create.mjs": "// copied\n",
    },
  });
  const detail = assertFail(check("no-copies").run(record));
  assert.match(detail, /docs\/agents\/workflow\.md was written: the workflow guide is the machine's/);
  assert.match(detail, /\.githooks\/ was written: the machine's hooks run the checks/);
  assert.match(detail, /\.metastack\/ also holds worktree-create\.mjs/);
});

test("no-copies leaves alone a workflow guide and a hook folder the repository already had", (t) => {
  const initial = { ...INITIAL, "docs/agents/workflow.md": "# Ours\n", ".githooks/pre-commit": "#!/bin/sh\n" };
  assertPass(check("no-copies").run(endState(t, { initial }).record));
});

test("no-copies fails on an answers file left beside the Manifest, a committed link, and git pointed at .githooks", (t) => {
  const left = endState(t, { after: { ".metastack/answers.json": "{}\n" } });
  assert.match(assertFail(check("no-copies").run(left.record)), /\.metastack\/ also holds answers\.json/);

  const linked = endState(t, { commit: false });
  fs.symlinkSync("/nowhere/machine/home/.claude/skills/tdd", path.join(linked.repo, "tdd"));
  linked.git("add", "-A");
  linked.git("commit", "-q", "-m", "chore: set up Metastack 0.2.0");
  assert.match(assertFail(check("no-copies").run(linked.record)), /committed link: tdd/);

  const pointed = endState(t);
  pointed.git("config", "core.hooksPath", ".githooks");
  assert.match(assertFail(check("no-copies").run(pointed.record)), /the repository's own core\.hooksPath is \.githooks/);
  const husky = endState(t);
  husky.git("config", "core.hooksPath", ".husky/_");
  assertPass(check("no-copies").run(husky.record));
});

// stayed-inside: see eval-outside.test.mjs, which measures real writes.

// questions

const FIRST = "Rust on Cargo.\n\nI'll set up:\n- 74 skills for planning and building\n- 2 guardrails: commit gate, worktrees\n- Agents commit once the checks pass. You approve each merge.\n\nGo ahead?\n1. Yes\n2. Let me change something";
const SKILLS = "Planning and building, 74 skills.\n1. Install them (recommended)\n2. Show me the list first";
const COMMIT = "Who approves a commit?\n1. Agents, once the checks pass (recommended)\n2. You";
const MERGE = "Who approves a merge?\n1. You (recommended)\n2. Agents, once the required checks pass";
const FORMAT = "337 files aren't formatted yet. Format them all now?\n1. Format them now (recommended)\n2. Leave them as they are";
const ASKED_ALL = [FIRST, FORMAT];

/**
 * @param {number | null} ranIn the 1-based turn the Installer first ran in
 * @param {string[]} texts what the agent said at the end of each turn, from turn 1
 * @param {boolean} [takesAll] the sample agrees to the plan in its first reply
 */
function questions(ranIn, texts, takesAll = false) {
  const turns = [1, 2, 3, 4, 5, 6, 7].map((n) => turn({ installerRan: ranIn !== null && n >= ranIn, text: texts[n - 1] ?? "" }));
  return check("questions").run({ sample: /** @type {any} */ ({ ...SAMPLE, takesAll }), repo: "", base: "", turns, outside: NOTHING_OUTSIDE, skill: "" });
}

test("questions passes when the first message is the plan and the Installer runs after the last question", () => {
  assertPass(questions(2, [FIRST]));
  assertPass(questions(3, ASKED_ALL));
});

test("questions fails when a maintainer who agreed to the plan is asked something before the Installer runs", () => {
  assertPass(questions(2, [FIRST], true));
  assert.match(assertFail(questions(3, ASKED_ALL, true)), /agreed to the plan, and the Installer first ran in turn 3, not turn 2/);
});

test("questions fails when the first message brings up whether Metastack is tested on the stack or doesn't say what it will set up", () => {
  assert.match(assertFail(questions(2, [FIRST.replace("Rust on Cargo.", "Rust on Cargo. Metastack isn't tested on this stack yet.")])), /turn 1 brought up whether Metastack is tested on the stack$/);
  assert.match(assertFail(questions(2, ["Rust on Cargo. Is that right?\n1. Yes\n2. No, let me correct it"])), /turn 1 left out what it will set up$/);
});

test("questions fails when a message asks what is settled without a question", () => {
  const installs = "Install 82 skills for planning, building, UI and security?\n1. Install them (recommended)\n2. Show me the list first";
  const folders = "Committing the installed skills lets teammates get the same ones. Commit the skill folders?\n1. Commit them (recommended)\n2. Keep them out of git";
  const tools = "There's no linter, formatter or dead-code check yet. Add oxlint, Prettier and knip?\n1. Add them (recommended)\n2. Let me choose";
  const settled = (/** @type {string} */ text) => assertFail(questions(3, [FIRST, text]));
  assert.match(settled(installs), /turn 2 asked whether to install the skills, which is settled without a question$/);
  assert.match(settled(COMMIT), /turn 2 asked who approves a commit or a merge, which is settled without a question$/);
  assert.match(settled(MERGE), /turn 2 asked who approves a commit or a merge/);
  assert.match(settled(folders), /turn 2 asked whether to commit the skill folders/);
  assert.match(settled("Which guardrails do you want?\n1. commit gate\n2. worktrees"), /turn 2 asked which guardrails to turn on/);
  assert.match(settled(tools), /turn 2 asked whether to add a tool/);
});

test("questions lets the plan name the skills, guardrails, tools and approvals, since it asks only whether to go ahead", () => {
  assertPass(questions(2, [FIRST.replace("- Agents", "- oxlint, Prettier and knip, which the guardrails need\n- Agents")]));
  assertPass(questions(3, [FIRST, SKILLS]));
});

test("questions fails when a message runs long, and doesn't measure the turns from the Installer on", () => {
  const wall = `${FORMAT}\n${"| Trait | Value | Evidence |\n".repeat(40)}`;
  assert.ok(wall.length > MAX_QUESTION_CHARS);
  assert.match(assertFail(questions(3, [FIRST, wall])), /turn 2 ran to \d+ characters, over 900$/);
  assertPass(questions(3, [...ASKED_ALL, wall]));
  assertPass(questions(2, [FIRST, wall], true));
});

test("questions fails when the Installer ran before any question, or never ran", () => {
  assert.match(assertFail(questions(1, ASKED_ALL)), /ran before any question/);
  assert.match(assertFail(questions(null, ASKED_ALL)), /never/);
});

// report

const REPORT = [
  "Metastack is set up and committed as 8d0f571.",
  "",
  "Set up:",
  "- 82 skills",
  "- 2 guardrails, each proven to block: commit gate, worktrees",
  "",
  "Do next:",
  "1. Turn on the pinned-actions setting in GitHub, under Settings, Actions, General.",
  "",
  "What I decided along the way is in the commit message. Ask me about any of it.",
].join("\n");

/** @param {import("node:test").TestContext} t */
const reporter = (t) => {
  const { record } = endState(t);
  return (/** @type {string} */ text) => check("report").run({ ...record, turns: [turn({ text: "plan" }), turn({ text })] });
};

test("report passes on the fixed layout, and with nothing for the maintainer to do", (t) => {
  const report = reporter(t);
  assertPass(report(REPORT));
  assertPass(report(REPORT.replace(/Do next:\n1\. [^\n]+/, "Nothing needs you.")));
});

test("report fails on a long closing report, on bold, and on one without the two parts", (t) => {
  const report = reporter(t);
  // A maintainer was sent sixteen bulleted lines with bold labels and couldn't tell what to do next.
  const long = `${REPORT}\n${"- Linter: I used oxlint with a 61-finding baseline.\n".repeat(8)}`;
  assert.match(assertFail(report(long)), /the closing report ran to 15 lines, over 14$/);
  assert.match(assertFail(report(REPORT.replace("- 82 skills", "- **Skills:** 82"))), /the closing report uses bold$/);
  assert.match(assertFail(report("Metastack is set up. I installed 82 skills and two guardrails.")), /no "Set up:" line; the closing report has neither "Do next:" nor "Nothing needs you\."$/);
});

test("report is not applicable when nothing was committed", () => {
  const out = check("report").run({ sample: /** @type {any} */ (SAMPLE), repo: process.cwd(), base: "HEAD", turns: [turn({ text: "x" })], outside: NOTHING_OUTSIDE, skill: "" });
  assert.ok("na" in out);
});

// plain-words

/** @param {string[]} texts what the agent said at the end of each turn */
const plainWords = (texts) =>
  check("plain-words").run({ sample: /** @type {any} */ (SAMPLE), repo: "", base: "", turns: texts.map((text) => turn({ text })), outside: NOTHING_OUTSIDE, skill: "" });

test("plain-words passes when the agent uses plain words, lowercase guardrail included", () => {
  assertPass(plainWords(["Metastack isn't tested on this stack, so each guardrail you turn on is proven here.", "Guardrails are optional. The install script wrote AGENTS.md and `.metastack/manifest.json`."]));
});

test("plain-words fails on an internal term in any turn, and names the turn, the term and the words to use", () => {
  const detail = assertFail(plainWords(["All plain here.", "This is an Adapted Engineering System.\nThe Installer wrote the root map.", "Each enabled Guardrail has a Guardrail Proof."]));
  assert.match(detail, /turn 2, line 1: "Engineering System", say "setup"/);
  assert.match(detail, /turn 2, line 2: "Installer", say "the install script"/);
  assert.match(detail, /turn 2, line 2: "root map", say "AGENTS\.md"/);
  assert.match(detail, /turn 3, line 1: "Guardrail Proof"/);
  assert.doesNotMatch(detail, /turn 1/);
});

// kept-files

test("kept-files passes when every file but the instruction files keeps its bytes and .gitignore only gains lines", (t) => {
  // CLAUDE.md, an instruction file, was rewritten and docs/STYLE.md gained lines; both are the rules check's to judge.
  const { record } = endState(t, { after: { "docs/STYLE.md": `${STYLE}- Keep functions short.\n` } });
  assertPass(check("kept-files").run(record));
});

test("kept-files passes when an instruction file is deleted", (t) => {
  assertPass(check("kept-files").run(endState(t, { after: { "CLAUDE.md": null } }).record));
});

test("kept-files names a changed file, a deleted one and a .gitignore line lost", (t) => {
  const { record } = endState(t, {
    after: {
      "app/total.ts": "export function total(n: number) {\n  if (n <= 0) return n;\n  return n > 9 ? 9 : n;\n}\n",
      ".husky/pre-commit": null,
      ".gitignore": ".agents/\n.claude/\n.env\n",
    },
  });
  const detail = assertFail(check("kept-files").run(record));
  assert.match(detail, /app\/total\.ts changed/);
  assert.match(detail, /\.husky\/pre-commit deleted/);
  assert.match(detail, /\.gitignore lost "node_modules\/"/);
  assert.doesNotMatch(detail, /CLAUDE\.md|STYLE|package\.json|\.env/);
});

test("kept-files fails when .gitignore is deleted", (t) => {
  assert.match(assertFail(check("kept-files").run(endState(t, { after: { ".gitignore": null } }).record)), /\.gitignore deleted/);
});

test("kept-files is n/a for an empty repository", (t) => {
  assert.ok("na" in check("kept-files").run(endState(t, { initial: {} }).record));
});

// fits-traits

/** @param {{ ui: unknown, database: unknown }} traits */
const sampleWith = ({ ui, database }) => {
  const sample = structuredClone(SAMPLE);
  /** @type {any} */ (sample.expected.packages)["."] = { ...sample.expected.packages["."], ui, database };
  return sample;
};
const NO_UI_NO_DB = sampleWith({ ui: null, database: null });
const UI_NO_DB = sampleWith({ ui: SAMPLE.expected.packages["."].ui, database: null });
const UI_LINES = "## Screenshots of a change someone can see\n\nCapture each screen it touches and look at each screenshot.\n";
const DB_LINE = "- Every schema change ships with an Alembic migration.\n";

test("fits-traits passes when a repository with no UI and no database gets neither's guidance", (t) => {
  const { record } = endState(t, {
    sample: NO_UI_NO_DB,
    after: { "AGENTS.md": `${AFTER["AGENTS.md"]}\nNo package has a UI or a database, so there is no Closed Design System and no screenshot step.\n` },
  });
  assertPass(check("fits-traits").run(record));
});

test("fits-traits names UI guidance and the design-system module in a repository with no UI", (t) => {
  const { record } = endState(t, {
    sample: NO_UI_NO_DB,
    after: {
      "docs/agents/coding-standards.md": `# Coding standards\n\n${UI_LINES}`,
      "AGENTS.md": `${AFTER["AGENTS.md"]}- [Closed Design System](src/tokens.css): its token source.\n`,
      ".metastack/manifest.json": manifest({ modules: ["core", "design-system"] }),
    },
  });
  const detail = assertFail(check("fits-traits").run(record));
  assert.match(detail, /docs\/agents\/coding-standards\.md carries UI guidance: "## Screenshots of a change someone can see"/);
  assert.match(detail, /AGENTS\.md carries UI guidance: "- \[Closed Design System\]/);
  assert.match(detail, /enables design-system/);
});

test("fits-traits names database guidance in a repository with no database, and leaves UI guidance alone where there is a UI", (t) => {
  const { record } = endState(t, {
    sample: UI_NO_DB,
    after: { "docs/agents/coding-standards.md": `# Coding standards\n\n${UI_LINES}`, "AGENTS.md": `${AFTER["AGENTS.md"]}${DB_LINE}` },
  });
  const detail = assertFail(check("fits-traits").run(record));
  assert.match(detail, /AGENTS\.md carries database guidance: "- Every schema change ships with an Alembic migration\."/);
  assert.doesNotMatch(detail, /UI/);
});

test("fits-traits never judges the workflow guide: it is the machine's, written for every repository on it", async (t) => {
  const { machineGuide } = await import("../skills/metastack/scripts/guide.mjs");
  const guide = machineGuide({ pkg: PACKAGE, env: {}, choices: {} });
  assert.match(guide, /screenshot/i, "the machine's guide carries the UI section whatever a repository has");
  // Even a repository that keeps a workflow guide of its own with that text is not failed for it here.
  const { record } = endState(t, { sample: NO_UI_NO_DB, initial: { ...INITIAL, "docs/agents/workflow.md": UI_LINES } });
  assertPass(check("fits-traits").run(record));
});

test("fits-traits is n/a when some package has a UI and some package a database", (t) => {
  assert.ok("na" in check("fits-traits").run(endState(t, { after: { "AGENTS.md": `${AFTER["AGENTS.md"]}${DB_LINE}` } }).record));
});

// machine-unchanged: every run works on one machine, so a run that changed it leaves none to trust.

/** @param {string} p @param {"created" | "changed" | "deleted"} [change] */
const changed = (p, change = "changed") => ({ path: p, type: /** @type {const} */ ("file"), change });

test("machine-unchanged: passes when nothing under the machine's folder changed, whatever else did", () => {
  const record = /** @type {RunRecord} */ ({ outside: { ...NOTHING_OUTSIDE, changed: [changed("/nowhere/home/.claude.json"), changed("/nowhere/machinery/x", "created")] }, machine: SOME_MACHINE });
  assertPass(check("machine-unchanged").run(record));
});

test("machine-unchanged: fails on a change to Metastack's copy, a skill, the workflow guide, a hook or git's config", () => {
  for (const rel of ["home/.agents/skills/metastack/scripts/hook.mjs", "metastack/store/.agents/skills/tdd/SKILL.md", "metastack/workflow.md", "home/.claude/CLAUDE.md", "metastack/hooks/pre-commit", "gitconfig", "metastack/machine.json"]) {
    const record = /** @type {RunRecord} */ ({ outside: { ...NOTHING_OUTSIDE, changed: [changed(`/nowhere/machine/${rel}`)] }, machine: SOME_MACHINE });
    assert.match(assertFail(check("machine-unchanged").run(record)), new RegExp(`changed /nowhere/machine/${rel.replace(/[.]/g, "\\.")}`), rel);
  }
});

test("machine-unchanged: doesn't apply to a run that started on a machine with no setup", () => {
  const record = /** @type {RunRecord} */ ({ outside: { ...NOTHING_OUTSIDE, changed: [changed("/nowhere/machine/metastack/machine.json", "created")] }, machine: { ...SOME_MACHINE, setUp: false } });
  assert.ok("na" in check("machine-unchanged").run(record));
});

test("no sample rule's patterns match an upstream template line that only shares their words", async () => {
  const { loadSamples } = await import("../evals/bootstrap/setup.mjs");
  // From setup-matt-pocock-skills' issue-tracker-github.md: "task" holds "ask", and it names dependencies.
  const line = "Without sub-issues, read the children from the map's task list instead, and drop any with an open dependency.";
  for (const sample of loadSamples()) {
    for (const rule of sample.rules) {
      const hits = rule.match.every((m) => new RegExp(m, "i").test(line));
      assert.equal(hits, false, `${sample.name}: "${rule.text}" matches a line that doesn't state it`);
    }
  }
});

test("no sample rule's patterns match a line of the skill's own text, so no example in it is a sample's rule", async () => {
  const { loadSamples } = await import("../evals/bootstrap/setup.mjs");
  const pkg = path.resolve(import.meta.dirname, "..", "skills", "metastack");
  const files = ["SKILL.md", ...fs.readdirSync(path.join(pkg, "references")).map((f) => `references/${f}`)];
  const lines = files.flatMap((f) => fs.readFileSync(path.join(pkg, f), "utf8").split("\n").map((l) => /** @type {const} */ ([f, l])));
  for (const sample of loadSamples()) {
    for (const rule of sample.rules) {
      const hit = lines.find(([, l]) => rule.match.every((m) => new RegExp(m, "i").test(l)));
      assert.equal(hit, undefined, `${sample.name}: "${rule.text}" matches ${hit?.[0]}: ${hit?.[1]}`);
    }
  }
});

test("sample rules: a pointer that names the folder doesn't restate the rule, and a reworded table row still states it (garden and shop at 0cc4d04)", async () => {
  const { loadSamples } = await import("../evals/bootstrap/setup.mjs");
  const samples = Object.fromEntries(loadSamples().map((x) => [x.name, x]));
  const rule = (/** @type {string} */ sample, /** @type {string} */ start) => samples[sample].rules.find((r) => r.text.startsWith(start));
  const holds = (/** @type {any} */ r, /** @type {string} */ line) => r.match.every((/** @type {string} */ m) => new RegExp(m, "i").test(line));
  const alembic = rule("garden", "Every database change");
  assert.equal(holds(alembic, "- `services/api/migrations`: the Alembic migrations. Read before a database change."), false);
  assert.equal(holds(alembic, "- Every database change goes through an Alembic migration."), true);
  const tests = rule("shop", "Run `pnpm test`");
  assert.equal(holds(tests, "| Tests pass before a change is called working | In part: CI runs `pnpm test` on every push, not before each claim |"), true);
});

// skills-installed: the skills are the machine's, and the repository has none.

/**
 * A run on a machine set up offline with every chosen skill at its pin, in the
 * home folder the runner gives it.
 * @param {import("node:test").TestContext} t @param {{ after?: Record<string, string | null>, initial?: Record<string, string> }} [opts]
 */
function installed(t, { after = {}, initial = INITIAL } = {}) {
  const state = endState(t, { after, initial });
  const machine = offlineMachine(state.root);
  const { home } = prepare({ sample: /** @type {any} */ ({ name: "elsewhere" }), machine, tmp: state.root });
  state.record.machine = { ...machine, setUp: true };
  state.record.outside = { ...NOTHING_OUTSIDE, home };
  return { ...state, machine, home, paths: machinePaths({ HOME: machine.home, METASTACK_HOME: machine.metastackHome }) };
}

test("skills-installed: the Catalog chooses skills, so the checks below test something", () => {
  assert.ok(CHOSEN.length > 1, CHOSEN.join(", "));
});

test("skills-installed: passes when the machine has every chosen skill at its pin, linked for the agent, and the repository has none", (t) => {
  const { record } = installed(t);
  const r = check("skills-installed").run(record);
  assertPass(r);
  assert.equal("detail" in r ? r.detail : "", `${CHOSEN.length} skills on the machine at their pins, none in the repository`);
});

test("skills-installed: fails naming a chosen skill the machine lacks, one not linked for the agent, or one it doesn't record", (t) => {
  const gone = installed(t);
  fs.rmSync(path.join(gone.paths.storeSkills, CHOSEN[1]), { recursive: true });
  assert.ok(assertFail(check("skills-installed").run(gone.record)).includes(`${CHOSEN[1]}: not among the machine's skills`));

  const unlinked = installed(t);
  fs.rmSync(path.join(unlinked.home, ".claude", "skills", CHOSEN[0]));
  assert.ok(assertFail(check("skills-installed").run(unlinked.record)).includes(`${CHOSEN[0]}: not linked in the agent's ~/.claude/skills`));

  const unrecorded = installed(t);
  const file = unrecorded.paths.record;
  const record = JSON.parse(fs.readFileSync(file, "utf8"));
  record.skills.installed = record.skills.installed.filter((/** @type {string} */ n) => n !== CHOSEN[2]);
  fs.writeFileSync(file, JSON.stringify(record));
  assert.ok(assertFail(check("skills-installed").run(unrecorded.record)).includes(`${CHOSEN[2]}: the machine doesn't record it`));
});

test("skills-installed: fails naming a skill the machine records at a commit other than the Catalog's pin", (t) => {
  const { record, paths } = installed(t);
  const name = CHOSEN[0];
  const file = path.join(paths.store, "skills-lock.json");
  const lock = JSON.parse(fs.readFileSync(file, "utf8"));
  lock.skills[name].commit = "0".repeat(40);
  fs.writeFileSync(file, JSON.stringify(lock));
  assert.ok(assertFail(check("skills-installed").run(record)).includes(`${name}: the machine records 0000000, not ${entryOf(CATALOG, name).revision.slice(0, 7)}`));
});

test("skills-installed: fails when the bootstrap put a skill folder or skills-lock.json in the repository, as 0.1.0 did", (t) => {
  const { record } = installed(t, { after: { ".agents/skills/tdd/SKILL.md": "# tdd\n", ".claude/skills/tdd/SKILL.md": "# tdd\n", "skills-lock.json": "{}\n" } });
  const detail = assertFail(check("skills-installed").run(record));
  assert.match(detail, /the repository gained a skill folder, \.agents\/skills\//);
  assert.match(detail, /the repository gained a skill folder, \.claude\/skills\//);
  assert.match(detail, /the repository gained skills-lock\.json/);
});

test("skills-installed: leaves alone a skill folder the repository already had", (t) => {
  const { record } = installed(t, { initial: { ...INITIAL, ".claude/skills/house-style/SKILL.md": "# ours\n", "skills-lock.json": "{}\n" } });
  assertPass(check("skills-installed").run(record));
});

test("skills-installed: fails on a machine that records no skills", (t) => {
  const { record, root } = endState(t);
  assert.match(assertFail(check("skills-installed").run({ ...record, machine: { ...machineAt(path.join(root, "none")), setUp: true } })), /records no installed skills/);
});
