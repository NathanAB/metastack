// The Installer, driven as a maintainer drives it: the real script in a temp repo.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, ROOT_MAP, STANDARDS, WORKFLOW, answers, fingerprint, guideFor, sandbox, snapshot } from "./helpers.mjs";

const PACKAGE_SOURCE = fs.readFileSync(path.join(PACKAGE, "modules", "core", "files", WORKFLOW));
const DEFAULT_CHOICES = { "commit-approval": "maintainer", "merge-approval": "maintainer" };

test("bootstrap writes the workflow guide and records it in the Manifest", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap();
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.read(WORKFLOW), guideFor(PACKAGE_SOURCE, DEFAULT_CHOICES));
  assert.deepEqual(sb.manifest(), {
    schema: 1,
    revision: "0.1.0",
    modules: ["core"],
    environment: "Tested Environment",
    traits: answers().traits,
    choices: DEFAULT_CHOICES,
    files: {
      [ROOT_MAP]: { kind: "repo-owned", module: "core" },
      [WORKFLOW]: { kind: "managed", module: "core", fingerprint: fingerprint(sb.read(WORKFLOW)) },
      [STANDARDS]: { kind: "repo-owned", module: "core" },
    },
  });
});

test("the same inputs give the same bytes, and a rerun changes nothing", (t) => {
  const a = sandbox(t);
  const b = sandbox(t);
  assert.equal(a.bootstrap().status, 0);
  assert.equal(b.bootstrap().status, 0);
  assert.deepEqual(a.read(WORKFLOW), b.read(WORKFLOW));
  assert.deepEqual(a.read(MANIFEST), b.read(MANIFEST));
  assert.equal(a.read(MANIFEST).toString(), JSON.stringify(a.manifest(), null, 2) + "\n");

  a.commitAll();
  const r = a.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(a.git("status", "--porcelain"), "");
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
    assert.doesNotMatch(r.output, /skills-lock\.json|skills\/metastack/);
    assert.equal(sb.exists(WORKFLOW), false);
    assert.equal(sb.exists(MANIFEST), false);
  });
}

test("an Update replaces the workflow guide and prints what changed", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();
  const next = sb.newRevision("0.2.0");

  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /What changed since 0\.1\.0:/);
  assert.match(r.stdout, /Notes for revision 0\.2\.0\./);
  assert.doesNotMatch(r.stdout, /First revision\./);
  assert.deepEqual(sb.read(WORKFLOW), guideFor(next, DEFAULT_CHOICES));
  const m = sb.manifest();
  assert.equal(m.revision, "0.2.0");
  assert.equal(m.files[WORKFLOW].fingerprint, fingerprint(guideFor(next, DEFAULT_CHOICES)));
});

/** Bootstrap, commit, edit the guide, commit, then move to 0.2.0. */
function editedThenUpdated(/** @type {import("node:test").TestContext} */ t) {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();
  sb.write(WORKFLOW, sb.read(WORKFLOW).toString() + "\nOur own rule.\n");
  sb.commitAll("edit guide");
  const next = sb.newRevision("0.2.0");
  return { sb, next, edited: sb.read(WORKFLOW), manifest: sb.read(MANIFEST) };
}

test("an Update stops on an edited Managed File and shows the difference", (t) => {
  const { sb, next, edited, manifest } = editedThenUpdated(t);
  const r = sb.install();
  assert.equal(r.status, 3, r.output);
  assert.deepEqual(sb.read(WORKFLOW), edited);
  assert.deepEqual(sb.read(MANIFEST), manifest);
  assert.match(r.stdout, /What changed since 0\.1\.0:/);
  assert.match(r.stdout, /^-Our own rule\.$/m);
  assert.match(r.stdout, /^\+Added in 0\.2\.0\.$/m);
  assert.match(r.stdout, /--take docs\/agents\/workflow\.md/);
  assert.match(r.stdout, /--keep docs\/agents\/workflow\.md/);

  const take = sb.install(["--take", WORKFLOW]);
  assert.equal(take.status, 0, take.output);
  assert.deepEqual(sb.read(WORKFLOW), guideFor(next, DEFAULT_CHOICES));
  assert.deepEqual(sb.manifest().files[WORKFLOW], {
    kind: "managed",
    module: "core",
    fingerprint: fingerprint(guideFor(next, DEFAULT_CHOICES)),
  });
  assert.equal(sb.manifest().revision, "0.2.0");
});

test("--keep makes an edited file Repo-owned, and later Updates leave it alone", (t) => {
  const { sb, edited } = editedThenUpdated(t);
  const keep = sb.install(["--keep", WORKFLOW]);
  assert.equal(keep.status, 0, keep.output);
  assert.deepEqual(sb.read(WORKFLOW), edited);
  assert.deepEqual(sb.manifest().files[WORKFLOW], { kind: "repo-owned", module: "core" });
  sb.commitAll();

  sb.newRevision("0.3.0");
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /Notes for revision 0\.3\.0\./);
  assert.deepEqual(sb.read(WORKFLOW), edited);
  assert.deepEqual(sb.manifest().files[WORKFLOW], { kind: "repo-owned", module: "core" });
  assert.equal(sb.manifest().revision, "0.3.0");
});

