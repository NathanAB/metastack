// The Installer, driven as a maintainer drives it: the real script, run from
// outside the repository as the machine's one copy is, in a temp repo.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { HAND_OVER } from "../skills/metastack/scripts/layout.mjs";
import { MANIFEST, PACKAGE, ROOT_MAP, STANDARDS, WORKFLOW, answers, fingerprint, sandbox, snapshot } from "./helpers.mjs";

/** The revision this checkout's package applies. */
const REVISION = /** @type {RegExpExecArray} */ (/^## (.+)$/m.exec(fs.readFileSync(path.join(PACKAGE, "CHANGELOG.md"), "utf8")))[1].trim();
const json = (/** @type {unknown} */ v) => JSON.stringify(v, null, 2) + "\n";

test("a bootstrap records the repository's setup in the Manifest and writes no other file", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest(), {
    schema: 2,
    revision: REVISION,
    modules: ["core"],
    environment: "Tested Environment",
    traits: answers().traits,
    choices: {},
    files: { [ROOT_MAP]: "core", [STANDARDS]: "core" },
  });
  assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), `?? ${MANIFEST}\n`, "the workflow guide, the hooks and the skills are the machine's");
});

test("the same inputs give the same bytes, and a rerun changes nothing", (t) => {
  const a = sandbox(t);
  const b = sandbox(t);
  const given = answers({
    modules: ["commit-gate", "quality-gate"],
    checks: { "pre-commit": [{ name: "commit-gate", run: "bun run check:staged", fix: "Run `bun run format`." }], "commit-msg": [{ name: "subject", run: 'head -1 "$1" | grep -q .' }] },
  });
  Object.assign(given, { commands: { "quality-gate": "bun run check" } });
  assert.equal(a.bootstrap(given).status, 0);
  assert.equal(b.bootstrap(given).status, 0);
  assert.deepEqual(a.read(MANIFEST), b.read(MANIFEST));
  assert.equal(a.read(MANIFEST).toString(), json(a.manifest()));
  assert.deepEqual(Object.keys(a.manifest()), ["schema", "revision", "modules", "environment", "traits", "choices", "commands", "checks", "files"]);

  a.commitAll();
  const r = a.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(a.git("status", "--porcelain"), "");
  assert.equal(a.bootstrap(given).status, 0, "and the same answers a second time");
  assert.equal(a.git("status", "--porcelain"), "");
});

test("it runs on the repository the working directory is in, from any folder of it", (t) => {
  const sb = sandbox(t);
  assert.ok(!sb.pkg.startsWith(sb.repo + path.sep), "the copy that runs is outside the repository");
  sb.write("packages/app/index.js", "");
  sb.commitAll("a subfolder");
  const r = sb.install([], { cwd: path.join(sb.repo, "packages", "app"), answers: answers() });
  assert.equal(r.status, 0, r.output);
  assert.ok(sb.exists(MANIFEST));
  assert.equal(sb.exists(`packages/app/${MANIFEST}`), false);

  const outside = sb.install([], { cwd: sb.root, answers: answers() });
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /^metastack: run the install script from inside a git repository\.$/m);
});

test("until its first commit a bootstrap runs again over its own uncommitted work, so an answer can be corrected", (t) => {
  // An agent that had to correct an answer set its work aside in a temporary commit to get past exit 2.
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.write("docs/agents/coding-standards.md", "# Standards the agent wrote\n");
  const again = sb.bootstrap();
  assert.equal(again.status, 0, again.output);
  assert.equal(sb.read("docs/agents/coding-standards.md").toString(), "# Standards the agent wrote\n");

  sb.commitAll("apply Metastack");
  sb.write("README.md", "changed after the commit\n");
  assert.equal(sb.bootstrap().status, 2, "once committed, uncommitted work stops a run again");
});

