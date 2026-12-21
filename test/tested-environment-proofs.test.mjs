// Guardrail Proof recording and replay on the Tested Environment, split from
// test/tested-environment.test.mjs so the three replay/proof runs execute in parallel.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { canonicalPlanted, cloneTestedRepo, prepareTestedBase } from "./tested-setup.mjs";

const on = process.env.METASTACK_TESTED_ENV === "1";

describe("Tested Environment: Guardrail Proofs and replay", { skip: !on && "set METASTACK_TESTED_ENV=1 to run", concurrency: 3, timeout: 600_000 }, () => {
  /** @type {Awaited<ReturnType<typeof prepareTestedBase>>} */ let base;
  const planted = canonicalPlanted();

  /** Writes recorded Proofs for `guardrails` into the Manifest so replay tests run independently. */
  const seedProofs = (/** @type {Awaited<ReturnType<typeof cloneTestedRepo>>} */ r, /** @type {("commit-gate" | "quality-gate" | "design-system")[]} */ guardrails) => {
    const manifest = JSON.parse(r.read(".metastack/manifest.json"));
    manifest.proofs = Object.fromEntries(
      guardrails.map((g) => [
        g,
        { revision: manifest.revision, violations: planted[g].map((v) => ({ ...v, exitCode: 1, output: `${v.file}: ${v.fix}` })) },
      ]),
    );
    r.write(".metastack/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
  };

  before(async () => {
    base = await prepareTestedBase();
  });

  after(() => base?.cleanup());

  test("the Installer runs each Guardrail Proof and records it, and the root map's rows list every Guardrail", async (t) => {
    const r = await cloneTestedRepo(base, t);
    const before = (await r.ok("git", ["rev-parse", "HEAD"])) + (await r.ok("git", ["status", "--porcelain"]));
    for (const guardrail of /** @type {const} */ (["commit-gate", "quality-gate", "design-system"])) {
      const res = await r.installer(["--proof", "-"], [{ guardrail, violations: planted[guardrail] }]);
      assert.equal(res.status, 0, res.output);
    }
    assert.equal((await r.ok("git", ["rev-parse", "HEAD"])) + (await r.ok("git", ["status", "--porcelain"])).replace(" M .metastack/manifest.json\n", ""), before);
    await r.ok("git", ["commit", "-q", "-am", "proofs"]);
    const proofs = JSON.parse(r.read(".metastack/manifest.json")).proofs;
    assert.deepEqual(proofs["commit-gate"].violations.map((/** @type {any} */ v) => v.kind), ["format", "lint"]);
    assert.deepEqual(proofs["quality-gate"].violations.map((/** @type {any} */ v) => v.kind), ["types", "lint", "format", "tests", "dead-code"]);
    assert.deepEqual(proofs["design-system"].violations.map((/** @type {any} */ v) => v.kind), ["hardcoded-color", "inline-style", "one-off-component", "arbitrary-value"]);
    for (const { file } of planted["design-system"]) assert.equal(fs.existsSync(path.join(r.repo, file)), false, file);
    const rules = await r.installer(["--rules"]);
    assert.equal(rules.status, 0, rules.output);
    assert.match(rules.output, /The commit gate/);
    assert.match(rules.output, /The quality gate, `bun run check`/);
    assert.match(rules.output, /The closed design system's check, `bun run check`/);
    assert.doesNotMatch(rules.output, /Not enforced/);
  });

  test("with the commit gate's check checking nothing, replaying drops its Proof and keeps the quality gate's", async (t) => {
    const r = await cloneTestedRepo(base, t);
    seedProofs(r, ["commit-gate", "quality-gate", "design-system"]);
    const pkg = JSON.parse(r.read("package.json"));
    // Still names lint-staged, so the quality gate's dead-code check finds no unused dependency.
    pkg.scripts["check:staged"] = "lint-staged --version";
    r.write("package.json", JSON.stringify(pkg, null, 2) + "\n");
    await r.ok("git", ["commit", "-q", "--no-verify", "-am", "a check that checks nothing"]);
    const res = await r.installer(["--proof"]);
    assert.equal(res.status, 1, res.output);
    assert.match(res.output, /Commit gate no longer blocks format/);
    assert.match(res.output, /Quality gate still blocks every planted violation/);
    assert.match(res.output, /Closed design system still blocks every planted violation/);
    const proofs = JSON.parse(r.read(".metastack/manifest.json")).proofs;
    assert.deepEqual(Object.keys(proofs).sort(), ["design-system", "quality-gate"]);
  });

  test("with debugger only a warning and no --max-warnings=0 in check, replaying drops the quality gate's lint Proof", async (t) => {
    const r = await cloneTestedRepo(base, t);
    seedProofs(r, ["quality-gate", "design-system"]);
    const eslint = r.read("eslint.config.js");
    const warns = eslint.replace(/(["'])react-refresh\/only-export-components\1: \1off\1,/, "$&\n      $1no-debugger$1: $1warn$1,");
    assert.notEqual(warns, eslint, "the template's eslint.config.js changed shape");
    r.write("eslint.config.js", warns);
    const pkg = JSON.parse(r.read("package.json"));
    assert.ok(pkg.scripts.check.includes("eslint . --max-warnings=0 &&"));
    pkg.scripts.check = pkg.scripts.check.replace("eslint . --max-warnings=0 &&", "eslint . &&");
    r.write("package.json", JSON.stringify(pkg, null, 2) + "\n");
    await r.ok("bun", ["run", "check"]);
    await r.ok("git", ["commit", "-q", "--no-verify", "-am", "debugger only warns"]);
    const res = await r.installer(["--proof"]);
    assert.equal(res.status, 1, res.output);
    assert.match(res.output, /Quality gate no longer blocks lint: bun run check let it through/);
    assert.deepEqual(Object.keys(JSON.parse(r.read(".metastack/manifest.json")).proofs), ["design-system"]);
  });
});