// --- The workflow guide under the name an earlier revision gave it ------------

const OLD_WORKFLOW = "docs/agents/WORKFLOW.md";
/** The names git records under docs/agents: a filesystem that ignores case can't tell the two apart. */
const tracked = (/** @type {ReturnType<typeof sandbox>} */ sb) => sb.git("ls-files", "docs/agents").trim().split("\n");

/** A repository an earlier revision set up: the workflow guide and its Manifest entry under the old name, committed. */
function setUpByEarlierRevision(/** @type {import("node:test").TestContext} */ t) {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();
  sb.git("mv", "-f", WORKFLOW, OLD_WORKFLOW);
  const manifest = sb.manifest();
  manifest.files[OLD_WORKFLOW] = manifest.files[WORKFLOW];
  delete manifest.files[WORKFLOW];
  sb.write(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  sb.commitAll("as an earlier revision left it");
  return sb;
}

test("an Update moves an unedited workflow guide from its old name to the new one, in git too", (t) => {
  const sb = setUpByEarlierRevision(t);
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /docs\/agents\/workflow\.md: replaced, and moved from docs\/agents\/WORKFLOW\.md/);
  assert.deepEqual(tracked(sb), [WORKFLOW], "git records the new name and not the old one");
  assert.deepEqual(Object.keys(sb.manifest().files).filter((p) => /workflow/i.test(p)), [WORKFLOW]);
  assert.equal(sb.manifest().files[WORKFLOW].kind, "managed");
  sb.commitAll("the update");
  assert.equal(sb.install().status, 0, "a second run has nothing to move");
  assert.deepEqual(tracked(sb), [WORKFLOW]);
});

test("an edited workflow guide under its old name is a conflict there: kept, it stays put; taken, it moves", (t) => {
  const sb = setUpByEarlierRevision(t);
  fs.appendFileSync(path.join(sb.repo, OLD_WORKFLOW), "\nOur own rule.\n");
  sb.commitAll("our rule");
  const stop = sb.install();
  assert.equal(stop.status, 3, stop.output);
  assert.match(stop.stdout, /--take docs\/agents\/WORKFLOW\.md {3}take Metastack's version, which moves the file to docs\/agents\/workflow\.md/);
  assert.match(stop.stdout, /--keep docs\/agents\/WORKFLOW\.md/);
  assert.deepEqual(tracked(sb), [OLD_WORKFLOW], "a stop moves nothing");

  const keep = sb.install(["--keep", OLD_WORKFLOW]);
  assert.equal(keep.status, 0, keep.output);
  assert.deepEqual(tracked(sb), [OLD_WORKFLOW]);
  assert.match(sb.read(OLD_WORKFLOW).toString(), /Our own rule\./);
  assert.deepEqual(sb.manifest().files[OLD_WORKFLOW], { kind: "repo-owned", module: "core" });
  assert.equal(sb.manifest().files[WORKFLOW], undefined, "no second copy is recorded under the new name");
  sb.commitAll();
  assert.equal(sb.install().status, 0, "later runs leave the kept file alone");
  assert.deepEqual(tracked(sb), [OLD_WORKFLOW]);
});

test("--take on an edited workflow guide under its old name replaces it and moves it", (t) => {
  const sb = setUpByEarlierRevision(t);
  fs.appendFileSync(path.join(sb.repo, OLD_WORKFLOW), "\nOur own rule.\n");
  sb.commitAll("our rule");
  const take = sb.install(["--take", OLD_WORKFLOW]);
  assert.equal(take.status, 0, take.output);
  assert.deepEqual(tracked(sb), [WORKFLOW]);
  assert.doesNotMatch(sb.read(WORKFLOW).toString(), /Our own rule\./);
});

test("a pre-existing unrecorded file at a Managed File's path stops the bootstrap", (t) => {
  const sb = sandbox(t);
  sb.write(WORKFLOW, "# Our workflow\n");
  sb.git("add", WORKFLOW);
  sb.git("commit", "-q", "-m", "our workflow");
  const r = sb.bootstrap();
  assert.equal(r.status, 3, r.output);
  assert.equal(sb.read(WORKFLOW).toString(), "# Our workflow\n");
  assert.equal(sb.exists(MANIFEST), false);

  // Nothing was recorded, so the rerun passes the answers again with the choice.
  const take = sb.bootstrap(answers(), ["--take", WORKFLOW]);
  assert.equal(take.status, 0, take.output);
  assert.equal(sb.manifest().files[WORKFLOW].kind, "managed");
});

test("a package outside the repository is refused", (t) => {
  const sb = sandbox(t, { install: false });
  const global = path.join(sb.root, "home", ".agents", "skills", "metastack");
  fs.cpSync(PACKAGE, global, { recursive: true });
  const r = sb.install([], { script: path.join(global, "scripts", "install.mjs"), answers: answers() });
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /npx skills add NathanAB\/metastack/);
  assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), "");
});

