// The Update release check's checks and release line, run on recorded states,
// and its machine update run end to end on stand-ins for the commands. No agent
// and no network: the states are built here, and the skills step is stood in for.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHECKS, MACHINE_CHECKS, releaseLine } from "../evals/update/checks.mjs";
import { updateMachine } from "../evals/update/run.mjs";
import { setup } from "../skills/metastack/scripts/machine.mjs";
import { update } from "../skills/metastack/scripts/update.mjs";
import { installSkills } from "./eval-machine.mjs";
import { PACKAGE } from "./helpers.mjs";

/** @typedef {import("../evals/update/checks.mjs").UpdateState} UpdateState */
/** @typedef {import("../evals/update/checks.mjs").MachineState} MachineState */

const H = (/** @type {string} */ c) => "sha256:" + c.repeat(64);
const WORKFLOW = "docs/agents/workflow.md";
const HOOKS = "/machine/metastack/hooks";
const REFUSED = "A .pem file is staged. Keys stay out of git: unstage it.\nmetastack: commit refused by the 00-no-key-files check. Fix what it names above, stage the fix, and commit again.\n";
const PINS = () => ({
  installed: ["grilling", "triage"],
  expected: [
    { name: "grilling", source: "mattpocock/skills", revision: "c".repeat(40) },
    { name: "triage", source: "mattpocock/skills", revision: "c".repeat(40) },
  ],
  lock: /** @type {Record<string, import("../evals/update/checks.mjs").LockEntry>} */ ({
    grilling: { source: "mattpocock/skills", commit: "c".repeat(40) },
    triage: { source: "mattpocock/skills", ref: "c".repeat(40) },
  }),
});

/** The state a correct move of a repository leaves. @returns {UpdateState} */
function passing() {
  return {
    from: { sha: "54f339a", revision: "0.1.0" },
    to: { revision: "0.2.0" },
    own: {
      before: { "AGENTS.md": H("a"), "docs/agents/coding-standards.md": H("b"), "src/main.tsx": H("5") },
      after: { "AGENTS.md": H("a"), "docs/agents/coding-standards.md": H("b"), "src/main.tsx": H("5") },
      named: ["AGENTS.md", "docs/agents/coding-standards.md"],
    },
    managedEdit: {
      path: WORKFLOW,
      edited: H("c"),
      after: H("c"),
      output: `  .githooks/pre-commit: removed\nLeft to clear in this repository:\n  ${WORKFLOW}: changed since Metastack wrote it, so it stays, as a file that is yours.\n`,
    },
    maintainerSkill: {
      name: "house-style",
      lockBefore: { source: "./house-style", sourceType: "local", computedHash: "1".repeat(64) },
      lockAfter: { source: "./house-style", sourceType: "local", computedHash: "1".repeat(64) },
      folderBefore: { ".agents/skills/house-style/SKILL.md": H("d"), ".claude/skills/house-style": "link:../../.agents/skills/house-style" },
      folderAfter: { ".agents/skills/house-style/SKILL.md": H("d"), ".claude/skills/house-style": "link:../../.agents/skills/house-style" },
    },
    gone: {
      files: [".githooks/pre-commit", ".metastack/worktree-create.mjs"],
      skills: [".agents/skills/metastack", ".agents/skills/grilling", ".claude/skills/grilling"],
      left: [],
      locked: [],
    },
    manifest: {
      schemaBefore: 1,
      schemaAfter: 2,
      recordsSkills: false,
      scripts: [
        { name: "00-no-key-files", path: ".githooks/pre-commit.d/00-no-key-files", runnable: true },
        { name: "commit-gate", path: ".githooks/pre-commit.d/commit-gate", runnable: true },
      ],
      checks: {
        "pre-commit": [
          { name: "00-no-key-files", run: ".githooks/pre-commit.d/00-no-key-files" },
          { name: "commit-gate", run: ".githooks/pre-commit.d/commit-gate" },
        ],
      },
    },
    proof: {
      check: "00-no-key-files",
      says: "Keys stay out of git",
      before: { status: 1, output: REFUSED },
      violating: { status: 1, output: REFUSED, committed: false },
      control: { status: 0, output: "" },
      hooksPath: HOOKS,
      machineHooks: HOOKS,
      ownHooksPath: "",
      oldHook: false,
    },
    applied: { revision: "0.2.0", where: "the Manifest", ...PINS() },
    git: {
      headBefore: "f".repeat(40),
      headAfter: "f".repeat(40),
      staged: [],
      changed: [".agents/skills/metastack/SKILL.md", ".claude/skills/grilling", ".githooks/pre-commit", ".metastack/manifest.json", "skills-lock.json"],
      owned: [".agents/skills/metastack", ".agents/skills/metastack/", ".claude/skills/grilling", ".claude/skills/grilling/", ".githooks/pre-commit", ".metastack/manifest.json", "skills-lock.json", WORKFLOW],
    },
  };
}

