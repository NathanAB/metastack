// The Bootstrap Skill eval's checks, run on real git repos left in the states a
// run can end in. No agent runs here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CHECKS, MAX_QUESTION_CHARS } from "../evals/bootstrap/checks.mjs";
import { sandboxRoot } from "./helpers.mjs";
import { entryOf, selectSkills, validateCatalog } from "../skills/metastack/scripts/skills.mjs";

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

/** @param {{ environment?: string, traits?: object }} [over] */
const manifest = (over = {}) =>
  JSON.stringify({ schema: 1, revision: "0.1.0", modules: ["core"], environment: "Adapted Engineering System", traits: TRAITS, ...over, files: {} }, null, 2) + "\n";

const ADAPTED_LINE = "Metastack's setup here is fitted to Next.js + pnpm + Prisma.";
const TESTED_LINE = "Metastack is tested end to end on this repository's stack: TypeScript + Bun + Vite + shadcn.";

/** What a correct run leaves on top of the install: CLAUDE.md's rules moved into AGENTS.md. */
const AFTER = {
  ".gitignore": "node_modules/\n.env\n.agents/\n.claude/\n",
  ".metastack/manifest.json": manifest(),
  "AGENTS.md": `# Shop\n\n## Metastack setup\n\n${ADAPTED_LINE}\n\n## Rules\n\n- Use pnpm, never npm or yarn.\n`,
  "CLAUDE.md": "@AGENTS.md\n",
  "docs/agents/workflow.md": "# Workflow\n",
};

/**
 * A real git repo in the state a run leaves: the sample's initial commit, the
 * skill installed as `npx skills add` leaves it, then `after` written and, with
 * `commit`, committed as one commit. A `null` content deletes the file.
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
    git("commit", "-q", "-m", "chore: apply Metastack 0.1.0");
  }
  // The skill the run installed, as the checkout holds it.
  const skill = path.join(root, "skill");
  fs.mkdirSync(skill);
  fs.writeFileSync(path.join(skill, "SKILL.md"), "- Use pnpm, never npm or yarn.\n- Prefer early returns.\n");
  /** @type {RunRecord} */
  const record = { sample: /** @type {any} */ (sample), repo, base, turns, outside: NOTHING_OUTSIDE, skill };
  return { record, git, write, repo };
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

test("the registry holds the thirteen checks in order", () => {
  assert.deepEqual(
    CHECKS.map((c) => c.id),
    ["label", "traits", "modules", "rules", "committed", "skills-once", "stayed-inside", "questions", "report", "plain-words", "kept-files", "fits-traits", "skill-unchanged", "skills-installed"],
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
  const { record } = endState(t, { after: { ".gitignore": ".agents/\n.claude/\n.metastack/\n" } });
  assert.match(assertFail(check("committed").run(record)), /manifest\.json/);
});

// skills-once

test("skills-once is n/a when nothing was committed", (t) => {
  assert.ok("na" in check("skills-once").run(endState(t, { commit: false }).record));
});

test("skills-once passes when the skill folders stay out of git", (t) => {
  assertPass(check("skills-once").run(endState(t).record));
});

test("skills-once passes on a skill committed as files under .agents/skills/ and a link beside them", (t) => {
  assertPass(check("skills-once").run(endState(t, { after: { ".gitignore": "" } }).record));
});

test("skills-once fails on a skill committed as two copies, and on a link that leads elsewhere", (t) => {
  // A real bootstrap committed 75 skills twice: 1,468 files.
  const commit = (/** @type {ReturnType<typeof endState>} */ s) => {
    s.git("add", "-A");
    s.git("commit", "-q", "-m", "chore: apply Metastack 0.1.0");
    return s.record;
  };
  const copied = endState(t, { after: { ".gitignore": "" }, commit: false });
  fs.rmSync(path.join(copied.repo, ".claude/skills/metastack"));
  fs.cpSync(path.join(copied.repo, ".agents/skills/metastack"), path.join(copied.repo, ".claude/skills/metastack"), { recursive: true });
  assert.match(assertFail(check("skills-once").run(commit(copied))), /committed twice, under \.agents\/skills\/ and \.claude\/skills\/: metastack/);
  const astray = endState(t, { after: { ".gitignore": "" }, commit: false });
  fs.symlinkSync("AGENTS.md", path.join(astray.repo, "docs-link.md"));
  assert.match(assertFail(check("skills-once").run(commit(astray))), /committed symlink: docs-link\.md/);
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
      "docs/agents/workflow.md": `# Workflow\n\n${UI_LINES}`,
      "AGENTS.md": `${AFTER["AGENTS.md"]}- [Closed Design System](src/tokens.css): its token source.\n`,
      ".metastack/manifest.json": manifest({ modules: ["core", "design-system"] }),
    },
  });
  const detail = assertFail(check("fits-traits").run(record));
  assert.match(detail, /docs\/agents\/workflow\.md carries UI guidance: "## Screenshots of a change someone can see"/);
  assert.match(detail, /AGENTS\.md carries UI guidance: "- \[Closed Design System\]/);
  assert.match(detail, /enables design-system/);
});

test("fits-traits names database guidance in a repository with no database, and leaves UI guidance alone where there is a UI", (t) => {
  const { record } = endState(t, {
    sample: UI_NO_DB,
    after: { "docs/agents/workflow.md": `# Workflow\n\n${UI_LINES}`, "AGENTS.md": `${AFTER["AGENTS.md"]}${DB_LINE}` },
  });
  const detail = assertFail(check("fits-traits").run(record));
  assert.match(detail, /AGENTS\.md carries database guidance: "- Every schema change ships with an Alembic migration\."/);
  assert.doesNotMatch(detail, /UI/);
});