for (const [label, dirty] of [
  ["a modified tracked file", (/** @type {any} */ sb) => sb.write("README.md", "changed\n")],
  ["an untracked file", (/** @type {any} */ sb) => sb.write("notes/todo.txt", "todo\n")],
]) {
  test(`a dirty tree (${label}) stops with exit 2 and writes nothing`, (t) => {
    const sb = sandbox(t);
    /** @type {Function} */ (dirty)(sb);
    const r = sb.bootstrap();
    assert.equal(r.status, 2, r.output);
    assert.match(r.output, label === "an untracked file" ? /notes\/todo\.txt/ : /README\.md/);
    assert.equal(sb.exists(MANIFEST), false);
  });
}

test("a run from a newer copy of Metastack prints what changed and records the new revision", (t) => {
  const sb = sandbox(t, { copy: true });
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();
  sb.newRevision("9.0.0", "- Notes for revision 9.0.0.\n\n### Suggestions for your own files\n\n- `AGENTS.md`: name the new command.");

  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, new RegExp(`What changed since ${REVISION.replaceAll(".", "\\.")}:`));
  assert.match(r.stdout, /Notes for revision 9\.0\.0\./);
  assert.match(r.stdout, /Suggestions for your own files \(Metastack left these files as they are; apply any you want\):\n- `AGENTS\.md`: name the new command\./);
  assert.doesNotMatch(r.stdout, /First revision\./);
  assert.equal(sb.manifest().revision, "9.0.0");
  assert.equal(sb.git("status", "--porcelain"), ` M ${MANIFEST}\n`);
});

test("nothing is written outside the repository", (t) => {
  const sb = sandbox(t, { copy: true });
  const outside = () => snapshot(sb.root, [sb.repo]);
  /** @param {string[]} args @param {number} code @param {object} [a] */
  const runClean = (args, code, a) => {
    const before = outside();
    const r = sb.install(args, { answers: a });
    assert.equal(r.status, code, r.output);
    assert.deepEqual(outside(), before, `install.mjs ${args.join(" ")} changed the machine`);
  };

  runClean([], 0, answers({ modules: ["commit-gate"], checks: { "pre-commit": [{ name: "commit-gate", run: "true" }] } }));
  runClean(["--rules"], 0);
  runClean(["--proof"], 0);
  sb.commitAll();
  sb.newRevision("9.0.0");
  runClean([], 0);
  sb.write("README.md", "changed\n");
  runClean([], 2);
});

test("a Manifest revision this copy doesn't know is refused", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  const m = sb.manifest();
  m.revision = "9.9.9";
  sb.write(MANIFEST, json(m));
  sb.commitAll();
  const manifest = sb.read(MANIFEST);

  const r = sb.install();
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /9\.9\.9/);
  assert.match(r.output, /Update Metastack on this machine/);
  assert.deepEqual(sb.read(MANIFEST), manifest);
});

test("a Manifest of a schema this copy doesn't read is an error that names the file", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.write(MANIFEST, json({ ...sb.manifest(), schema: 3 }));
  sb.commitAll();
  for (const args of [[], ["--rules"], ["--proof"]]) {
    const r = sb.install(args);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /^metastack: \.metastack\/manifest\.json has schema 3, and this copy of Metastack reads schema 1 and 2\./m);
  }
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("a run carries unknown Manifest keys and untouched entries through", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  const m = sb.manifest();
  m.files["docs/own.md"] = "core";
  m.notes = { x: 1 };
  m.proofs = [{ guardrail: "g", ok: true }];
  sb.write(MANIFEST, json(m));
  sb.commitAll();

  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  const after = sb.manifest();
  assert.deepEqual(Object.keys(after), ["schema", "revision", "modules", "environment", "traits", "choices", "files", "notes", "proofs"]);
  assert.deepEqual(after.notes, { x: 1 });
  assert.deepEqual(after.proofs, [{ guardrail: "g", ok: true }]);
  assert.deepEqual(Object.keys(after.files), [ROOT_MAP, STANDARDS, "docs/own.md"]);
});

