// The no-agent Update: scripts/update.mjs fetches the newest Metastack into the
// machine's own copy, runs the Machine Setup from that copy, and says what
// changed. The fetch and the setup are stand-ins here: one needs the network,
// and the other is covered by machine.test.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { machinePaths, readMachineRecord, writeMachineRecord } from "../skills/metastack/scripts/layout.mjs";
import { revisionOf } from "../skills/metastack/scripts/machine.mjs";
import { update } from "../skills/metastack/scripts/update.mjs";
import { PACKAGE, sandboxRoot } from "./helpers.mjs";

const UPDATE = path.join(PACKAGE, "scripts", "update.mjs");
const NOW = revisionOf(PACKAGE);

/** Puts a newer revision on top of a copy's changelog, as a fetch does. @param {string} pkg @param {string} revision */
function newRevision(pkg, revision) {
  const file = path.join(pkg, "CHANGELOG.md");
  const text = fs.readFileSync(file, "utf8");
  const at = text.indexOf("\n## ") + 1;
  fs.writeFileSync(file, `${text.slice(0, at)}## ${revision}\n\n- Notes for revision ${revision}.\n\n${text.slice(at)}`);
}

/**
 * A machine set up at this revision from its own copy of Metastack, which the
 * skills CLI keeps in ~/.agents/skills behind a link, and an `update` wired to
 * it. `fetch` stands in for `npx skills update`; `setup` for the new copy's
 * Machine Setup, and records the revision that copy holds.
 * @param {import("node:test").TestContext} t
 * @param {{ fetch?: (copy: string) => { status: number, output: string } | void, setup?: { status: number, output: string }, recorded?: string | null }} [opts]
 */
function machine(t, { fetch = () => {}, setup = { status: 0, output: "Skills: 2 installed, 0 changed in this run.\n" }, recorded = NOW } = {}) {
  const { root, env } = sandboxRoot(t);
  const paths = machinePaths(/** @type {NodeJS.ProcessEnv} */ (env));
  const copy = path.join(root, "copy");
  fs.cpSync(PACKAGE, copy, { recursive: true });
  fs.mkdirSync(path.dirname(paths.pkg), { recursive: true });
  fs.symlinkSync(copy, paths.pkg);
  if (recorded) writeMachineRecord({ revision: recorded, pkg: paths.pkg }, /** @type {NodeJS.ProcessEnv} */ (env));
  /** @type {string[]} */ const lines = [];
  /** @type {string[]} */ const ran = [];
  const run = (/** @type {{ pkg?: string, local?: boolean }} */ { pkg = paths.pkg, local = false } = {}) =>
    update({
      env: /** @type {NodeJS.ProcessEnv} */ (env),
      pkg,
      local,
      log: (s) => lines.push(s),
      fetch: () => (ran.push("fetch"), fetch(copy) ?? { status: 0, output: "" }),
      setup: () => {
        ran.push("setup");
        if (setup.status === 0) writeMachineRecord({ ...readMachineRecord(/** @type {NodeJS.ProcessEnv} */ (env)), revision: revisionOf(pkg), pkg }, /** @type {NodeJS.ProcessEnv} */ (env));
        return setup;
      },
    });
  return { env, paths, copy, run, ran, text: () => lines.join("\n"), revision: () => readMachineRecord(/** @type {NodeJS.ProcessEnv} */ (env))?.revision };
}

test("with nothing newer it fetches, sets the machine up again and says it is up to date", (t) => {
  const m = machine(t);
  assert.equal(m.run(), 0, m.text());
  assert.deepEqual(m.ran, ["fetch", "setup"]);
  assert.match(m.text(), /^Skills: 2 installed/, "the setup's own summary is passed on");
  assert.ok(m.text().endsWith(`Metastack is up to date: revision ${NOW}.`), m.text());
  assert.doesNotMatch(m.text(), /What changed/);
});

