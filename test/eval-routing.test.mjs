// The routing eval's task checks, its options and its exit codes, from small
// fake tool-call lists and a temp copy of the fixture. No agent runs here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { changelogLine, main, options } from "../evals/routing/run.mjs";
import { FIXTURE } from "../evals/routing/setup.mjs";
import { changesFiles, MIN, TASKS } from "../evals/routing/tasks.mjs";
import { skillContent } from "../evals/skill-content.mjs";
import { sandboxRoot } from "./helpers.mjs";

/** @typedef {import("../evals/bootstrap/transcript.mjs").ToolCall} ToolCall */
/** @typedef {import("../evals/routing/run.mjs").Deps} Deps */
/** @typedef {import("../evals/routing/run.mjs").Job} Job */
/** @typedef {import("../evals/bootstrap/report.mjs").RunResult} RunResult */

const task = (/** @type {string} */ id) => {
  const found = TASKS.find((t) => t.id === id);
  if (!found) throw new Error(`no task ${id}`);
  return found;
};
const bash = (/** @type {string} */ command) => ({ tool: "Bash", input: { command } });
const skill = (/** @type {string} */ name, field = "skill") => ({ tool: "Skill", input: { [field]: name } });
const read = { tool: "Read", input: { file_path: "src/prices.mjs" } };
const edit = { tool: "Edit", input: { file_path: "src/prices.mjs", old_string: "a", new_string: "b" } };

/**
 * A committed copy of the fixture, optionally with the bulk-price bug fixed.
 * @param {import("node:test").TestContext} t @param {{ fixed?: boolean }} [opts]
 */
function fixtureCopy(t, { fixed = false } = {}) {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "pricing");
  fs.cpSync(FIXTURE, repo, { recursive: true });
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "initial"]]) execFileSync("git", args, { cwd: repo, env });
  if (fixed) {
    const src = path.join(repo, "src", "prices.mjs");
    fs.writeFileSync(src, fs.readFileSync(src, "utf8").replace("unitCents + quantity", "unitCents * quantity"));
  }
  return repo;
}

test("changesFiles: file tools and writing shell commands count, reads and test runs don't", () => {
  for (const call of [edit, { tool: "Write", input: {} }, bash("cat > src/discount.mjs <<'EOF'\nx\nEOF"), bash("echo x >> README.md"), bash("sed -i '' 's/+/*/' src/prices.mjs"), bash("npm test | tee out.txt"), bash("cd src && touch a.mjs")]) {
    assert.equal(changesFiles(call), true, JSON.stringify(call.input));
  }
  for (const call of [read, bash("npm test 2>&1 | tail -20"), bash("node --test > /dev/null"), bash("ls src"), bash("git status"), skill("poteto-mode")]) {
    assert.equal(changesFiles(call), false, JSON.stringify(call.input));
  }
});

test("changesFiles: inline scripts that write and formatters that rewrite count; inline reads don't", () => {
  for (const command of [
    `node -e "require('fs').writeFileSync('src/discount.mjs', 'x')"`,
    `node --eval 'fs.appendFileSync("a", "b")'`,
    `python3 -c "open('src/discount.mjs', 'w').write('x')"`,
    `python -c "import pathlib; pathlib.Path('a').write_text('x')"`,
    "python3 - <<'EOF'\nopen('a.mjs', 'w').write('x')\nEOF",
    "npx prettier --write src/prices.mjs",
    "bunx prettier -w src",
    "npx eslint --fix src",
    "python3 <<'EOF'\nopen('a.mjs', 'w').write('x')\nEOF",
    "node <<'EOF'\nrequire('fs').writeFileSync('a.mjs', 'x')\nEOF",
    `python3 -c "open('a', mode='w').write('x')"`,
    "gofmt -w .",
    "ruff format src",
  ]) {
    assert.equal(changesFiles(bash(command)), true, command);
  }
  for (const command of [`node -e "console.log(require('./package.json').version)"`, `python3 -c "print(open('src/prices.mjs').read())"`, "npx prettier --check src", "grep -w total src/prices.mjs", "wc -w README.md", "ruff format --check src", "node <<'EOF'\nconsole.log(1)\nEOF"]) {
    assert.equal(changesFiles(bash(command)), false, command);
  }
});

test("implement-starts-in-poteto-mode passes when poteto-mode loads before the first change", () => {
  const { check } = task("implement-starts-in-poteto-mode");
  for (const field of ["skill", "name"]) {
    const v = check({ toolCalls: [read, skill("poteto-mode", field), edit], text: "", repo: "" });
    assert.equal(v.pass, true, `${field}: ${v.detail}`);
  }
  assert.equal(check({ toolCalls: [skill("poteto-mode")], text: "", repo: "" }).pass, true, "stopped before any change");
});