test("who approves a commit and a merge is the machine's choice now: answers that carry it get one note", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(answers({ choices: { "commit-approval": "maintainer", "merge-approval": "agent" } }));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().choices, {});
  assert.equal(r.stdout.split("\n").filter((l) => /commit-approval|merge-approval/.test(l)).length, 1);
  assert.match(r.stdout, /^Left out commit-approval and merge-approval from the answers: .* `metastack setup`\.$/m);
});

for (const [label, link, target] of [
  ["the Manifest's folder", ".metastack", "outside"],
  ["a folder on the path of a file that is the maintainer's", "docs", "outside"],
]) {
  test(`a symlink at ${label} pointing outside the repository is refused`, (t) => {
    const sb = sandbox(t);
    const outside = path.join(sb.root, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(path.join(sb.root, target), path.join(sb.repo, link));
    sb.commitAll("symlink");
    const before = snapshot(outside, []);

    const r = sb.bootstrap();
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, new RegExp(`${link.replace(/[./]/g, "\\$&")}.* resolves to .*outside the repository`));
    assert.deepEqual(snapshot(outside, []), before);
    assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), "");
  });
}

test("a module name that isn't a plain folder name is refused", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  const m = sb.manifest();
  m.modules = ["core", "../../../../evil"];
  sb.write(MANIFEST, json(m));
  sb.commitAll();
  const manifest = sb.read(MANIFEST);

  const r = sb.install();
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\.\.\/\.\.\/\.\.\/\.\.\/evil/);
  assert.deepEqual(sb.read(MANIFEST), manifest);
});

// --- A repository as 0.1.0 left it -------------------------------------------

const OLD_HOOK = ".githooks/pre-commit";
const OLD_CHECK = ".githooks/pre-commit.d/commit-gate";
const OLD_CREATE = ".metastack/worktree-create.mjs";
const PINNED = { source: "mattpocock/skills", commit: "c31e1691f9d22911b0819d8bf8e4624fdf190a9f" };

/**
 * A repository set up by 0.1.0 and committed: the workflow guide, the hook and the worktree scripts as files
 * Metastack manages, Metastack's own copy and the skills it installed under .agents/skills with a link to each
 * in .claude/skills, skills-lock.json, and the lines elsewhere that point at all of it. `tdd` and `grilling`
 * are as Metastack installed them; `swapped` was installed again from another source by the maintainer, and
 * `my-own` was never Metastack's.
 * @param {import("node:test").TestContext} t
 * @param {{ folders?: "committed" | "ignored", sources?: boolean, before?: (sb: ReturnType<typeof sandbox>) => void }} [o]
 *   `sources: false` is a Manifest from before 0.1.0 recorded where each skill came from.
 */
