// Guardrail modules, driven as a maintainer drives them: enabling a gate,
// recording its Guardrail Proof, listing only proven Guardrails as enforced,
// and the commit gate's Managed dispatcher under a real `git commit`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, answers, fingerprint, sandbox } from "./helpers.mjs";

const HOOK = ".githooks/pre-commit";
const NOT_ENFORCED = (/** @type {string} */ name) => `${name} is not enforced. Leave its row out of the root map and tell the maintainer.`;
const rows = (/** @type {string} */ module) =>
  fs.readFileSync(path.join(PACKAGE, "modules", module, "rules.md"), "utf8").split("\n").filter((l) => l.trim());
const CORE_ROWS = rows("core");
const COMMIT_ROWS = rows("commit-gate");
const QUALITY_ROWS = rows("quality-gate");

/** @param {string[]} modules @param {object} [over] */
const withModules = (modules, over) => ({ ...answers(over), modules });

/**
 * Runs the sandbox's Installer with raw stdin.
 * @param {ReturnType<typeof sandbox>} sb @param {string[]} args @param {string} [input]
 */
function run(sb, args, input = "") {
  const r = spawnSync(process.execPath, [path.join(sb.pkg, "scripts", "install.mjs"), ...args], {
    cwd: sb.repo,
    env: sb.env,
    encoding: "utf8",
    input,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: r.stdout + r.stderr };
}
const prove = (/** @type {ReturnType<typeof sandbox>} */ sb, /** @type {object} */ proof) => run(sb, ["--proof", "-"], JSON.stringify(proof));
const rules = (/** @type {ReturnType<typeof sandbox>} */ sb) => run(sb, ["--rules"]);

/** A commit gate proof as the Bootstrap Skill records it after planting and removing two violations. */
function commitProof() {
  return {
    guardrail: "commit-gate",
    command: "git commit",
    violations: [
      {
        kind: "format",
        file: "src/planted-format.ts",
        planted: "export const planted   =  1",
        exitCode: 1,
        message: "src/planted-format.ts is not formatted. Fix: run bun run format",
        fix: "run bun run format",
      },
      {
        kind: "lint",
        file: "src/planted-lint.ts",
        planted: "debugger;",
        exitCode: 1,
        message: "src/planted-lint.ts:1 no-debugger. Fix: remove the debugger statement",
        fix: "remove the debugger statement",
      },
    ],
  };
}

function qualityProof() {
  const kinds = ["types", "lint", "format", "tests"];
  return {
    guardrail: "quality-gate",
    command: "bun run check",
    violations: kinds.map((kind) => ({
      kind,
      file: `src/planted-${kind}.ts`,
      planted: `planted ${kind} violation`,
      exitCode: 2,
      message: `${kind} failed in src/planted-${kind}.ts. Fix: correct the ${kind} error`,
      fix: `correct the ${kind} error`,
    })),
    unavailable: [{ kind: "dead-code", reason: "no dead-code tool for this stack" }],
    baselines: [
      { file: "eslint-suppressions.json", note: "existing lint violations recorded" },
      { file: "knip.json", note: "existing unused files listed in ignoreFiles" },
    ],
  };
}

/** Git's recorded mode for a path after staging it. */
const stagedMode = (/** @type {ReturnType<typeof sandbox>} */ sb, /** @type {string} */ rel) => {
  sb.git("add", "--", rel);
  return sb.git("ls-files", "-s", "--", rel).split(" ")[0];
};

test("bootstrap with the commit gate writes its hook as an executable Managed File", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["commit-gate"]));
  assert.equal(r.status, 0, r.output);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core", "commit-gate"]);
  assert.deepEqual(m.files[HOOK], { kind: "managed", module: "commit-gate", fingerprint: fingerprint(sb.read(HOOK)) });
  assert.deepEqual(sb.read(HOOK), fs.readFileSync(path.join(PACKAGE, "modules", "commit-gate", "files", HOOK)));
  assert.equal(stagedMode(sb, HOOK), "100755");
  assert.equal(stagedMode(sb, "docs/agents/WORKFLOW.md"), "100644");
  assert.equal("proofs" in m, false);
  assert.match(r.stdout, /\.githooks\/pre-commit: written/);
  assert.match(r.stdout, /Guardrails with no Guardrail Proof yet: Commit gate\n/);
});