/** The state a correct update of a machine leaves. @returns {MachineState} */
function machinePassing() {
  const block = "<!-- metastack:start -->\nthe guide\n<!-- metastack:end -->";
  return {
    from: { sha: "abcdef1", revision: "0.2.0" },
    to: { revision: "0.3.0" },
    applied: { revision: "0.3.0", where: "the machine's record", moved: 1, ...PINS() },
    guide: { want: "the guide\n", file: "the guide\n", wantBlock: block, blocks: [{ file: "/home/.claude/CLAUDE.md", text: block }] },
    hooks: { folder: HOOKS, names: ["pre-commit", "post-checkout"], stale: [], hooksPath: HOOKS },
    ownLines: { file: "/home/.claude/CLAUDE.md", lines: "# Mine\n", before: `${block}\n\n# Mine\n`, after: `${block}\n\n# Mine\n` },
  };
}

/** @template S @param {{ id: string, run: (s: S) => import("../evals/update/checks.mjs").CheckResult }[]} list @param {() => S} state */
const runner = (list, state) => (/** @type {string} */ id, /** @type {(s: S) => void} */ mutate) => {
  const c = list.find((c) => c.id === id);
  assert.ok(c, `no check ${id}`);
  const s = state();
  mutate?.(s);
  return c.run(s);
};
const run = runner(CHECKS, passing);
const runMachine = runner(MACHINE_CHECKS, machinePassing);
/** @param {import("../evals/update/checks.mjs").CheckResult} r @param {RegExp} [like] */
const fails = (r, like) => {
  assert.equal(r.pass, false, r.detail);
  if (like) assert.match(r.detail, like);
};

test("every check passes on the state a correct move of a repository leaves", () => {
  for (const c of CHECKS) {
    const r = c.run(passing());
    assert.equal(r.pass, true, `${c.id}: ${r.detail}`);
  }
});

test("repo-owned-unchanged fails when a file of the maintainer's changed or went missing", () => {
  fails(run("repo-owned-unchanged", (s) => (s.own.after["AGENTS.md"] = H("e"))), /AGENTS\.md/);
  fails(run("repo-owned-unchanged", (s) => (s.own.after["src/main.tsx"] = null)), /src\/main\.tsx \(missing\)/);
  fails(run("repo-owned-unchanged", (s) => (s.own.named = [])), /nothing was compared/);
  fails(run("repo-owned-unchanged", (s) => s.own.named.push("lint-staged.config.mjs")), /never compared: lint-staged\.config\.mjs/);
});

test("edited-managed-kept fails when the edit is deleted or overwritten, or the file is kept without a word", () => {
  fails(run("edited-managed-kept", (s) => (s.managedEdit.after = null)), /deleted/);
  fails(run("edited-managed-kept", (s) => (s.managedEdit.after = H("9"))), /overwr/);
  fails(run("edited-managed-kept", (s) => (s.managedEdit.output = "Metastack 0.2.0 applied.\n")), /without naming it/);
  // A line that says the file was removed, or that only mentions it inside another file's line, does not name it as kept.
  fails(run("edited-managed-kept", (s) => (s.managedEdit.output = `  ${WORKFLOW}: removed\n`)));
  fails(run("edited-managed-kept", (s) => (s.managedEdit.output = `  AGENTS.md:12: names ${WORKFLOW}, which Metastack removed\n`)));
});