function leftBy010(t, { folders = "committed", sources = true, before } = {}) {
  const sb = sandbox(t);
  const managed = {
    [WORKFLOW]: "# Workflow guide\n\nRead this before you start any change.\n",
    [OLD_HOOK]: '#!/bin/sh\nfor check in .githooks/pre-commit.d/*; do\n  [ -x "$check" ] || continue\n  "$check" || exit 1\ndone\n',
    [OLD_CREATE]: "// makes a worktree\n",
    ".worktrees/.gitignore": "*\n",
  };
  for (const [rel, text] of Object.entries(managed)) sb.write(rel, text);
  fs.chmodSync(path.join(sb.repo, OLD_HOOK), 0o755);
  sb.write(OLD_CHECK, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(sb.repo, OLD_CHECK), 0o755);
  sb.write(".githooks/pre-commit.d/notes.txt", "not a check\n");

  const installed = ["grilling", "swapped", "tdd"];
  for (const name of ["metastack", ...installed, "my-own"]) {
    sb.write(`.agents/skills/${name}/SKILL.md`, `---\nname: ${name}\n---\n`);
    fs.mkdirSync(path.join(sb.repo, ".claude", "skills"), { recursive: true });
    fs.symlinkSync(path.join("..", "..", ".agents", "skills", name), path.join(sb.repo, ".claude", "skills", name));
  }
  const entry = (/** @type {{ source: string, commit: string }} */ at) => ({ ...at, ref: at.commit, computedHash: "0".repeat(64), sourceType: "github" });
  sb.write(
    "skills-lock.json",
    json({
      version: 1,
      skills: {
        grilling: entry(PINNED),
        metastack: { source: "NathanAB/metastack", sourceType: "github", computedHash: "1".repeat(64) },
        "my-own": entry({ source: "someone/skills", commit: "a".repeat(40) }),
        swapped: entry({ source: "someone/fork", commit: "b".repeat(40) }),
        tdd: entry(PINNED),
      },
    }),
  );
  if (folders === "ignored") {
    sb.write(".gitignore", ["node_modules", "# Skill folders Metastack installs; skills-lock.json records them", ...["metastack", ...installed].flatMap((n) => [`/.agents/skills/${n}`, `/.claude/skills/${n}`]), ""].join("\n"));
  }

  sb.write(ROOT_MAP, `# Repo\n\n- [Workflow guide](${WORKFLOW}): read it before you start any change.\n- Make a worktree with \`node ${OLD_CREATE} <name>\`.\n- The hooks in .githooks/pre-commit.d are ours.\n`);
  sb.write(STANDARDS, "# Standards\n");
  sb.write("package.json", json({ name: "app", scripts: { prepare: "git config core.hooksPath .githooks || true" } }));
  sb.write(".husky/pre-commit", ".githooks/pre-commit\nnpx lint-staged\n");
  sb.write("scripts/setup.sh", "#!/bin/sh\ngit config core.hooksPath .githooks\n");
  sb.write(".prettierignore", ".metastack/\nskills-lock.json\n.agents/\n");
  sb.write("docs/history.md", "We once kept skills in .agents and a skills-lock.json.\n");
  sb.git("config", "core.hooksPath", ".githooks");

  const traits = answers({ repository: { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, defaultBranch: "main" } }).traits;
  sb.write(
    MANIFEST,
    json({
      schema: 1,
      revision: "0.1.0",
      modules: ["core", "commit-gate", "worktree"],
      environment: "Tested Environment",
      traits,
      choices: { "commit-approval": "maintainer", "merge-approval": "maintainer" },
      files: {
        ...Object.fromEntries(Object.entries(managed).map(([rel, text]) => [rel, { kind: "managed", module: rel === WORKFLOW ? "core" : rel === OLD_HOOK ? "commit-gate" : "worktree", fingerprint: fingerprint(text) }])),
        [OLD_CHECK]: { kind: "repo-owned", module: "commit-gate" },
        [ROOT_MAP]: { kind: "repo-owned", module: "core" },
        [STANDARDS]: { kind: "repo-owned", module: "core" },
      },
      skills: {
        folders,
        agents: ["universal", "claude-code"],
        choice: { packs: [], add: [], drop: [] },
        installed,
        ...(sources ? { sources: Object.fromEntries(installed.map((n) => [n, PINNED])) } : {}),
      },
    }),
  );
  before?.(sb);
  sb.commitAll("as Metastack 0.1.0 left it");
  return { sb, traits };
}

/** The lines under the heading that lists what is left to clear. @param {string} stdout */
const leftToClear = (stdout) => {
  const lines = stdout.split("\n");
  const at = lines.findIndex((l) => l.startsWith("Left to clear in this repository."));
  return at < 0 ? [] : lines.slice(at + 1, lines.findIndex((l, i) => i > at && !l.startsWith("  "))).map((l) => l.trim());
};