test("a newer revision is applied from the fetched copy, with the changelog above the recorded revision and one closing line", (t) => {
  const m = machine(t, { fetch: (copy) => (newRevision(copy, "0.8.0"), newRevision(copy, "0.9.0")) });
  assert.equal(m.run(), 0, m.text());
  assert.equal(m.revision(), "0.9.0");
  assert.match(m.text(), new RegExp(`What changed since ${NOW.replaceAll(".", "\\.")}:\\n\\n## 0\\.9\\.0\\n\\n- Notes for revision 0\\.9\\.0\\.\\n\\n## 0\\.8\\.0\\n\\n- Notes for revision 0\\.8\\.0\\.\\n`));
  assert.ok(!m.text().includes(`## ${NOW}`), "the section of the revision already applied is shown again");
  assert.ok(m.text().endsWith(`Metastack moved from ${NOW} to 0.9.0.`), m.text());
});

test("a recorded revision the changelog no longer has gets every section", (t) => {
  const m = machine(t, { recorded: "0.0.1" });
  assert.equal(m.run(), 0, m.text());
  assert.match(m.text(), new RegExp(`What changed since 0\\.0\\.1:\\n\\n## ${NOW.replaceAll(".", "\\.")}\\n`));
  assert.ok(m.text().endsWith(`Metastack moved from 0.0.1 to ${NOW}.`));
});

test("a machine that was never set up is told how to set it up, and nothing is fetched", (t) => {
  const m = machine(t, { recorded: null });
  assert.equal(m.run(), 1);
  assert.match(m.text(), /^metastack: Metastack isn't set up on this machine yet, so there is nothing to update\. Set it up with node .*machine\.mjs setup\.$/);
  assert.deepEqual(m.ran, []);
});

test("a failed fetch is an error, and the machine is left as it was", (t) => {
  const m = machine(t, { fetch: () => ({ status: 1, output: "npm error network\n" }) });
  assert.equal(m.run(), 1);
  assert.match(m.text(), /^metastack: fetching the newest Metastack failed, so nothing was changed:\nnpm error network$/);
  assert.deepEqual(m.ran, ["fetch"]);
  assert.equal(m.revision(), NOW);
});

test("a setup that fails is an error that passes on what the setup said", (t) => {
  const m = machine(t, { fetch: (copy) => newRevision(copy, "0.9.0"), setup: { status: 3, output: "metastack: Nothing was changed. These skills were edited since Metastack installed them:\n  retro\n" } });
  assert.equal(m.run(), 1);
  assert.match(m.text(), /These skills were edited[\s\S]*retro\nmetastack: setting the machine up from the fetched copy failed \(exit 3\), shown above\. Settle what it names, then run metastack setup\.$/);
  assert.doesNotMatch(m.text(), /moved from|up to date/);
  assert.equal(m.revision(), NOW);
});

test("a copy that isn't the machine's refuses to fetch, and --local sets the machine up from it with no fetch", (t) => {
  const m = machine(t, { recorded: "0.0.1" });
  assert.equal(m.run({ pkg: PACKAGE }), 1);
  assert.match(m.text(), /isn't the one installed for this machine, which is in .*\.agents\/skills\/metastack\. Run metastack update to move that one, or pass --local/);
  assert.deepEqual(m.ran, []);

  assert.equal(m.run({ pkg: PACKAGE, local: true }), 0, m.text());
  assert.deepEqual(m.ran, ["setup"]);
  assert.equal(readMachineRecord(/** @type {NodeJS.ProcessEnv} */ (m.env)).pkg, PACKAGE);
  assert.ok(m.text().endsWith(`Metastack moved from 0.0.1 to ${NOW}.`));
});

test("the command takes only --local, and run from a development checkout it refuses before any fetch", (t) => {
  const m = machine(t);
  const run = (/** @type {string[]} */ ...args) => spawnSync(process.execPath, [UPDATE, ...args], { env: m.env, encoding: "utf8" });
  const bad = run("--commit");
  assert.equal(bad.status, 1);
  assert.equal(bad.stderr, "metastack: usage: update.mjs [--local]\n");
  const refused = run();
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /^metastack: this copy of Metastack, in .*, isn't the one installed for this machine/);
  assert.equal(m.revision(), NOW);
});
