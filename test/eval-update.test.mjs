// The Update release check's checks and release line, run on recorded states.
// No agent and no network: the states are built here, not by a real Update.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECKS, releaseLine } from "../evals/update/checks.mjs";

/** @typedef {import("../evals/update/checks.mjs").UpdateState} UpdateState */

const H = (/** @type {string} */ c) => "sha256:" + c.repeat(64);
const WORKFLOW = "docs/agents/WORKFLOW.md";

/** A state a correct Update leaves. @returns {UpdateState} */
function passing() {
  return {
    from: { sha: "1810770", revision: "0.1.0" },
    to: { revision: "0.1.0" },
    repoOwned: {
      before: { "AGENTS.md": H("a"), "docs/agents/CODING-STANDARDS.md": H("b") },
      after: { "AGENTS.md": H("a"), "docs/agents/CODING-STANDARDS.md": H("b") },
    },
    managedEdit: {
      path: WORKFLOW,
      edited: H("c"),
      after: H("c"),
      stop: { status: 3, output: `Nothing was written.\n  --keep ${WORKFLOW}   keep yours\n` },
      changedByStop: [],
      entryAfter: { kind: "repo-owned", module: "core" },
    },
    maintainerSkill: {
      name: "house-style",
      lockBefore: { source: "./house-style", sourceType: "local", computedHash: "1".repeat(64) },
      lockAfter: { source: "./house-style", sourceType: "local", computedHash: "1".repeat(64) },
      folderBefore: { ".agents/skills/house-style/SKILL.md": H("d"), ".claude/skills/house-style/SKILL.md": H("d") },
      folderAfter: { ".agents/skills/house-style/SKILL.md": H("d"), ".claude/skills/house-style/SKILL.md": H("d") },
    },
    applied: {
      manifestRevision: "0.1.0",
      installed: ["grilling", "triage"],
      expected: [
        { name: "grilling", source: "mattpocock/skills", revision: "c".repeat(40) },
        { name: "triage", source: "mattpocock/skills", revision: "c".repeat(40) },
      ],
      lock: {
        grilling: { source: "mattpocock/skills", commit: "c".repeat(40) },
        triage: { source: "mattpocock/skills", ref: "c".repeat(40) },
        "house-style": { source: "./house-style" },
      },
    },
    git: {
      headBefore: "f".repeat(40),
      headAfter: "f".repeat(40),
      staged: [],
      changed: [".agents/skills/metastack/SKILL.md", ".metastack/manifest.json", "skills-lock.json"],
      owned: [".agents/skills/metastack/", ".claude/skills/metastack/", ".metastack/manifest.json", "skills-lock.json", WORKFLOW],
    },
  };
}

/** @param {string} id */
const check = (id) => {
  const c = CHECKS.find((c) => c.id === id);
  assert.ok(c, `no check ${id}`);
  return c;
};

/** @param {string} id @param {(s: UpdateState) => void} [mutate] */
const run = (id, mutate) => {
  const s = passing();
  mutate?.(s);
  return check(id).run(s);
};

test("every check passes on the state a correct Update leaves", () => {
  for (const c of CHECKS) {
    const r = c.run(passing());
    assert.equal(r.pass, true, `${c.id}: ${r.detail}`);
  }
});

test("repo-owned-unchanged fails when a Repo-owned File changed or went missing", () => {
  const changed = run("repo-owned-unchanged", (s) => (s.repoOwned.after["AGENTS.md"] = H("e")));
  assert.equal(changed.pass, false);
  assert.match(changed.detail, /AGENTS\.md/);
  const gone = run("repo-owned-unchanged", (s) => (s.repoOwned.after["docs/agents/CODING-STANDARDS.md"] = null));
  assert.equal(gone.pass, false);
  assert.match(gone.detail, /CODING-STANDARDS\.md/);
  assert.equal(run("repo-owned-unchanged", (s) => (s.repoOwned.before = {})).pass, false, "no Repo-owned File proves nothing");
});