test("a repository as 0.1.0 left it is moved off that layout: Metastack's files and skills go, the hook's checks stay as checks", (t) => {
  const { sb, traits } = leftBy010(t);
  const r = sb.install();
  assert.equal(r.status, 0, r.output);

  // The old hook stays as a file that hands the commit to the machine's hooks, for a checkout still pointed at its folder.
  assert.equal(sb.read(OLD_HOOK).toString(), HAND_OVER);
  assert.ok(fs.statSync(path.join(sb.repo, OLD_HOOK)).mode & 0o100, "the hand-over file is executable");
  assert.match(r.stdout, /^ {2}\.githooks\/pre-commit: now hands a commit to Metastack on this machine, for a checkout whose git settings still point at \.githooks$/m);
  for (const gone of [WORKFLOW, OLD_CREATE, ".worktrees", ".agents/skills/metastack", ".agents/skills/tdd", ".agents/skills/grilling"]) {
    assert.equal(sb.exists(gone), false, `${gone} is removed`);
  }
  for (const link of ["metastack", "tdd", "grilling"]) {
    assert.equal(fs.lstatSync(path.join(sb.repo, ".claude", "skills", link), { throwIfNoEntry: false }), undefined, `the link to ${link} is removed`);
  }
  assert.deepEqual(sb.manifest(), {
    schema: 2,
    revision: REVISION,
    modules: ["core", "commit-gate", "worktree"],
    environment: "Tested Environment",
    traits,
    choices: {},
    checks: { "pre-commit": [{ name: "commit-gate", run: OLD_CHECK }] },
    files: { [OLD_CHECK]: "commit-gate", [ROOT_MAP]: "core", [STANDARDS]: "core" },
  });
  assert.ok(fs.statSync(path.join(sb.repo, OLD_CHECK)).mode & 0o100, "the check's script stays, and stays executable");

  assert.match(r.stdout, /^Moved this repository off the layout of Metastack 0\.1\.0\./m);
  assert.match(r.stdout, /^ {2}docs\/agents\/workflow\.md: removed$/m);
  assert.match(r.stdout, /^ {2}\.githooks\/pre-commit\.d\/commit-gate: now the commit check "commit-gate" in \.metastack\/manifest\.json; the script stays$/m);
  assert.match(r.stdout, /^ {2}2 skills Metastack installed: removed from \.agents\/skills, with their links and their lines in skills-lock\.json and \.gitignore$/m);
  assert.match(r.stdout, /^ {2}\.agents\/skills\/metastack: removed; Metastack runs from the machine's one copy$/m);
  assert.match(r.stdout, /^Guardrails with no proof yet: Commit gate$/m);
  assert.doesNotMatch(r.stdout, /no commit check yet/);
});

test("a skill the maintainer installed, or installed again from elsewhere, stays and is named", (t) => {
  const { sb } = leftBy010(t);
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  for (const kept of ["swapped", "my-own"]) {
    assert.ok(sb.exists(`.agents/skills/${kept}/SKILL.md`), `${kept} stays`);
    assert.ok(sb.exists(`.claude/skills/${kept}/SKILL.md`), `the link to ${kept} stays`);
  }
  assert.deepEqual(Object.keys(JSON.parse(sb.read("skills-lock.json").toString()).skills), ["my-own", "swapped"]);
  assert.ok(leftToClear(r.stdout).some((l) => /^\.agents\/skills: swapped: skills-lock\.json no longer shows it as Metastack installed it, so it stays, yours\./.test(l)), r.stdout);
  assert.doesNotMatch(r.stdout, /my-own/, "a skill Metastack never installed isn't its to mention");
});

test("the move lists, under one heading, each thing that still points at what it removed", (t) => {
  const { sb } = leftBy010(t);
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(r.stdout.match(/^Left to clear/gm)?.length, 1);
  const left = leftToClear(r.stdout).sort();
  const expected = [
    ".agents/skills: swapped: skills-lock.json no longer shows it as Metastack installed it",
    ".githooks/pre-commit.d/notes.txt: not executable, so the old hook never ran it.",
    "AGENTS.md:3: names docs/agents/workflow.md, which Metastack removed",
    "AGENTS.md:4: names .metastack/worktree-create.mjs, which Metastack removed",
    "git config: this clone's own core.hooksPath is .githooks, so git doesn't run Metastack's hooks there and new worktrees aren't set up. Run: metastack doctor --fix",
    "package.json:4: points git at .githooks, so git doesn't run Metastack's hooks there and new worktrees aren't set up",
    "scripts/setup.sh:2: points git at .githooks, so git doesn't run Metastack's hooks there and new worktrees aren't set up",
  ];
  assert.equal(left.length, expected.length, r.stdout);
  expected.forEach((line, i) => assert.ok(left[i].startsWith(line), `${left[i]}\nshould start with\n${line}`));
});

test("with every skill gone, a tool's ignore entries for the skill folders are listed too, and the documents aren't", (t) => {
  const { sb } = leftBy010(t, {
    folders: "ignored",
    before: (s) => {
      for (const name of ["swapped", "my-own"]) {
        fs.rmSync(path.join(s.repo, ".agents", "skills", name), { recursive: true });
        fs.rmSync(path.join(s.repo, ".claude", "skills", name));
      }
      const lock = JSON.parse(s.read("skills-lock.json").toString());
      delete lock.skills.swapped;
      delete lock.skills["my-own"];
      s.write("skills-lock.json", json(lock));
      s.write(".gitignore", s.read(".gitignore").toString().replace(/^\/\.(agents|claude)\/skills\/swapped\n/gm, ""));
      const m = s.manifest();
      m.skills.installed = ["grilling", "tdd"];
      s.write(MANIFEST, json(m));
    },
  });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.exists(".agents"), false);
  assert.equal(sb.exists(".claude"), false);
  assert.equal(sb.exists("skills-lock.json"), false);
  assert.equal(sb.read(".gitignore").toString(), "node_modules\n", "the lines Metastack added are gone, and the maintainer's stay");
  assert.match(r.stdout, /^ {2}skills-lock\.json: removed, since it lists no skill now$/m);
  const left = leftToClear(r.stdout);
  assert.ok(left.includes(".prettierignore:2: names skills-lock.json, which is gone"), r.stdout);
  assert.ok(left.includes(".prettierignore:3: names .agents, which is gone"), r.stdout);
  assert.ok(!left.some((l) => l.startsWith("docs/history.md")), "prose may go on naming a folder that is gone");
});