test("the module list is core first, then the named modules deduped and sorted", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["quality-gate", "commit-gate", "commit-gate", "core"]));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().modules, ["core", "commit-gate", "quality-gate"]);
  assert.match(r.stdout, /Guardrails with no Guardrail Proof yet: Commit gate, Quality gate\n/);
});

test("a hook that lost its executable bit gets it back on a run that changes nothing else", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
  fs.chmodSync(path.join(sb.repo, HOOK), 0o644);
  sb.commitAll();
  const r = sb.install();
  assert.equal(r.status, 0, r.output);
  assert.equal(stagedMode(sb, HOOK), "100755");
});

test("a bootstrap that declines both gates leaves no hook, no proofs, and core's rules only", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules([]));
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.exists(".githooks"), false);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core"]);
  assert.equal("proofs" in m, false);
  assert.doesNotMatch(r.stdout, /Guardrail/);
  const listed = rules(sb);
  assert.equal(listed.status, 0, listed.output);
  assert.equal(listed.stdout, CORE_ROWS.join("\n") + "\n");
});

for (const [label, modules, mention] of [
  ["an unknown module", ["comit-gate"], /comit-gate/],
  ["a module name with a path in it", ["../core"], /\.\.\/core/],
]) {
  test(`answers naming ${label} are refused, listing the modules on offer`, (t) => {
    const sb = sandbox(t);
    const r = sb.bootstrap(withModules(/** @type {string[]} */ (modules)));
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /** @type {RegExp} */ (mention));
    assert.match(r.output, /commit-gate, core, quality-gate/);
    assert.equal(sb.exists(MANIFEST), false);
    assert.equal(sb.exists(HOOK), false);
  });
}

test("later runs keep the Manifest's modules unless the answers name them", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
  sb.commitAll();
  for (const r of [sb.install(), sb.bootstrap(answers())]) {
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(sb.manifest().modules, ["core", "commit-gate"]);
    assert.equal(sb.exists(HOOK), true);
  }
});

test("turning the commit gate off deletes its unedited hook and its proof", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
  assert.equal(prove(sb, commitProof()).status, 0);
  sb.commitAll();

  const r = sb.bootstrap(withModules([]));
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.exists(HOOK), false);
  assert.equal(sb.exists(".githooks"), false);
  const m = sb.manifest();
  assert.deepEqual(m.modules, ["core"]);
  assert.equal(HOOK in m.files, false);
  assert.equal("proofs" in m, false);
  assert.match(r.stdout, /\.githooks\/pre-commit: removed/);
  assert.equal(rules(sb).stdout, CORE_ROWS.join("\n") + "\n");
});

test("turning the commit gate off keeps an edited hook as a Repo-owned File", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
  const edited = sb.read(HOOK).toString() + "echo ours\n";
  sb.write(HOOK, edited);
  sb.commitAll();

  const r = sb.bootstrap(withModules([]));
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.read(HOOK).toString(), edited);
  assert.deepEqual(sb.manifest().files[HOOK], { kind: "repo-owned", module: "commit-gate" });
  assert.match(r.stdout, /\.githooks\/pre-commit: [^\n]*Repo-owned/);
});

