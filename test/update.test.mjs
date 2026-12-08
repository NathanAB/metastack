// The no-agent Update: scripts/update.mjs fetches the newest Metastack into the
// repository, runs the Installer and the skills step from that copy, and stops
// short of a commit whenever a person or an agent has a choice to make.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { MANIFEST, WORKFLOW, sandbox } from "./helpers.mjs";
import { update } from "../skills/metastack/scripts/update.mjs";

const FOLDER = ".agents/skills/metastack";

/**
 * A bootstrapped, committed repository, and an `update` wired to it: `fetch`
 * stands in for `npx skills update` and the skills step is a stub, since both
 * need the network. The Installer is the real one, run from the in-repo copy.
 * @param {import("node:test").TestContext} t
 * @param {{ fetch?: (sb: any) => void, skillsStep?: { status: number, output: string } }} [opts]
 */
function bootstrapped(t, { fetch = () => {}, skillsStep = { status: 0, output: "Done: the skills step finished.\n" } } = {}) {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll("bootstrap");
  /** @type {string[]} */ const lines = [];
  /** @type {string[][]} */ const ran = [];
  const run = (/** @type {{ commit?: boolean }} */ { commit = false } = {}) =>
    update({
      repo: sb.repo,
      folder: FOLDER,
      commit,
      env: sb.env,
      log: (/** @type {string} */ s) => lines.push(s),
      fetch: () => (fetch(sb), { status: 0, output: "" }),
      node: (/** @type {string} */ script, /** @type {string[]} */ args) => {
        ran.push([script, ...args]);
        if (script.endsWith("skills.mjs")) return skillsStep;
        const r = spawnSync(process.execPath, [path.join(sb.repo, script), ...args], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
        return { status: r.status ?? 1, output: r.stdout + r.stderr };
      },
    });
  return { sb, run, lines, ran, text: () => lines.join("\n") };
}

test("with nothing new it changes nothing and says the repository is up to date", (t) => {
  const { sb, run, text } = bootstrapped(t);
  assert.equal(run(), 0, text());
  assert.match(text(), /up to date: revision 0\.1\.0/);
  assert.equal(sb.git("status", "--porcelain"), "");
});

test("a newer revision is applied from the fetched copy and left for review, uncommitted", (t) => {
  const { sb, run, text, ran } = bootstrapped(t, { fetch: (sb) => sb.newRevision("0.2.0") });
  const head = sb.git("rev-parse", "HEAD");
  assert.equal(run(), 0, text());
  assert.equal(sb.manifest().revision, "0.2.0");
  assert.match(sb.read(WORKFLOW).toString(), /Added in 0\.2\.0\./);
  assert.match(text(), /Notes for revision 0\.2\.0\./, "the Installer's own summary is passed on");
  assert.deepEqual(ran, [[`${FOLDER}/scripts/install.mjs`], [`${FOLDER}/scripts/skills.mjs`, "apply"]]);
  assert.equal(sb.git("rev-parse", "HEAD"), head, "no commit without --commit");
  assert.match(text(), /git commit -m "chore: apply Metastack 0\.2\.0"/);
});

test("--commit lands the Update as one commit named for the new revision", (t) => {
  const { sb, run, text } = bootstrapped(t, { fetch: (sb) => sb.newRevision("0.2.0") });
  assert.equal(run({ commit: true }), 0, text());
  assert.equal(sb.git("log", "-1", "--format=%s").trim(), "chore: apply Metastack 0.2.0");
  assert.equal(sb.git("status", "--porcelain"), "");
  assert.equal(sb.git("rev-list", "--count", "HEAD").trim(), "3", "initial, bootstrap, and one commit for the Update");
});

test("uncommitted work stops it before anything is fetched", (t) => {
  let fetched = false;
  const { sb, run, text } = bootstrapped(t, { fetch: () => (fetched = true) });
  sb.write("notes.txt", "mine\n");
  assert.equal(run({ commit: true }), 2, text());
  assert.match(text(), /notes\.txt/);
  assert.equal(fetched, false);
  assert.equal(sb.read("notes.txt").toString(), "mine\n");
});

test("an edited Managed File stops it with no commit, even with --commit, and says who settles it", (t) => {
  const { sb, run, text } = bootstrapped(t, { fetch: (sb) => sb.newRevision("0.2.0") });
  fs.appendFileSync(path.join(sb.repo, WORKFLOW), "\nMy own line.\n");
  sb.commitAll("edit the guide");
  const head = sb.git("rev-parse", "HEAD");
  assert.equal(run({ commit: true }), 3, text());
  assert.match(text(), /--take|--keep/);
  assert.match(text(), /ask your agent to update Metastack/i);
  assert.equal(sb.git("rev-parse", "HEAD"), head);
  assert.match(sb.read(WORKFLOW).toString(), /My own line\./, "the edited file is untouched");
  assert.equal(sb.manifest().revision, "0.1.0");
});

for (const [label, output, reason] of [
  ["setup skills to run", "Run these setup skills now: setup-pstack\nDone: the skills step finished.\n", /setup skills.*setup-pstack/],
]) {
  test(`${label} hold the commit and are named, since they need an agent`, (t) => {
    const { sb, run, text } = bootstrapped(t, { fetch: (sb) => sb.newRevision("0.2.0"), skillsStep: { status: 0, output: /** @type {string} */ (output) } });
    const head = sb.git("rev-parse", "HEAD");
    assert.equal(run({ commit: true }), 3, text());
    assert.match(text(), /** @type {RegExp} */ (reason));
    assert.equal(sb.git("rev-parse", "HEAD"), head);
    assert.equal(sb.manifest().revision, "0.2.0", "the applied files stay in the working tree for the agent to finish");
  });
}

test("a Guardrail that stopped blocking holds the commit and is named", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap().status, 0);
  sb.commitAll("bootstrap");
  /** @type {string[]} */ const lines = [];
  const code = update({
    repo: sb.repo, folder: FOLDER, commit: true, env: sb.env, log: (s) => lines.push(s),
    fetch: () => ({ status: 0, output: "" }),
    node: (script) => {
      if (script.endsWith("skills.mjs")) return { status: 0, output: "Done: the skills step finished.\n" };
      sb.write(".metastack/manifest.json", JSON.stringify({ ...sb.manifest(), proofs: {} }, null, 2) + "\n");
      return { status: 0, output: "Commit gate no longer blocks a staged file that fails lint\nCommit gate is not enforced.\n" };
    },
  });
  assert.equal(code, 3, lines.join("\n"));
  assert.match(lines.join("\n"), /stopped blocking[\s\S]*Commit gate no longer blocks a staged file that fails lint/);
  assert.equal(sb.git("log", "-1", "--format=%s").trim(), "bootstrap");
});