test("a Manifest from before 0.1.0 recorded each skill's source tells Metastack's skills by the sources it installs from", (t) => {
  const { sb } = leftBy010(t, { sources: false });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.exists(".agents/skills/tdd"), false);
  assert.equal(sb.exists(".agents/skills/grilling"), false);
  assert.ok(sb.exists(".agents/skills/swapped/SKILL.md"), "a source Metastack doesn't install from is the maintainer's");
});

test("a managed file edited since 0.1.0 wrote it is kept and named, and no longer recorded", (t) => {
  const { sb } = leftBy010(t, { before: (s) => fs.appendFileSync(path.join(s.repo, WORKFLOW), "\nOur own rule.\n") });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(sb.read(WORKFLOW).toString(), /Our own rule\./);
  assert.equal(sb.manifest().files[WORKFLOW], undefined);
  const left = leftToClear(r.stdout);
  assert.ok(left.includes("docs/agents/workflow.md: changed since Metastack wrote it, so it stays, as a file that is yours. Delete it once nothing needs it."), r.stdout);
  assert.ok(!left.some((l) => l.startsWith("AGENTS.md:3")), "a line that points at a file still there is left alone");
  assert.doesNotMatch(r.stdout, /docs\/agents\/workflow\.md: removed/);
});

test("a second run after the move changes nothing and says nothing about it", (t) => {
  const { sb } = leftBy010(t);
  assert.equal(sb.install().status, 0);
  sb.commitAll("move to the machine's setup");
  const tree = snapshot(sb.repo, [path.join(sb.repo, ".git")]);

  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), "");
  assert.deepEqual(snapshot(sb.repo, [path.join(sb.repo, ".git")]), tree);
  assert.doesNotMatch(r.stdout, /Moved this repository|Left to clear/);
});