test("--proof records a valid proof on a dirty tree, and --rules then lists the gate with its command", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate", "quality-gate"])).status, 0);
  sb.write("eslint-suppressions.json", "{}\n");
  sb.write("knip.json", "{}\n");
  const status = sb.git("status", "--porcelain", "--untracked-files=all");
  const manifestBefore = sb.manifest();

  const r = prove(sb, qualityProof());
  assert.equal(r.status, 0, r.output);
  assert.match(r.stdout, /^Quality gate is proven: 4 planted violations were each refused\. Recorded in \.metastack\/manifest\.json\.\n/);
  assert.match(r.stdout, /Quality gate does not check dead-code: no dead-code tool for this stack\./);
  assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), status);
  const m = sb.manifest();
  assert.deepEqual(Object.keys(m), ["schema", "revision", "modules", "environment", "traits", "choices", "files", "proofs"]);
  const { violations, unavailable, baselines, command } = qualityProof();
  assert.deepEqual(m.proofs, { "quality-gate": { revision: m.revision, command, violations, unavailable, baselines } });
  assert.deepEqual({ ...m, proofs: undefined }, { ...manifestBefore, proofs: undefined });

  const listed = rules(sb);
  assert.equal(listed.status, 0, listed.output);
  assert.equal(
    listed.stdout,
    [
      ...CORE_ROWS,
      ...QUALITY_ROWS.map((row) => row.replace("{{command}}", "bun run check")),
      "",
      "Not enforced, no Guardrail Proof recorded: Commit gate. Leave its row out of the root map and tell the maintainer.",
      "Quality gate does not check dead-code: no dead-code tool for this stack.",
    ].join("\n") + "\n",
  );
  assert.match(listed.stdout, /`bun run check`/);

  // A normal run carries the proof through.
  sb.commitAll();
  assert.equal(prove(sb, commitProof()).status, 0);
  sb.commitAll();
  const again = sb.install();
  assert.equal(again.status, 0, again.output);
  assert.deepEqual(Object.keys(sb.manifest().proofs), ["commit-gate", "quality-gate"]);
  assert.doesNotMatch(again.stdout, /no Guardrail Proof/);
  assert.equal(
    rules(sb).stdout,
    [...CORE_ROWS, ...COMMIT_ROWS, ...QUALITY_ROWS.map((row) => row.replace("{{command}}", "bun run check")), "", "Quality gate does not check dead-code: no dead-code tool for this stack."].join("\n") + "\n",
  );
});

/** @type {[string, (p: any, sb: ReturnType<typeof sandbox>) => void, RegExp, string?][]} */
const REFUSALS = [
  ["a guardrail that isn't enabled", (p) => (p.guardrail = "quality-gate"), /quality-gate/, "Quality gate"],
  ["a module that isn't a Guardrail", (p) => (p.guardrail = "core"), /core/, "core"],
  ["an empty command", (p) => (p.command = ""), /command/],
  ["no violations", (p) => (p.violations = []), /at least one planted violation/],
  ["a kind the gate doesn't cover", (p) => (p.violations[1].kind = "tests"), /tests/],
  ["a required kind left uncovered", (p) => p.violations.pop(), /lint/],
  ["a required kind unavailable with no reason", (p) => ((p.violations.pop(), (p.unavailable = [{ kind: "lint", reason: "" }]))), /lint/],
  ["a check that let the violation through (exit 0)", (p) => (p.violations[0].exitCode = 0), /exit/i],
  ["an exit code that isn't an integer", (p) => (p.violations[0].exitCode = "1"), /exit/i],
  ["an empty message", (p) => (p.violations[0].message = ""), /message must hold/],
  ["an empty fix", (p) => (p.violations[0].fix = ""), /fix/],
  ["a fix the message doesn't contain", (p) => (p.violations[0].fix = "run prettier"), /run prettier/],
  ["an absolute file", (p) => (p.violations[0].file = "/etc/passwd"), /\/etc\/passwd/],
  ["a file with ..", (p) => (p.violations[0].file = "src/../../outside.ts"), /outside\.ts/],
  [
    "a file through a symlink outside the repository",
    (p, sb) => {
      fs.mkdirSync(path.join(sb.root, "outside"));
      fs.symlinkSync(path.join(sb.root, "outside"), path.join(sb.repo, "linked"));
      p.violations[0].file = "linked/planted.ts";
    },
    /linked\/planted\.ts/,
  ],
  [
    "planted text still in the working tree",
    (p, sb) => sb.write("src/planted-format.ts", `// kept\n${p.violations[0].planted}\n`),
    /src\/planted-format\.ts/,
  ],
  [
    "planted text still staged",
    (p, sb) => {
      sb.write("src/planted-lint.ts", `${p.violations[1].planted}\n`);
      sb.git("add", "src/planted-lint.ts");
      sb.write("src/planted-lint.ts", "export {};\n");
    },
    /src\/planted-lint\.ts/,
  ],
  ["a baseline file that isn't there", (p) => (p.baselines = [{ file: "eslint-suppressions.json", note: "x" }]), /eslint-suppressions\.json/],
];