test("a failed skills step is an error and nothing is committed", (t) => {
  const { sb, run, text } = bootstrapped(t, { fetch: (sb) => sb.newRevision("0.2.0"), skillsStep: { status: 1, output: "metastack: npx failed: network\n" } });
  const head = sb.git("rev-parse", "HEAD");
  assert.equal(run({ commit: true }), 1, text());
  assert.match(text(), /skills step failed/);
  assert.match(text(), /network/);
  assert.equal(sb.git("rev-parse", "HEAD"), head);
});

test("a repository that was never bootstrapped is told to bootstrap, and nothing is fetched", (t) => {
  const sb = sandbox(t);
  sb.commitAll("skill only");
  let fetched = false;
  /** @type {string[]} */ const lines = [];
  const code = update({ repo: sb.repo, folder: FOLDER, commit: false, env: sb.env, log: (s) => lines.push(s), fetch: () => ((fetched = true), { status: 0, output: "" }), node: () => ({ status: 0, output: "" }) });
  assert.equal(code, 1);
  assert.match(lines.join("\n"), /bootstrap/i);
  assert.equal(fetched, false);
  assert.equal(sb.exists(MANIFEST), false);
});

test("run from a copy outside the repository, the command refuses and names the in-repo path", (t) => {
  const sb = sandbox(t, { install: false });
  const r = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "..", "skills", "metastack", "scripts", "update.mjs")], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /inside this repository/);
  assert.match(r.stderr, /npx skills add NathanAB\/metastack/);
});