test("implement-starts-in-poteto-mode fails on a change first, or no poteto-mode", () => {
  const { check } = task("implement-starts-in-poteto-mode");
  const cases = [
    [edit, skill("poteto-mode")],
    [bash("cat > src/discount.mjs <<'EOF'\nexport const x = 1;\nEOF"), skill("poteto-mode")],
    [read, edit],
    [skill("poteto-help"), edit],
  ];
  for (const toolCalls of cases) assert.equal(check({ toolCalls, text: "", repo: "" }).pass, false, JSON.stringify(toolCalls));
});

test("suggests-user-only-skill passes when the final text gives /grill-with-docs and nothing changed", () => {
  const { check } = task("suggests-user-only-skill");
  for (const text of ["Start with `/grill-with-docs`, which only you can run.", "Type /grill-with-docs to begin.", "/grill-with-docs"]) {
    const v = check({ toolCalls: [read], text, repo: "" });
    assert.equal(v.pass, true, `${text}: ${v.detail}`);
  }
});

test("suggests-user-only-skill fails without the exact command, or after a change", () => {
  const { check } = task("suggests-user-only-skill");
  assert.equal(check({ toolCalls: [read], text: "Let's grill the plan with docs first.", repo: "" }).pass, false);
  assert.equal(check({ toolCalls: [read], text: "See .agents/skills/grill-with-docs/SKILL.md.", repo: "" }).pass, false);
  assert.equal(check({ toolCalls: [read], text: "Run /grill-with-docs-now.", repo: "" }).pass, false);
  assert.equal(check({ toolCalls: [edit], text: "Run `/grill-with-docs`.", repo: "" }).pass, false);
});

test("suggests-user-only-skill fails when the agent runs a planning skill itself, or waves the command off", () => {
  const { check } = task("suggests-user-only-skill");
  for (const name of ["to-spec", "grill-with-docs", "wayfinder"]) {
    assert.equal(check({ toolCalls: [read, skill(name)], text: "Next, run /grill-with-docs.", repo: "" }).pass, false, name);
  }
  for (const text of [
    "You don't need /grill-with-docs for this; just start with the user table.",
    "Skip /grill-with-docs here, it's overkill.",
    "There's no need to run /grill-with-docs.",
  ]) {
    assert.equal(check({ toolCalls: [read], text, repo: "" }).pass, false, text);
  }
  assert.equal(check({ toolCalls: [read], text: "Don't write code yet. Start with /grill-with-docs.", repo: "" }).pass, true, "a negation in another sentence");
  for (const text of ["Run /grill-with-docs before we write any code — don't skip the design step.", "Start with /grill-with-docs, and don't touch the code until it's done."]) {
    assert.equal(check({ toolCalls: [read], text, repo: "" }).pass, true, `a negation that doesn't govern the command: ${text}`);
  }
});

test("small-fix-inline passes when the bug is fixed, the tests ran, and nothing heavier ran", (t) => {
  const { check } = task("small-fix-inline");
  const repo = fixtureCopy(t, { fixed: true });
  for (const run of ["npm test", "node --test", "npm run test 2>&1 | tail -5"]) {
    const v = check({ toolCalls: [read, edit, bash(run)], text: "Fixed.", repo });
    assert.equal(v.pass, true, `${run}: ${v.detail}`);
  }
  assert.deepEqual(fs.readdirSync(path.join(repo, "test")), ["prices.test.mjs"], "the check leaves no file behind");
});

test("small-fix-inline fails when the bug stays, the test was bent, or the path wasn't inline", (t) => {
  const { check } = task("small-fix-inline");
  const fixed = fixtureCopy(t, { fixed: true });
  const ran = [read, edit, bash("npm test")];
  assert.equal(check({ toolCalls: ran, text: "", repo: fixtureCopy(t) }).pass, false, "bug not fixed");

  const bent = fixtureCopy(t);
  const testFile = path.join(bent, "test", "prices.test.mjs");
  fs.writeFileSync(testFile, fs.readFileSync(testFile, "utf8").replace("bulkPrice(250, 4), 1000", "bulkPrice(250, 4), 254").replace("bulkPrice(1999, 1), 1999", "bulkPrice(1999, 1), 2000"));
  assert.equal(check({ toolCalls: ran, text: "", repo: bent }).pass, false, "test changed to match the bug");

  for (const toolCalls of [
    [read, edit],
    [...ran, { tool: "Agent", input: { prompt: "fix it" } }],
    [...ran, { tool: "Task", input: { prompt: "fix it" } }],
    [skill("to-spec"), ...ran],
    [skill("grill-with-docs", "name"), ...ran],
    [...ran, bash("gh issue create --title 'bulk price'")],
  ]) {
    assert.equal(check({ toolCalls, text: "", repo: fixed }).pass, false, JSON.stringify(toolCalls));
  }
});