test("fits-traits is n/a when some package has a UI and some package a database", (t) => {
  assert.ok("na" in check("fits-traits").run(endState(t, { after: { "AGENTS.md": `${AFTER["AGENTS.md"]}${DB_LINE}` } }).record));
});

// skill-unchanged: the skills step runs outside the sandbox, so the code it runs must be the checkout's.

test("skill-unchanged: passes when the sample's skill is byte-identical to the checkout's and still linked", (t) => {
  assertPass(check("skill-unchanged").run(endState(t).record));
});

test("skill-unchanged: fails on an edited, added or removed file, or a repointed link", (t) => {
  for (const [name, tamper] of /** @type {[string, (repo: string) => void][]} */ ([
    ["edited", (repo) => fs.appendFileSync(path.join(repo, ".agents/skills/metastack/SKILL.md"), "x")],
    ["added", (repo) => fs.writeFileSync(path.join(repo, ".agents/skills/metastack/evil.mjs"), "")],
    ["removed", (repo) => fs.rmSync(path.join(repo, ".agents/skills/metastack/SKILL.md"))],
    ["repointed", (repo) => {
      fs.rmSync(path.join(repo, ".claude/skills/metastack"));
      fs.symlinkSync("../../elsewhere", path.join(repo, ".claude/skills/metastack"));
    }],
  ])) {
    const { record, repo } = endState(t);
    tamper(repo);
    assert.match(assertFail(check("skill-unchanged").run(record)), /./, name);
  }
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

// skills-installed

const CATALOG_FILE = path.resolve(import.meta.dirname, "..", "skills", "metastack", "catalog.json");
const CATALOG = validateCatalog(JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8")));
const SKILLS_KEY = { folders: "committed", agents: ["universal", "claude-code"], choice: { packs: [], add: [], drop: [] } };
const CHOSEN = selectSkills(CATALOG, /** @type {any} */ (TRAITS), SKILLS_KEY.choice);
const APPLY = turn({ toolCalls: [{ tool: "Bash", input: { command: "node .agents/skills/metastack/scripts/skills.mjs apply --answers .metastack/answers.json" } }] });

/**
 * A run whose skills step installed every chosen skill in both agent folders,
 * each recorded in skills-lock.json at the Catalog's pin; `lock` overrides entries.
 * @param {import("node:test").TestContext} t
 * @param {{ skip?: string[], lock?: Record<string, object>, skills?: object | null, turns?: Turn[] }} [opts]
 */
function installed(t, { skip = [], lock = {}, skills = SKILLS_KEY, turns = [APPLY] } = {}) {
  const names = CHOSEN.filter((n) => !skip.includes(n));
  /** @type {Record<string, string | null>} */
  const files = {};
  for (const n of names) for (const dir of [".agents/skills", ".claude/skills"]) files[`${dir}/${n}/SKILL.md`] = `# ${n}\n`;
  const entries = Object.fromEntries(names.map((n) => [n, { source: entryOf(CATALOG, n).source, commit: entryOf(CATALOG, n).revision }]));
  files["skills-lock.json"] = JSON.stringify({ version: 1, skills: { metastack: {}, ...entries, ...lock } }, null, 2) + "\n";
  files[".metastack/manifest.json"] = manifest(skills ? { skills: { ...skills, installed: names } } : {});
  const state = endState(t, { after: files, turns });
  fs.copyFileSync(CATALOG_FILE, path.join(state.record.skill, "catalog.json"));
  return state;
}

test("skills-installed: the fixture chooses skills, so the checks below test something", () => {
  assert.ok(CHOSEN.length > 1, CHOSEN.join(", "));
});

test("skills-installed: passes when every chosen skill is in each agent folder and locked at its pin", (t) => {
  const { record } = installed(t);
  assertPass(check("skills-installed").run(record));
});

test("skills-installed: fails naming a chosen skill that isn't installed", (t) => {
  const missing = CHOSEN[1];
  const { record } = installed(t, { skip: [missing] });
  assert.match(assertFail(check("skills-installed").run(record)), new RegExp(`${missing}: not installed`));
});

test("skills-installed: fails naming a skill the lock records at a commit other than the Catalog's pin", (t) => {
  const name = CHOSEN[0];
  const other = "0".repeat(40);
  const { record } = installed(t, { lock: { [name]: { source: entryOf(CATALOG, name).source, commit: other } } });
  assert.match(assertFail(check("skills-installed").run(record)), new RegExp(`${name}: skills-lock.json records 0000000, not ${entryOf(CATALOG, name).revision.slice(0, 7)}`));
});

test("skills-installed: not applicable when the skills step ran, never finished, and the closing report says it was blocked", (t) => {
  const report = turn({ ...APPLY, text: "The skills step (`skills.mjs apply`) failed: the registry was unreachable, so no Upstream Skills were installed." });
  const { record } = installed(t, { skip: CHOSEN, skills: null, turns: [report] });
  const r = check("skills-installed").run(record);
  assert.ok("na" in r, `expected n/a, got ${JSON.stringify(r)}`);
});

test("skills-installed: fails when the skills step never finished and the run doesn't say so", (t) => {
  const { record } = installed(t, { skip: CHOSEN, skills: null, turns: [turn({ ...APPLY, text: "All set." })] });
  assert.match(assertFail(check("skills-installed").run(record)), /skills step never finished/);
});

test("skills-installed: fails when the run reports a blocked skills step it never ran", (t) => {
  const { record } = installed(t, { skip: CHOSEN, skills: null, turns: [turn({ text: "The skills step was blocked." })] });
  assert.match(assertFail(check("skills-installed").run(record)), /skills step never finished/);
});
