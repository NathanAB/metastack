// The supply-chain Guardrail through the real Installer: each Proof installs a planted
// project from a registry the Installer serves on 127.0.0.1, so it runs offline and
// replays the same way on every Update.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";
import { MANIFEST, PACKAGE, answers, sandbox } from "./helpers.mjs";
import { runAsync } from "./tested-setup.mjs";

const execFileAsync = promisify(execFile);
const CONCURRENCY = Math.max(2, Math.min(4, os.availableParallelism()));

const FRESH = "metastack-planted-fresh";
const SCRIPTED = "metastack-planted-script";
/** A root package.json with the explicit trustedDependencies the Bun traits call for. */
const BUN_PACKAGE = '{ "name": "app", "private": true, "trustedDependencies": [] }\n';

const MODULE = path.join(PACKAGE, "modules", "supply-chain");
const ROWS = fs.readFileSync(path.join(MODULE, "rules.md"), "utf8").split("\n").filter((l) => l.trim());
const bun = spawnSync("bun", ["--version"]).status === 0;
const noBun = !bun && "needs bun on PATH";

/** The plant table of the module's guide, by kind: file, planted text and fix words. */
function plantTable() {
  const text = fs.readFileSync(path.join(MODULE, "guide.md"), "utf8");
  const rows = [...text.matchAll(/^\| ([a-z-]+) \| `([^`]+)` \| `([^`]+)` \| `([^`]+)` \|$/gm)];
  return Object.fromEntries(rows.map((m) => [m[1], { kind: m[1], file: m[2], planted: m[3], fix: m[4] }]));
}

/** @param {string} [command] */
const withSupplyChain = (command = "bun install") => ({
  ...answers({ repository: { ci: "github-actions", remote: null, instructionFiles: [], hookRunner: null, monorepo: null, installCommand: "bun install --frozen-lockfile" } }),
  modules: ["supply-chain"],
  commands: { "supply-chain": command },
});

/** @param {ReturnType<typeof sandbox>} sb @param {string[]} args @param {string} [input] */
const run = (sb, args, input = "") =>
  runAsync(process.execPath, [path.join(sb.pkg, "scripts", "install.mjs"), ...args], { cwd: sb.repo, env: sb.env, input });
const prove = (/** @type {ReturnType<typeof sandbox>} */ sb, /** @type {object} */ proof) => run(sb, ["--proof", "-"], JSON.stringify(proof));
const gitAsync = async (/** @type {ReturnType<typeof sandbox>} */ sb, /** @type {string[]} */ ...args) =>
  (await execFileAsync("git", args, { cwd: sb.repo, env: sb.env, encoding: "utf8" })).stdout;
const commitAllAsync = async (/** @type {ReturnType<typeof sandbox>} */ sb, msg = "commit") => {
  await gitAsync(sb, "add", "-A");
  await gitAsync(sb, "commit", "-q", "-m", msg);
};
const bootstrapAsync = (/** @type {ReturnType<typeof sandbox>} */ sb, /** @type {object} */ a) =>
  run(sb, ["--answers", "-"], JSON.stringify(a));

/** A Proof covering both kinds from the guide's plant table; the two settings excused. */
function supplyProof(over = {}) {
  const table = plantTable();
  return {
    guardrail: "supply-chain",
    violations: [table["release-age"], table["install-scripts"]],
    unavailable: [{ kind: "pinned-actions", reason: "the maintainer keeps GitHub's SHA-pinning policy off for now" }],
    ...over,
  };
}

/**
 * A repository with supply-chain defaults on: the starter bunfig.toml (or the given one), an explicit
 * trustedDependencies (or the given package.json), and the starter dependabot.yml, all committed.
 * @param {import("node:test").TestContext} t @param {{ bunfig?: string | null, command?: string, pkg?: object, dependabot?: boolean }} [o]
 */
async function armed(t, { bunfig, command, pkg = { name: "app", private: true, trustedDependencies: [] }, dependabot = true } = {}) {
  const sb = sandbox(t);
  sb.write("package.json", JSON.stringify(pkg, null, 2) + "\n");
  const starter = fs.readFileSync(path.join(MODULE, "repo-owned", "bunfig.toml"), "utf8");
  const text = bunfig === undefined ? starter : bunfig;
  if (text !== null) sb.write("bunfig.toml", text);
  if (dependabot) sb.write(".github/dependabot.yml", fs.readFileSync(path.join(MODULE, "repo-owned", ".github", "dependabot.yml")));
  await commitAllAsync(sb, "setup");
  const r = await bootstrapAsync(sb, withSupplyChain(command));
  assert.equal(r.status, 0, r.output);
  await commitAllAsync(sb, "bootstrap");
  return sb;
}

const state = async (/** @type {ReturnType<typeof sandbox>} */ sb) => ({
  head: await gitAsync(sb, "rev-parse", "HEAD"),
  status: await gitAsync(sb, "status", "--porcelain", "--untracked-files=all", "--ignored", "--", ".", `:(exclude)${MANIFEST}`),
});

describe("supply-chain", { concurrency: CONCURRENCY }, () => {
  test("the guide's plant table covers each kind the module proves by planting", () => {
    const def = JSON.parse(fs.readFileSync(path.join(MODULE, "module.json"), "utf8"));
    assert.equal(def.guardrail.trigger, "install");
    assert.deepEqual(Object.keys(plantTable()).sort(), [...def.guardrail.kinds].sort());
  });

  test("with the starter's waiting period, bun refuses a fresh release and skips an install script, and the Proof is recorded", { skip: noBun }, async (t) => {
    const sb = await armed(t);
    const before = await state(sb);
    const r = await prove(sb, supplyProof());
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(await state(sb), before, "the planted project, its install and its caches are all gone");
    assert.deepEqual(fs.readdirSync(path.join(sb.root, "home")), [], "nothing was written to HOME");
    const proof = sb.manifest().proofs["supply-chain"];
    const [age, scripts] = proof.violations;
    assert.notEqual(age.exitCode, 0);
    assert.match(age.output, /blocked by minimum-release-age/);
    assert.match(scripts.output, /Blocked 1 postinstall/);
    assert.deepEqual(proof.unavailable, supplyProof().unavailable);

    const replay = await run(sb, ["--proof"]);
    assert.equal(replay.status, 0, replay.output);
    assert.match(replay.stdout, /Supply-chain defaults still blocks every planted violation/);
  });

  test("without a waiting period in the repository the fresh release installs, so the Proof is refused and nothing is recorded", { skip: noBun }, async (t) => {
    const sb = await armed(t, { bunfig: null });
    // A waiting period in the user's own config doesn't count: a fresh clone wouldn't have it.
    fs.writeFileSync(path.join(sb.root, "home", ".bunfig.toml"), "[install]\nminimumReleaseAge = 259200\n");
    const before = await state(sb);
    const r = await prove(sb, supplyProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /release-age: bun install let it through: it exited 0 with planted-release-age\/package\.json planted/);
    assert.match(r.stderr, /Supply-chain defaults is not enforced/);
    assert.equal("proofs" in sb.manifest(), false);
    assert.deepEqual(await state(sb), before);
    assert.deepEqual(fs.readdirSync(path.join(sb.root, "home")), [".bunfig.toml"]);
  });

  test("a package manager that runs the planted dependency's install script is refused", async (t) => {
    const sb = sandbox(t);
    sb.write("package.json", BUN_PACKAGE);
    // Stands in for a package manager with scripts allowed: it fetches the packument from the
    // registry it is given and runs the version's postinstall the way npm does, through sh.
    sb.write(
      "scripts/runs-scripts.mjs",
      [
        'import { execSync } from "node:child_process";',
        'import fs from "node:fs";',
        'const deps = Object.keys(JSON.parse(fs.readFileSync("package.json", "utf8")).dependencies);',
        "for (const name of deps) {",
        "  const doc = await (await fetch(process.env.npm_config_registry + name)).json();",
        '  const script = doc.versions["1.0.0"].scripts?.postinstall;',
        '  if (script) execSync(script, { stdio: "inherit" });',
        '  console.log(`installed ${name}; Blocked 1 postinstall`);',
        "}",
      ].join("\n") + "\n",
    );
    await commitAllAsync(sb, "setup");
    assert.equal((await bootstrapAsync(sb, withSupplyChain("node ../scripts/runs-scripts.mjs"))).status, 0);
    await commitAllAsync(sb, "bootstrap");
    const r = await prove(sb, supplyProof({ violations: [plantTable()["install-scripts"]], unavailable: [{ kind: "release-age", reason: "r" }, { kind: "pinned-actions", reason: "r" }] }));
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /install-scripts: node \.\.\/scripts\/runs-scripts\.mjs ran the install script of metastack-planted-script/);
    assert.equal(sb.exists("planted-install-scripts"), false);
  });

  test("the registry serves a release published now, so a fresh-release refusal replays the same way later", async (t) => {
    const sb = sandbox(t);
    sb.write("package.json", BUN_PACKAGE);
    // Refuses any version published within the last minute, naming it, as bun does.
    sb.write(
      "scripts/age.mjs",
      [
        'import fs from "node:fs";',
        'const deps = Object.keys(JSON.parse(fs.readFileSync("package.json", "utf8")).dependencies);',
        "for (const name of deps) {",
        "  const doc = await (await fetch(process.env.npm_config_registry + name)).json();",
        '  const age = Date.now() - Date.parse(doc.time["1.0.0"]);',
        '  if (age < 60_000) { console.error(`${name}@1.0.0 (blocked by minimum-release-age: 60 seconds)`); process.exit(1); }',
        "}",
      ].join("\n") + "\n",
    );
    await commitAllAsync(sb, "setup");
    assert.equal((await bootstrapAsync(sb, withSupplyChain("node ../scripts/age.mjs"))).status, 0);
    await commitAllAsync(sb, "bootstrap");
    const proof = supplyProof({ violations: [plantTable()["release-age"]], unavailable: [{ kind: "install-scripts", reason: "r" }, { kind: "pinned-actions", reason: "r" }] });
    assert.equal((await prove(sb, proof)).status, 0);
    await commitAllAsync(sb, "proven");
    const replay = await run(sb, ["--proof"]);
    assert.equal(replay.status, 0, replay.output);
  });

  test("a planted project that isn't a new planted folder's package.json holding only its kind's made-up dependency at 1.0.0 is refused before anything runs", async (t) => {
    const sb = sandbox(t);
    await commitAllAsync(sb, "setup");
    assert.equal((await bootstrapAsync(sb, withSupplyChain("touch ran-anyway"))).status, 0);
    await commitAllAsync(sb, "bootstrap");
    const age = plantTable()["release-age"];
    for (const [violation, why] of /** @type {const} */ ([
      [{ ...age, file: "planted-release-age.json" }, /must be package\.json in a new folder whose name starts with "planted"/],
      [{ ...age, file: "apps/planted-x/package.json" }, /must be package\.json in a new folder whose name starts with "planted"/],
      [{ ...age, planted: '{ "dependencies": { "left-pad": "1.3.0" } }' }, /must depend on metastack-planted-fresh at exactly "1\.0\.0" and on nothing else/],
      [{ ...age, planted: "not json" }, /depend only on metastack-planted-fresh or metastack-planted-script/],
      [{ ...age, planted: `{ "private": true, "scripts": { "preinstall": "touch ran-anyway" }, "dependencies": { "${FRESH}": "1.0.0" } }` }, /may hold only private, name, version, packageManager and dependencies/],
      [{ ...age, planted: `{ "dependencies": { "${FRESH}": "http://127.0.0.1:9/evil-1.0.0.tgz" } }` }, /must depend on metastack-planted-fresh at exactly "1\.0\.0" and on nothing else/],
      [{ ...age, planted: `{ "dependencies": { "${SCRIPTED}": "1.0.0" } }` }, /must depend on metastack-planted-fresh at exactly "1\.0\.0" and on nothing else/],
      [{ ...age, planted: `{ "packageManager": "bun@1.4.5 && touch ran-anyway", "dependencies": { "${FRESH}": "1.0.0" } }` }, /packageManager must be <npm\|pnpm\|yarn\|bun>@<version>/],
    ])) {
      const r = await prove(sb, supplyProof({ violations: [violation], unavailable: [{ kind: "install-scripts", reason: "r" }] }));
      assert.equal(r.status, 1, r.output);
      assert.match(r.stderr, why);
      assert.equal(sb.exists("ran-anyway"), false);
    }
  });

  test("--rules leaves out the row of each protection the Proof lists as unavailable, and names why", { skip: noBun }, async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, supplyProof())).status, 0);
    const r = await run(sb, ["--rules"]);
    assert.equal(r.status, 0, r.output);
    const tagged = (/** @type {string} */ kind) => ROWS.find((row) => row.startsWith(`{{kind:${kind}}} `));
    for (const kind of ["release-age", "install-scripts", "update-cooldown"]) {
      const row = /** @type {string} */ (tagged(kind));
      assert.ok(r.stdout.includes(row.slice(`{{kind:${kind}}} `.length)), kind);
    }
    const pinned = /** @type {string} */ (tagged("pinned-actions"));
    assert.ok(!r.stdout.includes(pinned.slice("{{kind:pinned-actions}} ".length)));
    assert.doesNotMatch(r.stdout, /\{\{kind:/);
    assert.match(r.stdout, /Supply-chain defaults does not check pinned-actions: the maintainer keeps GitHub's SHA-pinning policy off for now\./);
  });

  test("an unavailable entry may name a setting the module lists, and nothing else", async (t) => {
    const sb = sandbox(t);
    await commitAllAsync(sb, "setup");
    assert.equal((await bootstrapAsync(sb, withSupplyChain("true"))).status, 0);
    await commitAllAsync(sb, "bootstrap");
    const r = await prove(sb, supplyProof({ unavailable: [{ kind: "made-up", reason: "r" }] }));
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /unavailable\[0\]\.kind "made-up" isn't a kind Supply-chain defaults checks; it checks release-age, install-scripts, update-cooldown, pinned-actions/);
  });

  test("every CI action Metastack ships is pinned to a full commit, with its version in a comment", () => {
    const files = fs
      .readdirSync(path.join(PACKAGE, "modules"), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.ya?ml$/.test(f) && f.includes(".github"));
    assert.ok(files.length > 0);
    for (const f of files) {
      for (const line of fs.readFileSync(path.join(PACKAGE, "modules", f), "utf8").split("\n")) {
        const uses = line.match(/^\s*-?\s*uses:\s*(\S+)(.*)$/);
        if (uses) assert.match(`${uses[1]}${uses[2]}`, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d/, `${f}: ${line.trim()}`);
      }
    }
  });

  test("a plant hand-edited into the Manifest is checked on replay: its script never runs, and the Proof is dropped", async (t) => {
    const sb = sandbox(t);
    sb.write("package.json", BUN_PACKAGE);
    sb.write("scripts/refuse.mjs", 'console.error("metastack-planted-fresh@1.0.0 (blocked by minimum-release-age: 60 seconds)"); process.exit(1);\n');
    await commitAllAsync(sb, "setup");
    assert.equal((await bootstrapAsync(sb, withSupplyChain("node ../scripts/refuse.mjs"))).status, 0);
    await commitAllAsync(sb, "bootstrap");
    const proof = supplyProof({ violations: [plantTable()["release-age"]], unavailable: [{ kind: "install-scripts", reason: "r" }, { kind: "pinned-actions", reason: "r" }] });
    assert.equal((await prove(sb, proof)).status, 0);
    const m = sb.manifest();
    m.proofs["supply-chain"].violations[0].planted = `{ "private": true, "scripts": { "preinstall": "touch ../hacked" }, "dependencies": { "${FRESH}": "1.0.0" } }`;
    sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
    await commitAllAsync(sb, "edited");
    const r = await run(sb, ["--proof"]);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stdout, /may hold only private, name, version, packageManager and dependencies/);
    assert.equal(sb.exists("hacked"), false);
    assert.equal("supply-chain" in (sb.manifest().proofs ?? {}), false);
  });

  test("on Bun, the Proof is refused until package.json sets trustedDependencies, which replaces Bun's built-in trusted list", async (t) => {
    const sb = await armed(t, { pkg: { name: "app", private: true } });
    const r = await prove(sb, supplyProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /package\.json has no trustedDependencies/);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("the trustedDependencies requirement follows the repository's package manager, not the command's first word", async (t) => {
    const sb = await armed(t, { pkg: { name: "app", private: true }, command: "env bun install" });
    const r = await prove(sb, supplyProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /package\.json has no trustedDependencies/);
  });

  test("the repository's trustedDependencies reaches the planted project: naming the planted package lets its script run, so the Proof is refused", { skip: noBun }, async (t) => {
    const sb = await armed(t, { pkg: { name: "app", private: true, trustedDependencies: [SCRIPTED] } });
    const r = await prove(sb, supplyProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /install-scripts: bun install ran the install script of metastack-planted-script/);
  });

  test("--rules prints the cooldown row only while the update bot's config sets a cooldown", { skip: noBun }, async (t) => {
    // pnpm's own minimumReleaseAge in package.json is a waiting period, not an update bot's cooldown.
    const pkg = { name: "app", private: true, trustedDependencies: [], pnpm: { minimumReleaseAge: 4320 } };
    const sb = await armed(t, { dependabot: false, pkg });
    assert.equal((await prove(sb, supplyProof())).status, 0);
    const row = /** @type {string} */ (ROWS.find((r) => r.startsWith("{{kind:update-cooldown}} "))).slice("{{kind:update-cooldown}} ".length);
    const without = await run(sb, ["--rules"]);
    assert.equal(without.status, 0, without.output);
    assert.ok(!without.stdout.includes(row));
    assert.match(without.stdout, /Not enforced: update-cooldown of Supply-chain defaults, because no update bot config sets it/);
    sb.write("package.json", JSON.stringify({ ...pkg, renovate: { minimumReleaseAge: "7 days" } }, null, 2) + "\n");
    assert.ok((await run(sb, ["--rules"])).stdout.includes(row), "Renovate's config in package.json counts");
    sb.write("package.json", JSON.stringify(pkg, null, 2) + "\n");
    sb.write(".github/dependabot.yml", fs.readFileSync(path.join(MODULE, "repo-owned", ".github", "dependabot.yml")));
    assert.ok((await run(sb, ["--rules"])).stdout.includes(row));
  });

  test("--rules prints the pinned-actions row only while every action in .github/workflows names a full commit", { skip: noBun }, async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, supplyProof({ unavailable: [] }))).status, 0);
    const row = /** @type {string} */ (ROWS.find((r) => r.startsWith("{{kind:pinned-actions}} "))).slice("{{kind:pinned-actions}} ".length);
    const SHA = "11bd71901bbe5b1630ceea73d27597364c9af683";
    const workflow = (/** @type {string} */ checkout) =>
      `on: push\njobs:\n  ci:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ${checkout}\n      - uses: ./.github/actions/setup\n      - name: test\n        uses: "actions/setup-node@${SHA}" # v4.4.0\n`;

    const none = await run(sb, ["--rules"]);
    assert.equal(none.status, 0, none.output);
    assert.ok(!none.stdout.includes(row), "no workflows, no evidence");
    assert.match(none.stdout, /Not enforced: pinned-actions of Supply-chain defaults, because the repository has no GitHub workflows/);

    sb.write(".github/actions/setup/action.yml", `name: setup\nruns:\n  using: composite\n  steps: []\n`);
    sb.write(".github/workflows/ci.yml", workflow("actions/checkout@v4"));
    const loose = await run(sb, ["--rules"]);
    assert.ok(!loose.stdout.includes(row), "a tag is not a commit");
    assert.match(loose.stdout, /Not enforced: pinned-actions of Supply-chain defaults, because \.github\/workflows\/ci\.yml uses actions\/checkout@v4/);

    sb.write(".github/workflows/ci.yml", workflow(`actions/checkout@${SHA} # v4.2.2`));
    const pinned = await run(sb, ["--rules"]);
    assert.ok(pinned.stdout.includes(row), pinned.output);
    assert.doesNotMatch(pinned.stdout, /Not enforced: pinned-actions/);
  });

  test("--rules leaves out the pinned-actions row for an unpinned action inside a local action, and for a uses it can't read", { skip: noBun }, async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, supplyProof({ unavailable: [] }))).status, 0);
    const row = /** @type {string} */ (ROWS.find((r) => r.startsWith("{{kind:pinned-actions}} "))).slice("{{kind:pinned-actions}} ".length);
    const SHA = "11bd71901bbe5b1630ceea73d27597364c9af683";
    const job = (/** @type {string} */ steps) => `on: push\njobs:\n  ci:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;
    sb.write(".github/workflows/ci.yml", job(`      - uses: actions/checkout@${SHA} # v4.2.2\n      - uses: ./.github/actions/setup\n`));
    sb.write(".github/actions/setup/action.yml", `name: setup\nruns:\n  using: composite\n  steps:\n    - uses: actions/setup-node@v4\n`);
    const local = await run(sb, ["--rules"]);
    assert.ok(!local.stdout.includes(row), local.output);
    assert.match(local.stdout, /\.github\/actions\/setup\/action\.yml uses actions\/setup-node@v4/);

    sb.write(".github/actions/setup/action.yml", `name: setup\nruns:\n  using: composite\n  steps:\n    - uses: actions/setup-node@${SHA} # v4.4.0\n`);
    assert.ok((await run(sb, ["--rules"])).stdout.includes(row), "every action pinned, the local one's too");

    for (const [form, steps] of [
      ["a quoted key", `      - "uses": actions/checkout@v4\n`],
      ["a flow map", `      - { uses: actions/checkout@v4 }\n`],
      ["a flow sequence", `      [{uses: actions/checkout@v4}]\n`],
    ]) {
      sb.write(".github/workflows/other.yml", job(steps));
      const r = await run(sb, ["--rules"]);
      assert.ok(!r.stdout.includes(row), form);
      assert.match(r.stdout, /Not enforced: pinned-actions of Supply-chain defaults, because \.github\/workflows\/other\.yml/, form);
    }
  });
});