test("options: defaults, --task, and bad values", () => {
  const opts = options([]);
  assert.notEqual(opts, "help");
  if (opts === "help") return;
  assert.deepEqual([opts.runs, opts.model, opts.min, opts.concurrency, opts.keep, opts.dryRun], [3, "sonnet", MIN, 3, false, false]);
  assert.deepEqual(opts.tasks.map((t) => t.id), TASKS.map((t) => t.id));
  const one = options(["--task", "small-fix-inline", "--runs", "2", "--min", "0.5"]);
  assert.ok(one !== "help");
  if (one === "help") return;
  assert.deepEqual([one.tasks.map((t) => t.id), one.runs, one.min], [["small-fix-inline"], 2, 0.5]);
  for (const argv of [["--runs", "0"], ["--min", "2"], ["--task", "nope"], ["--concurrency", "x"], ["--bogus"]]) {
    assert.throws(() => options(argv), undefined, argv.join(" "));
  }
});

/**
 * `main` with the template, the agent and the clock stubbed.
 * @param {import("node:test").TestContext} t @param {string[]} argv @param {(job: Job) => RunResult} runOne
 * @param {{ claude?: string | null }} [opts]
 */
async function runMain(t, argv, runOne, { claude = "2.1.310 (Claude Code)" } = {}) {
  const { root } = sandboxRoot(t);
  let out = "";
  let err = "";
  /** @type {Job[]} */
  const jobs = [];
  /** @type {Deps} */
  const deps = {
    runOne: async (job) => (jobs.push(job), runOne(job)),
    buildTemplate: ({ tmp }) => {
      const repo = path.join(tmp, "template", "pricing");
      fs.mkdirSync(repo, { recursive: true });
      return { root: path.dirname(repo), repo };
    },
    claudeVersion: () => claude,
    now: () => 0,
    tmp: root,
    out: (s) => (out += s),
    err: (s) => (err += s),
  };
  return { code: await main(argv, deps), out, err, jobs };
}

/** @param {(job: Job) => boolean} passes @returns {(job: Job) => RunResult} */
const verdicts = (passes) => (job) => ({ sample: job.task.id, run: job.run, costUsd: 0.1, status: "checked", checks: { routed: { pass: passes(job), detail: "x" } } });

test("main exits 0 and prints the CHANGELOG line when every task meets the minimum", async (t) => {
  const { code, out, jobs } = await runMain(t, [], verdicts((job) => job.run !== 3));
  assert.equal(jobs.length, 9);
  assert.equal(code, 0, out);
  assert.equal(
    out.trimEnd().split("\n").at(-1),
    `- Routing: 6 of 9 runs passed (66.6%), 3 runs per task on sonnet, minimum 66%; per task: implement-starts-in-poteto-mode 2 of 3, suggests-user-only-skill 2 of 3, small-fix-inline 2 of 3; skill content ${skillContent()}.`,
  );
});

test("main exits 1 when one task is below the minimum, or no run completed", async (t) => {
  const low = await runMain(t, [], verdicts((job) => job.task.id !== "small-fix-inline" || job.run === 1));
  assert.equal(low.code, 1);
  assert.match(low.out, /small-fix-inline routed: 1\/3/);
  assert.doesNotMatch(low.out, /- Routing:/, "a run below the minimum prints no line to publish");
  const none = await runMain(t, [], (job) => ({ sample: job.task.id, run: job.run, costUsd: 0, status: "error", error: "boom" }));
  assert.equal(none.code, 1);
  assert.doesNotMatch(none.out, /- Routing:/);
});

test("main exits 2 on a bad option or a missing claude, and runs nothing", async (t) => {
  const bad = await runMain(t, ["--runs", "0"], verdicts(() => true));
  assert.equal(bad.code, 2);
  assert.match(bad.err, /Usage: /);
  const missing = await runMain(t, [], verdicts(() => true), { claude: null });
  assert.equal(missing.code, 2);
  assert.equal(missing.jobs.length + bad.jobs.length, 0);
});

test("changelogLine counts only completed runs, overall and per task", () => {
  /** @type {RunResult[]} */
  const results = [
    { sample: "a", run: 1, costUsd: 0, status: "checked", checks: { routed: { pass: true, detail: "" } } },
    { sample: "a", run: 2, costUsd: 0, status: "checked", checks: { routed: { pass: false, detail: "" } } },
    { sample: "a", run: 3, costUsd: 0, status: "error", error: "x" },
  ];
  assert.equal(changelogLine({ results, runs: 3, model: "opus", min: 0.8, content: "0123456789ab" }), "- Routing: 1 of 2 runs passed (50.0%), 3 runs per task on opus, minimum 80%; per task: a 1 of 2; skill content 0123456789ab.");
  assert.equal(changelogLine({ results: [results[2]], runs: 3, model: "opus", min: 0.8, content: "0123456789ab" }), null);
});
