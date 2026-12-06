// The supply-chain Guardrail through the real Installer: each Proof installs a planted
// project from a registry the Installer serves on 127.0.0.1, so it runs offline and
// replays the same way on every Update.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, answers, sandbox } from "./helpers.mjs";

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

/** @param {string[]} [modules] @param {string} [command] */
const withSupplyChain = (command = "bun install") => ({
  ...answers({ repository: { ci: "github-actions", remote: null, instructionFiles: [], hookRunner: null, monorepo: null, installCommand: "bun install --frozen-lockfile" } }),
  modules: ["supply-chain"],
  commands: { "supply-chain": command },
});

/** @param {ReturnType<typeof sandbox>} sb @param {string[]} args @param {string} [input] */
function run(sb, args, input = "") {
  const r = spawnSync(process.execPath, [path.join(sb.pkg, "scripts", "install.mjs"), ...args], { cwd: sb.repo, env: sb.env, encoding: "utf8", input });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: r.stdout + r.stderr };
}
const prove = (/** @type {ReturnType<typeof sandbox>} */ sb, /** @type {object} */ proof) => run(sb, ["--proof", "-"], JSON.stringify(proof));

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
 * A repository with supply-chain defaults on: the starter bunfig.toml, or the given one, committed.
 * @param {import("node:test").TestContext} t @param {{ bunfig?: string | null, command?: string }} [o]
 */
function armed(t, { bunfig, command } = {}) {
  const sb = sandbox(t);
  sb.write("package.json", '{ "name": "app", "private": true }\n');
  const starter = fs.readFileSync(path.join(MODULE, "repo-owned", "bunfig.toml"), "utf8");
  const text = bunfig === undefined ? starter : bunfig;
  if (text !== null) sb.write("bunfig.toml", text);
  sb.commitAll("setup");
  const r = sb.bootstrap(withSupplyChain(command));
  assert.equal(r.status, 0, r.output);
  sb.commitAll("bootstrap");
  return sb;
}

const state = (/** @type {ReturnType<typeof sandbox>} */ sb) => ({
  head: sb.git("rev-parse", "HEAD"),
  status: sb.git("status", "--porcelain", "--untracked-files=all", "--ignored", "--", ".", `:(exclude)${MANIFEST}`),
});

test("the guide's plant table covers each kind the module proves by planting", () => {
  const def = JSON.parse(fs.readFileSync(path.join(MODULE, "module.json"), "utf8"));
  assert.equal(def.guardrail.trigger, "install");
  assert.deepEqual(Object.keys(plantTable()).sort(), [...def.guardrail.kinds].sort());
});

test("with the starter's waiting period, bun refuses a fresh release and skips an install script, and the Proof is recorded", { skip: noBun }, (t) => {
  const sb = armed(t);
  const before = state(sb);
  const r = prove(sb, supplyProof());
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(state(sb), before, "the planted project, its install and its caches are all gone");
  assert.deepEqual(fs.readdirSync(path.join(sb.root, "home")), [], "nothing was written to HOME");
  const proof = sb.manifest().proofs["supply-chain"];
  const [age, scripts] = proof.violations;
  assert.notEqual(age.exitCode, 0);
  assert.match(age.output, /blocked by minimum-release-age/);
  assert.match(scripts.output, /Blocked 1 postinstall/);
  assert.deepEqual(proof.unavailable, supplyProof().unavailable);

  const replay = run(sb, ["--proof"]);
  assert.equal(replay.status, 0, replay.output);
  assert.match(replay.stdout, /Supply-chain defaults still blocks every planted violation/);
});

test("without a waiting period in the repository the fresh release installs, so the Proof is refused and nothing is recorded", { skip: noBun }, (t) => {
  const sb = armed(t, { bunfig: null });
  // A waiting period in the user's own config doesn't count: a fresh clone wouldn't have it.
  fs.writeFileSync(path.join(sb.root, "home", ".bunfig.toml"), "[install]\nminimumReleaseAge = 259200\n");
  const before = state(sb);
  const r = prove(sb, supplyProof());
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /release-age: bun install let it through: it exited 0 with planted-release-age\/package\.json planted/);
  assert.match(r.stderr, /Supply-chain defaults is not enforced/);
  assert.equal("proofs" in sb.manifest(), false);
  assert.deepEqual(state(sb), before);
  assert.deepEqual(fs.readdirSync(path.join(sb.root, "home")), [".bunfig.toml"]);
});

test("a package manager that runs the planted dependency's install script is refused", (t) => {
  const sb = sandbox(t);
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
  sb.commitAll("setup");
  assert.equal(sb.bootstrap(withSupplyChain("node ../scripts/runs-scripts.mjs")).status, 0);
  sb.commitAll("bootstrap");
  const r = prove(sb, supplyProof({ violations: [plantTable()["install-scripts"]], unavailable: [{ kind: "release-age", reason: "r" }, { kind: "pinned-actions", reason: "r" }] }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /install-scripts: node \.\.\/scripts\/runs-scripts\.mjs ran the install script of metastack-planted-script/);
  assert.equal(sb.exists("planted-install-scripts"), false);
});

test("the registry serves a release published now, so a fresh-release refusal replays the same way later", (t) => {
  const sb = sandbox(t);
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
  sb.commitAll("setup");
  assert.equal(sb.bootstrap(withSupplyChain("node ../scripts/age.mjs")).status, 0);
  sb.commitAll("bootstrap");
  const proof = supplyProof({ violations: [plantTable()["release-age"]], unavailable: [{ kind: "install-scripts", reason: "r" }, { kind: "pinned-actions", reason: "r" }] });
  assert.equal(prove(sb, proof).status, 0);
  sb.commitAll("proven");
  const replay = run(sb, ["--proof"]);
  assert.equal(replay.status, 0, replay.output);
});

test("a planted project that isn't a new planted folder's package.json, or that needs a real registry, is refused before anything runs", (t) => {
  const sb = sandbox(t);
  sb.commitAll("setup");
  assert.equal(sb.bootstrap(withSupplyChain("touch ran-anyway")).status, 0);
  sb.commitAll("bootstrap");
  const age = plantTable()["release-age"];
  for (const [violation, why] of /** @type {const} */ ([
    [{ ...age, file: "planted-release-age.json" }, /must be package\.json in a new folder whose name starts with "planted"/],
    [{ ...age, file: "apps/planted-x/package.json" }, /must be package\.json in a new folder whose name starts with "planted"/],
    [{ ...age, planted: '{ "dependencies": { "left-pad": "1.3.0" } }' }, /depend only on metastack-planted-fresh or metastack-planted-script/],
    [{ ...age, planted: "not json" }, /depend only on metastack-planted-fresh or metastack-planted-script/],
  ])) {
    const r = prove(sb, supplyProof({ violations: [violation], unavailable: [{ kind: "install-scripts", reason: "r" }] }));
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, why);
    assert.equal(sb.exists("ran-anyway"), false);
  }
});

test("--rules leaves out the row of each protection the Proof lists as unavailable, and names why", { skip: noBun }, (t) => {
  const sb = armed(t);
  assert.equal(prove(sb, supplyProof()).status, 0);
  const r = run(sb, ["--rules"]);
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

test("an unavailable entry may name a setting the module lists, and nothing else", (t) => {
  const sb = sandbox(t);
  sb.commitAll("setup");
  assert.equal(sb.bootstrap(withSupplyChain("true")).status, 0);
  sb.commitAll("bootstrap");
  const r = prove(sb, supplyProof({ unavailable: [{ kind: "made-up", reason: "r" }] }));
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