for (const [label, mutate, mention, name = "Commit gate"] of REFUSALS) {
  test(`--proof refuses ${label}, records nothing, and --rules keeps the row out`, (t) => {
    const sb = sandbox(t);
    assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
    const p = commitProof();
    mutate(p, sb);
    const manifest = sb.read(MANIFEST);

    const r = prove(sb, p);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /** @type {RegExp} */ (mention));
    assert.ok(r.stderr.trimEnd().endsWith(NOT_ENFORCED(name)), r.stderr);
    assert.deepEqual(sb.read(MANIFEST), manifest);

    const listed = rules(sb);
    assert.equal(listed.status, 0, listed.output);
    assert.equal(
      listed.stdout,
      [...CORE_ROWS, "", "Not enforced, no Guardrail Proof recorded: Commit gate. Leave its row out of the root map and tell the maintainer."].join("\n") + "\n",
    );
  });
}

test("a failing proof after a passing one removes the earlier record", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
  assert.equal(prove(sb, commitProof()).status, 0);
  assert.ok(sb.manifest().proofs["commit-gate"]);

  const failing = commitProof();
  failing.violations[1].exitCode = 0;
  const r = prove(sb, failing);
  assert.equal(r.status, 1, r.output);
  assert.ok(r.stderr.trimEnd().endsWith(NOT_ENFORCED("Commit gate")), r.stderr);
  assert.equal("proofs" in sb.manifest(), false);
  assert.doesNotMatch(rules(sb).stdout, /The commit gate/);
});

test("--proof and --rules need a Manifest and stand alone", (t) => {
  const sb = sandbox(t);
  for (const args of [["--proof", "-"], ["--rules"]]) {
    const r = run(sb, args, JSON.stringify(commitProof()));
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /manifest/i);
  }
  assert.equal(sb.exists(MANIFEST), false);

  assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
  const manifest = sb.read(MANIFEST);
  for (const args of [
    ["--proof", "-", "--rules"],
    ["--rules", "--answers", "-"],
    ["--proof", "-", "--take", HOOK],
    ["--rules", "--keep", HOOK],
  ]) {
    const r = run(sb, args, JSON.stringify(commitProof()));
    assert.equal(r.status, 1, `${args.join(" ")}: ${r.output}`);
    assert.deepEqual(sb.read(MANIFEST), manifest);
  }
});

test("the commit gate's dispatcher refuses a commit when a check fails or can't run, and allows it when all pass", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate"])).status, 0);
  sb.git("config", "core.hooksPath", ".githooks");
  sb.commitAll("bootstrap"); // no checks yet: the dispatcher lets it through
  const head = () => sb.git("rev-parse", "HEAD");
  const commit = () => spawnSync("git", ["commit", "-q", "-m", "change"], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  const check = (/** @type {string} */ name, /** @type {string} */ body, mode = 0o755) => {
    const file = path.join(sb.repo, ".githooks", "pre-commit.d", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
    fs.chmodSync(file, mode);
  };

  check("10-lint", 'echo "lint: src/a.ts has a debugger statement. Fix: remove it" >&2; exit 1');
  sb.write("src/a.ts", "debugger;\n");
  sb.git("add", "-A");
  const before = head();
  let r = commit();
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, /Fix: remove it/);
  assert.match(r.stderr, /commit refused by the 10-lint check/);
  assert.equal(head(), before);

  check("10-lint", "exit 0");
  sb.git("add", "-A");
  r = commit();
  assert.equal(r.status, 0, r.stderr);
  assert.notEqual(head(), before);

  const passed = head();
  check("20-format", "exit 0", 0o644);
  sb.write("src/b.ts", "export {};\n");
  sb.git("add", "-A");
  r = commit();
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, /20-format can't run because it isn't executable\. Fix: chmod \+x/);
  assert.equal(head(), passed);
});

test("a Guardrail's Repo-owned Files are recorded under that Guardrail's module", (t) => {
  const sb = sandbox(t);
  const check = ".githooks/pre-commit.d/commit-gate";
  const r = sb.bootstrap(withModules(["commit-gate", "quality-gate"], { repoOwned: ["AGENTS.md", check, "knip.json", "docs/notes.md"] }));
  assert.equal(r.status, 0, r.output);
  const { files } = sb.manifest();
  assert.deepEqual(files[check], { kind: "repo-owned", module: "commit-gate" });
  assert.deepEqual(files["knip.json"], { kind: "repo-owned", module: "quality-gate" });
  assert.deepEqual(files["AGENTS.md"], { kind: "repo-owned", module: "core" });
  assert.deepEqual(files["docs/notes.md"], { kind: "repo-owned", module: "core" });
});