test("maintainer-skill-survives fails when the skill's folder, link or lock entry changed", () => {
  fails(run("maintainer-skill-survives", (s) => (s.maintainerSkill.lockAfter = undefined)), /skills-lock\.json/);
  fails(run("maintainer-skill-survives", (s) => delete s.maintainerSkill.folderAfter[".claude/skills/house-style"]), /\.claude\/skills\/house-style/);
  fails(run("maintainer-skill-survives", (s) => (s.maintainerSkill.folderAfter[".agents/skills/house-style/SKILL.md"] = H("9"))), /SKILL\.md/);
  fails(
    run("maintainer-skill-survives", (s) => {
      s.maintainerSkill.folderBefore = {};
      s.maintainerSkill.folderAfter = {};
    }),
    /never installed/,
  );
});

test("copies-gone fails while a file Metastack wrote, a skill it installed, or its skills-lock.json line is still there", () => {
  fails(run("copies-gone", (s) => (s.gone.left = [".githooks/pre-commit"])), /\.githooks\/pre-commit/);
  fails(run("copies-gone", (s) => (s.gone.left = [".claude/skills/grilling"])), /grilling/);
  fails(run("copies-gone", (s) => (s.gone.locked = ["triage"])), /skills-lock\.json: triage/);
  fails(run("copies-gone", (s) => (s.gone.skills = [])), /nothing was compared/);
  fails(run("copies-gone", (s) => (s.gone.files = [])), /nothing was compared/);
});

test("checks-carried fails on the old schema, recorded skills, a dropped or reordered check, or a script that is gone", () => {
  fails(run("checks-carried", (s) => (s.manifest.schemaAfter = 1)), /schema 1/);
  fails(run("checks-carried", (s) => (s.manifest.schemaBefore = 2)), /started on schema 2/);
  fails(run("checks-carried", (s) => (s.manifest.recordsSkills = true)), /records skills/);
  fails(run("checks-carried", (s) => (s.manifest.checks = {})), /pre-commit checks are null/);
  fails(run("checks-carried", (s) => /** @type {any} */ (s.manifest.checks)["pre-commit"].pop()), /commit-gate/);
  fails(run("checks-carried", (s) => /** @type {any} */ (s.manifest.checks)["pre-commit"].reverse()));
  fails(run("checks-carried", (s) => (/** @type {any} */ (s.manifest.checks)["pre-commit"][0].run = "true")));
  fails(run("checks-carried", (s) => (s.manifest.scripts[1].runnable = false)), /commit-gate/);
  fails(run("checks-carried", (s) => (s.manifest.scripts = [])), /nothing was carried/);
});