test("nothing is written outside the repository", (t) => {
  const sb = sandbox(t);
  const outside = () => snapshot(sb.root, [sb.repo]);
  /** @param {string[]} args @param {number} code @param {object} [a] */
  const runClean = (args, code, a) => {
    const before = outside();
    const r = sb.install(args, { answers: a });
    assert.equal(r.status, code, r.output);
    assert.deepEqual(outside(), before);
  };

  runClean([], 0, answers());
  sb.commitAll();
  sb.newRevision("0.2.0");
  runClean([], 0);
  sb.commitAll();
  sb.write(WORKFLOW, "edited\n");
  sb.commitAll();
  sb.newRevision("0.3.0");
  runClean([], 3);
});

test("a Manifest revision this package doesn't know is refused", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  const m = sb.manifest();
  m.revision = "9.9.9";
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  sb.commitAll();
  sb.newRevision("0.2.0");
  const guide = sb.read(WORKFLOW);
  const manifest = sb.read(MANIFEST);

  const r = sb.install();
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /9\.9\.9/);
  assert.match(r.output, /npx skills update metastack/);
  assert.deepEqual(sb.read(WORKFLOW), guide);
  assert.deepEqual(sb.read(MANIFEST), manifest);
});

test("an Update carries unknown Manifest keys and untouched entries through", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  const m = sb.manifest();
  m.files["AGENTS.md"] = { kind: "repo-owned", module: "core" };
  m.skills = { x: 1 };
  m.proofs = [{ guardrail: "g", ok: true }];
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  sb.commitAll();
  sb.newRevision("0.2.0");

  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  const after = sb.manifest();
  assert.deepEqual(Object.keys(after), ["schema", "revision", "modules", "environment", "traits", "choices", "files", "skills", "proofs"]);
  assert.deepEqual(after.skills, { x: 1 });
  assert.deepEqual(after.proofs, [{ guardrail: "g", ok: true }]);
  assert.deepEqual(after.files["AGENTS.md"], { kind: "repo-owned", module: "core" });
  assert.deepEqual(Object.keys(after.files), ["AGENTS.md", STANDARDS, WORKFLOW]);
});

test("--take or --keep naming a path with no conflict is refused", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll();
  const manifest = sb.read(MANIFEST);

  for (const args of [["--keep", WORKFLOW], ["--take", "README.md"]]) {
    const r = sb.install(args);
    assert.equal(r.status, 1, `${args.join(" ")}: ${r.output}`);
    assert.deepEqual(sb.read(MANIFEST), manifest);
  }

  const { sb: conflicted } = editedThenUpdated(t);
  const both = conflicted.install(["--take", WORKFLOW, "--keep", WORKFLOW]);
  assert.equal(both.status, 1, both.output);
});

for (const [label, link, target] of [
  ["a folder on a Managed File's path", "docs", "outside"],
  ["the Managed File itself", WORKFLOW, "outside/workflow.md"],
  ["the Manifest's folder", ".metastack", "outside"],
]) {
  test(`a symlink at ${label} pointing outside the repository is refused`, (t) => {
    const sb = sandbox(t);
    const outside = path.join(sb.root, "outside");
    fs.mkdirSync(outside);
    if (target.endsWith(".md")) fs.writeFileSync(path.join(sb.root, target), "theirs\n");
    fs.mkdirSync(path.dirname(path.join(sb.repo, link)), { recursive: true });
    fs.symlinkSync(path.join(sb.root, target), path.join(sb.repo, link));
    sb.commitAll("symlink");
    const before = snapshot(outside, []);

    for (const args of [[], ["--take", WORKFLOW]]) {
      const r = sb.bootstrap(answers(), args);
      assert.equal(r.status, 1, `${args.join(" ")}: ${r.output}`);
      assert.match(r.output, new RegExp(link.replace(/[./]/g, "\\$&")));
      assert.deepEqual(snapshot(outside, []), before);
      assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), "");
    }
  });
}

test("a module name that isn't a plain folder name is refused", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  // From <pkg>/modules/, four levels up is the repository root.
  sb.write("evil/files/EVIL.md", "not shipped by Metastack\n");
  const m = sb.manifest();
  m.modules = ["core", "../../../../evil"];
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  sb.commitAll();
  const manifest = sb.read(MANIFEST);

  const r = sb.install();
  assert.equal(r.status, 1, r.output);
  assert.match(r.output, /\.\.\/\.\.\/\.\.\/\.\.\/evil/);
  assert.equal(sb.exists("EVIL.md"), false);
  assert.deepEqual(sb.read(MANIFEST), manifest);
});