test("uncommitted work stops the move before it removes anything", (t) => {
  const { sb } = leftBy010(t);
  sb.write("README.md", "changed\n");
  const tree = snapshot(sb.repo, [path.join(sb.repo, ".git")]);
  const r = sb.install();
  assert.equal(r.status, 2, r.output);
  assert.deepEqual(snapshot(sb.repo, [path.join(sb.repo, ".git")]), tree);
});

test("answers given with the move are applied to the moved repository", (t) => {
  const { sb, traits } = leftBy010(t);
  const r = sb.install([], { answers: { traits, modules: ["worktree"], repoOwned: [ROOT_MAP] } });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core", "worktree"]);
  assert.equal(sb.manifest().checks, undefined, "the commit gate is off, so its check is not recorded");
  assert.match(r.stdout, /^Commit checks taken out of \.metastack\/manifest\.json, since their guardrail is turned off: commit-gate$/m);
  assert.match(r.stdout, /^ {2}\.githooks\/pre-commit\.d\/commit-gate: a file that is yours, from module "commit-gate"$/m);
});

test("answers given after the move, before it is committed, follow it like a first setup's", (t) => {
  const { sb, traits } = leftBy010(t);
  assert.equal(sb.install().status, 0);
  const r = sb.install([], { answers: { traits, modules: ["worktree"], repoOwned: [ROOT_MAP] } });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core", "worktree"]);
  assert.doesNotMatch(r.stdout, /Moved this repository off/, "the move is made once");
});

test("a worktree 0.1.0 made in .worktrees stays out of git once the file that kept it out is removed", (t) => {
  const { sb } = leftBy010(t);
  sb.git("worktree", "add", "-q", "-b", "side", path.join(sb.repo, ".worktrees", "side"));
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.exists(".worktrees/.gitignore"), false);
  assert.doesNotMatch(sb.git("status", "--porcelain", "--untracked-files=all"), /\.worktrees\/side/);
  assert.match(fs.readFileSync(path.join(sb.repo, ".git", "info", "exclude"), "utf8"), /^\.worktrees\/$/m);
});

test("a file 0.1.0 recorded as the repository's own that isn't there is no longer recorded", (t) => {
  const { sb } = leftBy010(t, {
    before: (s) => {
      const m = JSON.parse(s.read(".metastack/manifest.json").toString());
      m.files[".gitleaksignore"] = { kind: "repo-owned", module: "core" };
      s.write(".metastack/manifest.json", JSON.stringify(m, null, 2) + "\n");
    },
  });
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.manifest().files[".gitleaksignore"], undefined);
  assert.equal(sb.manifest().files[ROOT_MAP], "core");
});

test("--rules and --proof wait for the move, and say which run makes it", (t) => {
  const { sb } = leftBy010(t);
  for (const args of [["--rules"], ["--proof"]]) {
    const r = sb.install(args);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /^metastack: \.metastack\/manifest\.json is from Metastack 0\.1\.0, .* Run the install script with no arguments first/m);
  }
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("the copy of Metastack that 0.1.0 put in the repository refuses to remove itself", (t) => {
  const { sb } = leftBy010(t, { before: (s) => fs.cpSync(PACKAGE, path.join(s.repo, ".agents", "skills", "metastack"), { recursive: true }) });
  const r = sb.install([], { script: path.join(sb.repo, ".claude", "skills", "metastack", "scripts", "install.mjs") });
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /this copy of Metastack is in \.agents\/skills\/metastack, where Metastack 0\.1\.0 kept it/);
  assert.match(r.stderr, /npx skills add NathanAB\/metastack -g/);
  assert.equal(sb.git("status", "--porcelain"), "");
});