test("carried-check-refuses fails when the commit goes through, is refused by something else, or the old hook could have done it", () => {
  fails(run("carried-check-refuses", (s) => (s.proof.violating = { status: 0, output: "", committed: true })), /went through/);
  fails(run("carried-check-refuses", (s) => (s.proof.violating.output = "metastack: commit refused by the commit-gate check.\n")), /not by the 00-no-key-files check/);
  // The check's own message with no word from the machine's hook is 0.1.0's hook, or the script run by hand.
  fails(run("carried-check-refuses", (s) => (s.proof.violating.output = "A .pem file is staged. Keys stay out of git: unstage it.\n")), /not by the 00-no-key-files check/);
  fails(run("carried-check-refuses", (s) => (s.proof.oldHook = true)), /\.githooks\/pre-commit is still 0\.1\.0's hook/);
  fails(run("carried-check-refuses", (s) => (s.proof.ownHooksPath = ".githooks")), /own core\.hooksPath is still \.githooks/);
  fails(run("carried-check-refuses", (s) => (s.proof.hooksPath = "")), /default folder/);
  fails(run("carried-check-refuses", (s) => (s.proof.before = { status: 0, output: "" })), /nothing to carry/);
});

test("carried-check-refuses needs the same commit without the forbidden file to get past that check", () => {
  // Stopped by the same check: it refuses everything, so its refusal proves nothing.
  fails(run("carried-check-refuses", (s) => (s.proof.control = { status: 1, output: REFUSED })), /still stopped/);
  // Stopped with no check named: git itself failed.
  fails(run("carried-check-refuses", (s) => (s.proof.control = { status: 128, output: "fatal: unable to write new index file\n" })), /still stopped/);
  // Stopped by the next check for its own reason: the first one let it past.
  const next = run("carried-check-refuses", (s) => (s.proof.control = { status: 1, output: "error: Script not found\nmetastack: commit refused by the commit-gate check.\n" }));
  assert.equal(next.pass, true, next.detail);
  assert.match(next.detail, /reached the commit-gate check/);
});

test("applied-new-revision fails on the old revision, a missing or extra skill, or a skill off its pin", () => {
  fails(run("applied-new-revision", (s) => (s.applied.revision = "0.1.0")), /the Manifest records 0\.1\.0, not 0\.2\.0/);
  fails(run("applied-new-revision", (s) => (s.applied.installed = ["grilling"])), /missing triage/);
  fails(run("applied-new-revision", (s) => s.applied.installed.push("old-skill")), /extra old-skill/);
  fails(run("applied-new-revision", (s) => (s.applied.lock.triage = { source: "mattpocock/skills", commit: "d".repeat(40) })), /triage/);
  fails(run("applied-new-revision", (s) => (s.applied.lock.grilling = { source: "someone/fork", commit: "c".repeat(40) })), /grilling/);
  fails(run("applied-new-revision", (s) => delete s.applied.lock.grilling), /grilling \(missing/);
});

test("one-change fails on a commit, a staged change, or no change at all", () => {
  fails(run("one-change", (s) => (s.git.headAfter = "e".repeat(40))), /commit/);
  fails(run("one-change", (s) => (s.git.staged = ["skills-lock.json"])), /skills-lock\.json/);
  fails(run("one-change", (s) => (s.git.changed = [])));
});

test("only-metastack-paths fails when the move changed a path that was not Metastack's", () => {
  fails(run("only-metastack-paths", (s) => s.git.changed.push("src/main.tsx")), /src\/main\.tsx/);
  fails(run("only-metastack-paths", (s) => s.git.changed.push(WORKFLOW + ".bak")));
  // A folder covers only the paths inside it, not a sibling sharing its name's start.
  fails(run("only-metastack-paths", (s) => s.git.changed.push(".agents/skills/metastack-extra/SKILL.md")));
  fails(run("only-metastack-paths", (s) => s.git.changed.push(".agents/skills/house-style/SKILL.md")), /house-style/);
});

test("every machine check passes on the state a correct update of a machine leaves", () => {
  for (const c of MACHINE_CHECKS) {
    const r = c.run(machinePassing());
    assert.equal(r.pass, true, `${c.id}: ${r.detail}`);
  }
});

test("a machine check fails on the old revision, old pins, a stale guide or hook, or lost lines of the maintainer's", () => {
  fails(runMachine("applied-new-revision", (s) => (s.applied.revision = "0.2.0")), /the machine's record records 0\.2\.0, not 0\.3\.0/);
  fails(runMachine("applied-new-revision", (s) => (s.applied.lock.triage = { source: "mattpocock/skills", commit: "b".repeat(40) })), /triage/);
  fails(runMachine("guide-replaced", (s) => (s.guide.file = "the earlier guide\n")), /not the one this revision writes/);
  fails(runMachine("guide-replaced", (s) => (s.guide.file = null)), /missing/);
  fails(runMachine("guide-replaced", (s) => (s.guide.blocks[0].text = "<!-- metastack:start -->\nthe earlier guide\n<!-- metastack:end -->")), /CLAUDE\.md/);
  fails(runMachine("guide-replaced", (s) => (s.guide.blocks[0].text = null)), /no markers/);
  fails(runMachine("guide-replaced", (s) => (s.guide.blocks = [])), /nothing was compared/);
  fails(runMachine("hooks-replaced", (s) => (s.hooks.stale = ["pre-commit"])), /pre-commit/);
  fails(runMachine("hooks-replaced", (s) => (s.hooks.hooksPath = "")), /not set/);
  fails(runMachine("hooks-replaced", (s) => (s.hooks.hooksPath = "/elsewhere/hooks")), /elsewhere/);
  fails(runMachine("hooks-replaced", (s) => (s.hooks.names = [])), /nothing was compared/);
  fails(runMachine("own-lines-kept", (s) => (s.ownLines.after = "<!-- metastack:start -->")), /removed or changed/);
  fails(runMachine("own-lines-kept", (s) => (s.ownLines.after = null)), /gone/);
  fails(runMachine("own-lines-kept", (s) => (s.ownLines.before = "")), /nothing was compared/);
});

/** The line a later revision adds to the workflow guide, and the skill it pins at another commit. */
const NEW_LINE = "A later revision's own line in the workflow guide.";
const NEW_PIN = "9".repeat(40);

/**
 * A later revision than this checkout's: a higher version, one more line in the workflow guide, one source at another commit.
 * @param {string} dir @returns {{ revision: string, moved: number }}
 */
function laterRevision(dir) {
  fs.cpSync(PACKAGE, dir, { recursive: true });
  const changelog = path.join(dir, "CHANGELOG.md");
  const text = fs.readFileSync(changelog, "utf8");
  const [major, minor] = (text.match(/^## (\d+)\.(\d+)\.\d+$/m) ?? []).slice(1).map(Number);
  const revision = `${major}.${minor + 1}.0`;
  fs.writeFileSync(changelog, text.replace(/^## /m, `## ${revision}\n\n### Files Metastack manages\n\n- One more line in the workflow guide.\n\n## `));
  fs.appendFileSync(path.join(dir, "modules", "core", "workflow.md"), `\n${NEW_LINE}\n`);
  const catalog = JSON.parse(fs.readFileSync(path.join(dir, "catalog.json"), "utf8"));
  const source = catalog.sources.find((/** @type {{ when: string }} */ s) => s.when === "always");
  source.revision = NEW_PIN;
  fs.writeFileSync(path.join(dir, "catalog.json"), JSON.stringify(catalog, null, 2) + "\n");
  return { revision, moved: source.skills.length };
}

/**
 * The commands the machine update runs, in this process: Metastack's own setup and update, with the skills step
 * stood in for so nothing is downloaded. `updating: false` is an update command that exits 0 and does nothing.
 * @param {{ updating?: boolean }} [o] @returns {import("../evals/update/run.mjs").Run}
 */
function inProcess({ updating = true } = {}) {
  /** @type {import("../evals/update/run.mjs").Run} */
  const run = (cmd, args, { cwd, env }) => {
    const [script = "", ...rest] = args;
    const pkg = path.dirname(path.dirname(script));
    /** @type {string[]} */
    const lines = [];
    if (cmd === process.execPath && script.endsWith("/scripts/machine.mjs") && rest[0] === "setup") {
      const first = !fs.existsSync(path.join(String(env.METASTACK_HOME), "machine.json"));
      setup({ env, pkg, log: (l) => lines.push(l), applySkills: /** @type {any} */ (installSkills) });
      // The earlier revision's hooks are not this one's, so the update has hooks to replace.
      const hooks = path.join(String(env.METASTACK_HOME), "hooks");
      if (first) for (const name of fs.readdirSync(hooks)) fs.appendFileSync(path.join(hooks, name), "# as an earlier revision wrote it\n");
      return { status: 0, output: lines.join("\n") };
    }
    if (cmd === process.execPath && script.endsWith("/scripts/update.mjs")) {
      if (!updating) return { status: 0, output: "" };
      const fetch = () => assert.fail("a --local update fetches nothing");
      const status = update({ env, pkg, local: rest.includes("--local"), log: (l) => lines.push(l), fetch, setup: () => /** @type {any} */ (run(cmd, [path.join(pkg, "scripts", "machine.mjs"), "setup"], { cwd, env })) });
      return { status, output: lines.join("\n") };
    }
    assert.equal(cmd, "git", `an unexpected command: ${cmd} ${args.join(" ")}`);
    const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
  };
  return run;
}

/** @param {import("node:test").TestContext} t @param {{ updating?: boolean }} [o] */
async function updated(t, o) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-update-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const later = laterRevision(path.join(root, "later"));
  const state = await updateMachine({ from: "a".repeat(40), to: path.join(root, "later"), oldPkg: PACKAGE, root, say: () => {}, run: inProcess(o) });
  return { root, later, state, results: Object.fromEntries(MACHINE_CHECKS.map((c) => [c.id, c.run(state)])) };
}

test("a machine set up by one revision and updated to a later one passes every machine check", async (t) => {
  const { root, later, state, results } = await updated(t);
  for (const [id, r] of Object.entries(results)) assert.equal(r.pass, true, `${id}: ${r.detail}`);
  // The update had something to do in each part the checks look at.
  assert.notEqual(state.from.revision, later.revision);
  assert.equal(state.to.revision, later.revision);
  assert.equal(state.applied.moved, later.moved);
  assert.ok(later.moved > 0);
  assert.ok(state.guide.want.includes(NEW_LINE));
  assert.ok(fs.readFileSync(state.ownLines.file, "utf8").includes(NEW_LINE));
  assert.equal(state.ownLines.file, path.join(root, "machine", "home", ".claude", "CLAUDE.md"));
  assert.equal(state.hooks.hooksPath, path.join(root, "machine", "metastack", "hooks"));
  assert.ok(state.hooks.names.includes("pre-commit"));
});

test("an update command that changes nothing fails the machine checks that an update has work for", async (t) => {
  const { results } = await updated(t, { updating: false });
  fails(results["applied-new-revision"], /the machine's record records/);
  fails(results["guide-replaced"]);
  fails(results["hooks-replaced"], /pre-commit/);
  assert.equal(results["own-lines-kept"].pass, true, results["own-lines-kept"].detail);
});

test("the release line names the earlier commit, its revision and every check in order", () => {
  assert.equal(
    releaseLine({ sha: "54f339a", revision: "0.1.0" }, ["repo-owned-unchanged", "one-change"], "0123456789ab"),
    "- Update check: from 54f339a (0.1.0) to this revision, every check passed; checks: repo-owned-unchanged, one-change; skill content 0123456789ab.",
  );
  assert.equal(
    releaseLine({ sha: "54f339a02a4d5d1f0e7a1b1c9d2c3e4f5a6b7c8d", revision: "0.1.0" }, CHECKS.map((c) => c.id), "0123456789ab"),
    `- Update check: from 54f339a (0.1.0) to this revision, every check passed; checks: ${CHECKS.map((c) => c.id).join(", ")}; skill content 0123456789ab.`,
  );
});

test("the two lists name their checks in order", () => {
  assert.deepEqual(CHECKS.map((c) => c.id), [
    "repo-owned-unchanged",
    "edited-managed-kept",
    "maintainer-skill-survives",
    "copies-gone",
    "checks-carried",
    "carried-check-refuses",
    "applied-new-revision",
    "one-change",
    "only-metastack-paths",
  ]);
  assert.deepEqual(MACHINE_CHECKS.map((c) => c.id), ["applied-new-revision", "guide-replaced", "hooks-replaced", "own-lines-kept"]);
});