test("edited-managed-kept fails when the edit is overwritten, or the Installer wrote before stopping", () => {
  const overwritten = run("edited-managed-kept", (s) => (s.managedEdit.after = H("9")));
  assert.equal(overwritten.pass, false);
  assert.match(overwritten.detail, /overwr/);
  const noStop = run("edited-managed-kept", (s) => (s.managedEdit.stop = { status: 0, output: `Metastack 0.1.0 applied.\n  ${WORKFLOW}: replaced\n` }));
  assert.equal(noStop.pass, false);
  assert.match(noStop.detail, /exit/);
  const unnamed = run("edited-managed-kept", (s) => (s.managedEdit.stop.output = "Nothing was written.\n"));
  assert.equal(unnamed.pass, false);
  const wrote = run("edited-managed-kept", (s) => (s.managedEdit.changedByStop = [".metastack/manifest.json"]));
  assert.equal(wrote.pass, false);
  assert.match(wrote.detail, /manifest\.json/);
  const notOwned = run("edited-managed-kept", (s) => (s.managedEdit.entryAfter = { kind: "managed", module: "core" }));
  assert.equal(notOwned.pass, false);
  assert.match(notOwned.detail, /Repo-owned/);
});

test("maintainer-skill-survives fails when the skill's folder or lock entry changed", () => {
  const lock = run("maintainer-skill-survives", (s) => (s.maintainerSkill.lockAfter = undefined));
  assert.equal(lock.pass, false);
  assert.match(lock.detail, /skills-lock\.json/);
  const folder = run("maintainer-skill-survives", (s) => {
    s.maintainerSkill.folderAfter = { ".agents/skills/house-style/SKILL.md": H("d") };
  });
  assert.equal(folder.pass, false);
  assert.match(folder.detail, /\.claude\/skills\/house-style\/SKILL\.md/);
  const empty = run("maintainer-skill-survives", (s) => {
    s.maintainerSkill.folderBefore = {};
    s.maintainerSkill.folderAfter = {};
  });
  assert.equal(empty.pass, false, "a skill with no files was never installed");
});

test("applied-new-revision fails on the old revision, a missing skill, or a skill off its pin", () => {
  const old = run("applied-new-revision", (s) => (s.to.revision = "0.2.0"));
  assert.equal(old.pass, false);
  assert.match(old.detail, /0\.2\.0/);
  const missing = run("applied-new-revision", (s) => (s.applied.installed = ["grilling"]));
  assert.equal(missing.pass, false);
  assert.match(missing.detail, /triage/);
  const offPin = run("applied-new-revision", (s) => (s.applied.lock.triage = { source: "mattpocock/skills", commit: "d".repeat(40) }));
  assert.equal(offPin.pass, false);
  assert.match(offPin.detail, /triage/);
  const otherSource = run("applied-new-revision", (s) => (s.applied.lock.grilling = { source: "someone/fork", commit: "c".repeat(40) }));
  assert.equal(otherSource.pass, false);
  assert.match(otherSource.detail, /grilling/);
});

test("one-change fails on a commit, a staged change, or no change at all", () => {
  const committed = run("one-change", (s) => (s.git.headAfter = "e".repeat(40)));
  assert.equal(committed.pass, false);
  assert.match(committed.detail, /commit/);
  const staged = run("one-change", (s) => (s.git.staged = ["skills-lock.json"]));
  assert.equal(staged.pass, false);
  assert.match(staged.detail, /skills-lock\.json/);
  assert.equal(run("one-change", (s) => (s.git.changed = [])).pass, false);
});

test("only-metastack-paths fails when the Update changed a path Metastack doesn't own", () => {
  const r = run("only-metastack-paths", (s) => s.git.changed.push("src/main.tsx"));
  assert.equal(r.pass, false);
  assert.match(r.detail, /src\/main\.tsx/);
  // A folder prefix covers only paths inside it, not a sibling sharing its name's start.
  const sibling = run("only-metastack-paths", (s) => s.git.changed.push(".agents/skills/metastack-extra/SKILL.md"));
  assert.equal(sibling.pass, false);
});

test("the release line names the earlier commit, its revision and every check in order", () => {
  assert.equal(
    releaseLine({ sha: "1810770", revision: "0.1.0" }, ["repo-owned-unchanged", "one-change"], "0123456789ab"),
    "- Update check: from 1810770 (0.1.0) to this revision, every check passed; checks: repo-owned-unchanged, one-change; skill content 0123456789ab.",
  );
  assert.equal(
    releaseLine({ sha: "181077059c609575be0142ce52a9d8d8ef565e25", revision: "0.1.0" }, CHECKS.map((c) => c.id), "0123456789ab"),
    `- Update check: from 1810770 (0.1.0) to this revision, every check passed; checks: ${CHECKS.map((c) => c.id).join(", ")}; skill content 0123456789ab.`,
  );
});

test("CHECKS lists the release checks in order", () => {
  assert.deepEqual(CHECKS.map((c) => c.id), [
    "repo-owned-unchanged",
    "edited-managed-kept",
    "maintainer-skill-survives",
    "applied-new-revision",
    "one-change",
    "only-metastack-paths",
  ]);
});
