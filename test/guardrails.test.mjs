import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { promisify } from "node:util";
import { MANIFEST, PACKAGE, answers, fingerprint, sandbox, sandboxRoot } from "./helpers.mjs";
import { runAsync } from "./tested-setup.mjs";

const execFileAsync = promisify(execFile);
const CONCURRENCY = Math.max(2, Math.min(4, os.availableParallelism()));

const HOOK = ".githooks/pre-commit";
const CHECK = ".githooks/pre-commit.d/commit-gate";
const NOT_ENFORCED = (/** @type {string} */ name) => `${name} is not enforced. Leave its row out of the table in AGENTS.md and tell the maintainer.`;
const rows = (/** @type {string} */ module) =>
  fs.readFileSync(path.join(PACKAGE, "modules", module, "rules.md"), "utf8").split("\n").filter((l) => l.trim());
const CORE_ROWS = rows("core");
// The type check's row is tagged {{kind:types}}: --rules prints it only when the Proof planted a type error.
const COMMIT_ROWS = rows("commit-gate").filter((row) => !row.startsWith("{{kind:types}} "));
const QUALITY_ROWS = rows("quality-gate");

/** @param {string[]} modules @param {object} [over] */
const withModules = (modules, over) => ({ ...answers(over), modules, ...(modules.includes("quality-gate") ? { commands: { "quality-gate": QUALITY } } : {}) });

/**
 * @param {{ repo: string, pkg: string, env: NodeJS.ProcessEnv }} sb @param {string[]} args @param {string} [input] @param {NodeJS.ProcessEnv} [env]
 */
const run = (sb, args, input = "", env = {}) =>
  runAsync(process.execPath, [path.join(sb.pkg, "scripts", "install.mjs"), ...args], {
    cwd: sb.repo,
    env: { ...sb.env, ...env },
    input,
  });
const prove = (/** @type {any} */ sb, /** @type {object} */ proof) => run(sb, ["--proof", "-"], JSON.stringify(proof));
const rules = (/** @type {any} */ sb) => run(sb, ["--rules"]);
const replay = (/** @type {any} */ sb) => run(sb, ["--proof"]);
const gitAsync = async (/** @type {any} */ sb, /** @type {string[]} */ ...args) =>
  (await execFileAsync("git", args, { cwd: sb.repo, env: sb.env, encoding: "utf8" })).stdout;
const commitAllAsync = async (/** @type {any} */ sb, msg = "commit") => {
  await gitAsync(sb, "add", "-A");
  await gitAsync(sb, "commit", "-q", "-m", msg);
};
const bootstrapAsync = (/** @type {any} */ sb, /** @type {object} */ a = answers()) => run(sb, ["--answers", "-"], JSON.stringify(a));
const installAsync = (/** @type {any} */ sb, /** @type {string[]} */ args = []) => run(sb, args);

const markerOf = (/** @type {any} */ sb) => path.join(sb.repo, ".git", "metastack-proof-in-progress.json");
/** Waits until the Guardrail run an interrupted Proof recorded has ended. */
async function runEnded(/** @type {any} */ sb) {
  const { group } = JSON.parse(fs.readFileSync(markerOf(sb), "utf8"));
  const alive = () => {
    try {
      return process.kill(-group, 0);
    } catch {
      return false;
    }
  };
  for (let waited = 0; alive() && waited < 20000; waited += 25) await new Promise((r) => setTimeout(r, 25));
}

const BAD = "PLANTED_BAD";
const FIX = `Fix: delete the ${BAD} line`;
const QUALITY = "sh scripts/check.sh $(git ls-files -co --exclude-standard)";
const CHECK_SCRIPT = `#!/bin/sh
found=0
for f in "$@"; do
  case "$f" in .metastack/*) continue ;; esac
  if [ -f "$f" ] && grep -q ${BAD} "$f"; then echo "$f: holds ${BAD}. ${FIX}" >&2; found=1; fi
done
exit $found
`;

function commitProof() {
  return {
    guardrail: "commit-gate",
    violations: [
      { kind: "format", file: "src/planted-format.ts", planted: `export const planted   =  1 // ${BAD}`, fix: FIX },
      { kind: "lint", file: "src/planted-lint.ts", planted: `debugger // ${BAD}`, fix: FIX },
    ],
  };
}

function qualityProof() {
  return {
    guardrail: "quality-gate",
    violations: ["types", "lint", "format", "tests"].map((kind) => ({ kind, file: `src/planted-${kind}.ts`, planted: `${kind} ${BAD}`, fix: FIX })),
    unavailable: [{ kind: "dead-code", reason: "no dead-code tool for this stack" }],
    baselines: [
      { file: "eslint-suppressions.json", count: 12, note: "existing lint violations recorded" },
      { file: "knip.json", count: 0, note: "existing unused files listed in ignoreFiles" },
    ],
  };
}

/** Clones a pre-bootstrapped template repository into a fresh isolated sandbox (~2ms). */
function cloneSandbox(/** @type {import("node:test").TestContext} */ t, /** @type {string} */ templateRepo) {
  const { root, env } = sandboxRoot(t);
  const repo = path.join(root, "repo");
  fs.cpSync(templateRepo, repo, { recursive: true, verbatimSymlinks: true });
  return {
    root,
    repo,
    env,
    pkg: path.join(repo, ".agents", "skills", "metastack"),
    git: (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }),
    read: (/** @type {string} */ rel) => fs.readFileSync(path.join(repo, rel)),
    exists: (/** @type {string} */ rel) => fs.existsSync(path.join(repo, rel)),
    write: (/** @type {string} */ rel, /** @type {string | Buffer} */ content) => {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), content);
    },
    manifest: () => JSON.parse(fs.readFileSync(path.join(repo, MANIFEST), "utf8")),
  };
}

const state = async (/** @type {any} */ sb) => ({
  head: await gitAsync(sb, "rev-parse", "HEAD"),
  status: await gitAsync(sb, "status", "--porcelain", "--untracked-files=all"),
  index: await gitAsync(sb, "ls-files", "-s"),
});

const stagedMode = async (/** @type {any} */ sb, /** @type {string} */ rel) => {
  await gitAsync(sb, "add", "--", rel);
  return (await gitAsync(sb, "ls-files", "-s", "--", rel)).split(" ")[0];
};

const leftovers = (/** @type {string} */ stdout) => stdout.slice(stdout.indexOf("Leftovers of modules turned off"));
const commit = (/** @type {any} */ sb) => runAsync("git", ["commit", "-q", "-m", "turn off"], { cwd: sb.repo, env: sb.env });

/** A commit gate check that kills the Installer above it, waits for `release` to exist, then lets the planted commit through. */
const killInstaller = (/** @type {string} */ release) => `#!/bin/sh
p=$PPID
while [ "$p" -gt 1 ]; do
  case "$(ps -o comm= -p "$p")" in *node*) kill -KILL "$p"; break ;; esac
  p=$(ps -o ppid= -p "$p" | tr -d ' ')
done
i=0
while [ ! -f "${release}" ] && [ "$i" -lt 100 ]; do sleep 0.05; i=$((i + 1)); done
exit 0
`;

/** A commit gate check that, as lint-staged does, stores a backup stash, then sends the Installer above it `signal` and waits for it to exit. */
const backupThenSignal = (/** @type {string} */ signal) => `#!/bin/sh
git stash store -m "lint-staged automatic backup" "$(git stash create)"
p=$PPID
while [ "$p" -gt 1 ]; do
  case "$(ps -o comm= -p "$p")" in *node*) kill -${signal} "$p"; break ;; esac
  p=$(ps -o ppid= -p "$p" | tr -d ' ')
done
i=0
while kill -0 "$p" 2>/dev/null && [ "$i" -lt 60 ]; do sleep 0.05; i=$((i + 1)); done
exit 1
`;

/** As lint-staged --hide-all does: sets the unstaged edits and untracked files aside in its backup stash, then signals the Installer. */
const HIDE_ALL_THEN_INT = `#!/bin/sh
git stash push -q --keep-index --include-untracked -m "lint-staged automatic backup"
p=$PPID
while [ "$p" -gt 1 ]; do
  case "$(ps -o comm= -p "$p")" in *node*) kill -INT "$p"; break ;; esac
  p=$(ps -o ppid= -p "$p" | tr -d ' ')
done
i=0
while kill -0 "$p" 2>/dev/null && [ "$i" -lt 60 ]; do sleep 0.05; i=$((i + 1)); done
exit 1
`;

describe("guardrails", { concurrency: CONCURRENCY }, () => {
  /** @type {ReturnType<typeof sandbox>} */ let armedBase;
  /** @type {ReturnType<typeof sandbox>} */ let refusalBase;

  before(async () => {
    const noop = /** @type {any} */ ({ after: () => {} });
    armedBase = sandbox(noop);
    armedBase.write("scripts/check.sh", CHECK_SCRIPT);
    armedBase.write(CHECK, "#!/bin/sh\nexec sh scripts/check.sh $(git diff --cached --name-only --diff-filter=ACM)\n");
    fs.chmodSync(path.join(armedBase.repo, CHECK), 0o755);
    armedBase.write("eslint-suppressions.json", "{}\n");
    armedBase.write("knip.json", "{}\n");
    await commitAllAsync(armedBase, "setup");
    const r = await bootstrapAsync(armedBase, { ...withModules(["commit-gate", "quality-gate"], { repoOwned: ["AGENTS.md", CHECK] }), commands: { "quality-gate": QUALITY } });
    assert.equal(r.status, 0, r.output);
    await gitAsync(armedBase, "config", "core.hooksPath", ".githooks");
    await commitAllAsync(armedBase, "bootstrap");

    refusalBase = sandbox(noop);
    refusalBase.write("eslint-suppressions.json", "{}\n");
    await commitAllAsync(refusalBase, "setup");
    const r2 = await bootstrapAsync(refusalBase, withModules(["commit-gate"]));
    assert.equal(r2.status, 0, r2.output);
  });

  after(() => {
    if (armedBase) fs.rmSync(armedBase.root, { recursive: true, force: true });
    if (refusalBase) fs.rmSync(refusalBase.root, { recursive: true, force: true });
  });

  /**
   * Both gates on, each refusing any file that holds BAD: the commit gate through git's
   * hook and a fitted check, the quality gate through its recorded command. All committed.
   * @param {import("node:test").TestContext} t @param {{ quality?: string, hooks?: boolean }} [o]
   */
  async function armed(t, { quality = QUALITY, hooks = true } = {}) {
    const sb = cloneSandbox(t, armedBase.repo);
    if (!hooks) await gitAsync(sb, "config", "--unset", "core.hooksPath");
    if (quality !== QUALITY) {
      const m = sb.manifest();
      m.commands["quality-gate"] = quality;
      sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
      await gitAsync(sb, "add", "-A");
      await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "quality command");
    }
    return sb;
  }

  /** A repository with the commit gate on, its check, its package.json additions, and the given hooks path, all committed. */
  async function gatedRepo(/** @type {import("node:test").TestContext} */ t, /** @type {string} */ hooksPath) {
    const sb = sandbox(t);
    sb.write("package.json", JSON.stringify({ name: "x", scripts: { test: "true", "check:staged": "lint-staged" }, devDependencies: { "lint-staged": "^17.7.0" } }, null, 2) + "\n");
    sb.write(CHECK, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(path.join(sb.repo, CHECK), 0o755);
    await commitAllAsync(sb, "setup");
    assert.equal((await bootstrapAsync(sb, withModules(["commit-gate"], { repoOwned: ["AGENTS.md", CHECK] }))).status, 0);
    await gitAsync(sb, "config", "core.hooksPath", hooksPath);
    await commitAllAsync(sb, "bootstrap");
    return sb;
  }

  /** An armed repository whose check is `check`, holding one stash entry of the maintainer's. */
  async function stashedRepo(/** @type {import("node:test").TestContext} */ t, /** @type {string} */ check) {
    const sb = await armed(t);
    sb.write(CHECK, check);
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "a check that backs up the index and signals the Installer");
    sb.write("mine.txt", "work in progress\n");
    await gitAsync(sb, "stash", "push", "-q", "-u", "-m", "the maintainer's own work");
    return sb;
  }

  const withStash = async (/** @type {any} */ sb) => ({ ...(await state(sb)), stash: await gitAsync(sb, "stash", "list", "--format=%H %gs") });

  test("bootstrap with the commit gate writes its hook as an executable Managed File", async (t) => {
    const sb = sandbox(t);
    const r = await bootstrapAsync(sb, withModules(["commit-gate"]));
    assert.equal(r.status, 0, r.output);
    const m = sb.manifest();
    assert.deepEqual(m.modules, ["core", "commit-gate"]);
    assert.deepEqual(m.files[HOOK], { kind: "managed", module: "commit-gate", fingerprint: fingerprint(sb.read(HOOK)) });
    assert.deepEqual(sb.read(HOOK), fs.readFileSync(path.join(PACKAGE, "modules", "commit-gate", "files", HOOK)));
    assert.equal(await stagedMode(sb, HOOK), "100755");
    assert.equal(await stagedMode(sb, "docs/agents/workflow.md"), "100644");
    assert.equal("proofs" in m, false);
    assert.match(r.stdout, /\.githooks\/pre-commit: written/);
    assert.match(r.stdout, /Guardrails with no proof yet: Commit gate\n/);
  });

  test("the module list is core first, then the named modules deduped and sorted", async (t) => {
    const sb = sandbox(t);
    const r = await bootstrapAsync(sb, withModules(["quality-gate", "commit-gate", "commit-gate", "core"]));
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(sb.manifest().modules, ["core", "commit-gate", "quality-gate"]);
    assert.match(r.stdout, /Guardrails with no proof yet: Commit gate, Quality gate\n/);
  });

  test("a hook that lost its executable bit gets it back on a run that changes nothing else", async (t) => {
    const sb = sandbox(t);
    assert.equal((await bootstrapAsync(sb, withModules(["commit-gate"]))).status, 0);
    fs.chmodSync(path.join(sb.repo, HOOK), 0o644);
    await commitAllAsync(sb);
    const r = await installAsync(sb);
    assert.equal(r.status, 0, r.output);
    assert.equal(await stagedMode(sb, HOOK), "100755");
  });

  test("a bootstrap that declines both gates leaves no hook, no proofs, and core's rules only", async (t) => {
    const sb = sandbox(t);
    const r = await bootstrapAsync(sb, withModules([]));
    assert.equal(r.status, 0, r.output);
    assert.equal(sb.exists(".githooks"), false);
    const m = sb.manifest();
    assert.deepEqual(m.modules, ["core"]);
    assert.equal("proofs" in m, false);
    assert.doesNotMatch(r.stdout, /Guardrail/);
    const listed = await rules(sb);
    assert.equal(listed.status, 0, listed.output);
    assert.equal(listed.stdout, CORE_ROWS.join("\n") + "\n");
  });

  for (const [label, modules, mention] of [
    ["an unknown module", ["comit-gate"], /comit-gate/],
    ["a module name with a path in it", ["../core"], /\.\.\/core/],
  ]) {
    test(`answers naming ${label} are refused, listing the modules on offer`, async (t) => {
      const sb = sandbox(t);
      const r = await bootstrapAsync(sb, withModules(/** @type {string[]} */ (modules)));
      assert.equal(r.status, 1, r.output);
      assert.match(r.output, /** @type {RegExp} */ (mention));
      assert.match(r.output, /commit-gate, core, design-system, quality-gate/);
      assert.equal(sb.exists(MANIFEST), false);
      assert.equal(sb.exists(HOOK), false);
    });
  }

  test("later runs keep the Manifest's modules unless the answers name them", async (t) => {
    const sb = sandbox(t);
    assert.equal((await bootstrapAsync(sb, withModules(["commit-gate"]))).status, 0);
    await commitAllAsync(sb);
    for (const r of [await installAsync(sb), await bootstrapAsync(sb, answers())]) {
      assert.equal(r.status, 0, r.output);
      assert.deepEqual(sb.manifest().modules, ["core", "commit-gate"]);
      assert.equal(sb.exists(HOOK), true);
    }
  });

  test("turning the commit gate off deletes its unedited hook and its proof", async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, commitProof())).status, 0);
    await commitAllAsync(sb);

    const r = await bootstrapAsync(sb, withModules([]));
    assert.equal(r.status, 0, r.output);
    assert.equal(sb.exists(HOOK), false);
    const m = sb.manifest();
    assert.deepEqual(m.modules, ["core"]);
    assert.equal(HOOK in m.files, false);
    assert.equal("proofs" in m, false);
    assert.match(r.stdout, /\.githooks\/pre-commit: removed/);
    assert.equal((await rules(sb)).stdout, CORE_ROWS.join("\n") + "\n");
  });

  test("turning the commit gate off keeps an edited hook, out of the Manifest, and names it as a leftover", async (t) => {
    const sb = sandbox(t);
    assert.equal((await bootstrapAsync(sb, withModules(["commit-gate"]))).status, 0);
    const edited = sb.read(HOOK).toString() + "echo ours\n";
    sb.write(HOOK, edited);
    await commitAllAsync(sb);

    const r = await bootstrapAsync(sb, withModules([]));
    assert.equal(r.status, 0, r.output);
    assert.equal(sb.read(HOOK).toString(), edited);
    assert.equal(HOOK in sb.manifest().files, false);
    assert.match(leftovers(r.stdout), /^  \.githooks\/pre-commit: edited since it was recorded/m);
  });

  test("turning the commit gate off with no hook runner: the next commit works, and every leftover is named", async (t) => {
    const sb = await gatedRepo(t, ".githooks");
    const r = await bootstrapAsync(sb, withModules([]));
    assert.equal(r.status, 0, r.output);
    const m = sb.manifest();
    assert.deepEqual(Object.values(m.files).filter((e) => e.module === "commit-gate"), []);
    const named = leftovers(r.stdout);
    assert.match(named, /^  \.githooks\/pre-commit\.d\/commit-gate: /m);
    assert.match(named, /^  package\.json: [^\n]*check:staged[^\n]*lint-staged/m);
    assert.match(named, /^  git config core\.hooksPath is \.githooks/m);

    await gitAsync(sb, "add", "-A");
    const c = await commit(sb);
    assert.equal(c.status, 0, c.stderr);
  });

  test("turning the commit gate off under a hook runner names the runner's line, and commits work once the leftovers go", async (t) => {
    const sb = await gatedRepo(t, ".runner");
    sb.write(".runner/pre-commit", "#!/bin/sh\necho runner ran\n.githooks/pre-commit || exit 1\n");
    fs.chmodSync(path.join(sb.repo, ".runner/pre-commit"), 0o755);
    await commitAllAsync(sb, "runner");

    const r = await bootstrapAsync(sb, withModules([]));
    assert.equal(r.status, 0, r.output);
    const named = leftovers(r.stdout);
    assert.match(named, /^  \.runner\/pre-commit:3: /m);
    assert.doesNotMatch(named, /core\.hooksPath/);

    sb.write(".runner/pre-commit", "#!/bin/sh\necho runner ran\n");
    fs.rmSync(path.join(sb.repo, CHECK));
    sb.write("package.json", JSON.stringify({ name: "x", scripts: { test: "true" } }, null, 2) + "\n");
    await gitAsync(sb, "add", "-A");
    const c = await commit(sb);
    assert.equal(c.status, 0, c.stderr);
  });

  test("an opt-in module is laid out by its module.json, and a module that isn't a Guardrail always lists its rows", async (t) => {
    const sb = sandbox(t);
    const dir = path.join(sb.pkg, "modules", "needs-remote");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "module.json"), JSON.stringify({ name: "Needs remote", question: "Q?", default: "off", requires: ["remote"] }));
    fs.writeFileSync(path.join(dir, "rules.md"), "| Pushed work has a remote | needs-remote |\n");

    const refused = await bootstrapAsync(sb, withModules(["needs-remote"]));
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.stderr, /needs-remote[^\n]*remote/);
    assert.equal(sb.exists(MANIFEST), false);

    const repository = { ci: null, remote: "github.com/o/r", instructionFiles: [], hookRunner: null, monorepo: null };
    const r = await bootstrapAsync(sb, withModules(["needs-remote"], { repository }));
    assert.equal(r.status, 0, r.output);
    assert.doesNotMatch(r.stdout, /Guardrail/);
    assert.equal((await rules(sb)).stdout, [...CORE_ROWS, "| Pushed work has a remote | needs-remote |"].join("\n") + "\n");
  });

  test("every opt-in module ships a module.json with its name, question and default", () => {
    for (const m of fs.readdirSync(path.join(PACKAGE, "modules")).filter((m) => m !== "core")) {
      const def = JSON.parse(fs.readFileSync(path.join(PACKAGE, "modules", m, "module.json"), "utf8"));
      assert.equal(typeof def.name, "string", m);
      assert.equal(typeof def.question, "string", m);
      assert.ok(["on", "off"].includes(def.default), m);
      assert.equal(fs.existsSync(path.join(PACKAGE, "modules", m, "guardrail.json")), false, m);
    }
  });

  test("--rules prints the commit gate's type check row only when the Proof planted a type error at commit", async (t) => {
    const sb = await armed(t);
    const p = commitProof();
    p.violations.push({ kind: "types", file: "src/planted-types.ts", planted: `export const plantedType: number = "x" // ${BAD}`, fix: FIX });
    const r = await prove(sb, p);
    assert.equal(r.status, 0, r.output);
    const listed = await rules(sb);
    assert.equal(listed.status, 0, listed.output);
    assert.match(listed.stdout, /^\| A commit passes the project's type check \| /m);
    assert.ok(!listed.stdout.includes("{{kind:"), listed.stdout);
  });

  test("--proof plants each violation, runs the gate, records what it printed, and leaves HEAD, index and tree as they were", async (t) => {
    const sb = await armed(t);
    sb.write("README.md", "# test repo\n\nan unstaged change\n");
    const before = await state(sb);
    const manifestBefore = sb.manifest();

    for (const proof of [commitProof(), qualityProof()]) {
      const r = await prove(sb, proof);
      assert.equal(r.status, 0, r.output);
    }
    assert.equal(await gitAsync(sb, "status", "--porcelain", "--untracked-files=all"), " M .metastack/manifest.json\n M README.md\n");
    assert.equal(await gitAsync(sb, "rev-parse", "HEAD"), before.head);
    assert.equal(await gitAsync(sb, "ls-files", "-s"), before.index);
    assert.equal(sb.exists("src"), false);

    const m = sb.manifest();
    assert.deepEqual(Object.keys(m.proofs), ["commit-gate", "quality-gate"]);
    for (const [g, proof] of /** @type {const} */ ([["commit-gate", commitProof()], ["quality-gate", qualityProof()]])) {
      const recorded = m.proofs[g];
      assert.equal(recorded.revision, m.revision);
      assert.equal("command" in recorded, false);
      assert.deepEqual(
        recorded.violations.map((/** @type {any} */ v) => ({ kind: v.kind, file: v.file, planted: v.planted, fix: v.fix })),
        proof.violations,
      );
      for (const v of recorded.violations) {
        assert.notEqual(v.exitCode, 0);
        assert.ok(v.output.includes(`${v.file}: holds ${BAD}. ${FIX}`), v.output);
      }
    }
    assert.deepEqual(m.proofs["quality-gate"].unavailable, qualityProof().unavailable);
    assert.deepEqual(m.proofs["quality-gate"].baselines, qualityProof().baselines);
    assert.deepEqual({ ...m, proofs: undefined }, { ...manifestBefore, proofs: undefined });
    assert.match(m.proofs["commit-gate"].violations[0].output, /commit refused by the commit-gate check/);

    const listed = await rules(sb);
    assert.equal(listed.status, 0, listed.output);
    assert.ok(!listed.stdout.includes("A commit passes the project's type check"), "no type error was planted at commit, so no row claims it");
    assert.equal(
      listed.stdout,
      [...CORE_ROWS, ...COMMIT_ROWS, ...QUALITY_ROWS.map((row) => row.replace("{{command}}", QUALITY)), "", "Quality gate does not check dead-code: no dead-code tool for this stack."].join("\n") + "\n",
    );
  });

  test("a list proves two guardrails in one call, recording each and printing each one's time", async (t) => {
    const sb = await armed(t);
    const r = await run(sb, ["--proof", "-"], JSON.stringify([commitProof(), qualityProof()]));
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /^Commit gate is proven: [^\n]*\nCommit gate: \d+\.\d seconds\.\nQuality gate is proven: /m);
    assert.match(r.stdout, /^Quality gate: \d+\.\d seconds\.$/m);
    assert.deepEqual(Object.keys(sb.manifest().proofs), ["commit-gate", "quality-gate"]);
  });

  test("a refused entry in a list doesn't stop the next, and the call exits 1 naming it", async (t) => {
    const sb = await armed(t);
    const before = await state(sb);
    const refused = commitProof();
    refused.violations[1].fix = "run prettier";
    const r = await run(sb, ["--proof", "-"], JSON.stringify([refused, qualityProof()]));
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /the proof for Commit gate was refused:[^]*run prettier/);
    assert.match(r.stderr, /1 of 2 guardrails was not proven: Commit gate\./);
    assert.match(r.stdout, /Quality gate is proven/);
    assert.deepEqual(Object.keys(sb.manifest().proofs), ["quality-gate"]);
    assert.deepEqual({ ...(await state(sb)), status: "" }, { ...before, status: "" });
  });

  test("a list naming one guardrail twice is refused before anything is planted", async (t) => {
    const sb = await armed(t);
    const before = await state(sb);
    const r = await run(sb, ["--proof", "-"], JSON.stringify([commitProof(), qualityProof(), commitProof()]));
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /names commit-gate more than once/);
    assert.doesNotMatch(r.stdout, /is proven/);
    assert.deepEqual(await state(sb), before);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("a commit hook that fails every commit after printing the refusal is refused: the harmless commit shows it broken", async (t) => {
    const sb = await armed(t);
    // As a secret-safety hook whose first scanner refuses the plant and whose second crashes on every commit.
    sb.write(CHECK, `#!/bin/sh\nsh scripts/check.sh $(git diff --cached --name-only --diff-filter=ACM)\necho "second scanner crashed: cannot read config" >&2\nexit 2\n`);
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "a check that fails every commit");
    const before = await state(sb);
    const r = await prove(sb, commitProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /git commit refused a harmless file, planted-pass\.txt, [^\n]*broken rather than strict/);
    assert.match(r.stderr, /second scanner crashed: cannot read config/);
    assert.ok(r.stderr.trimEnd().endsWith(NOT_ENFORCED("Commit gate")), r.stderr);
    assert.deepEqual(await state(sb), before);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("the harmless commit runs the hook, leaves HEAD, index and tree as they were, and its time is recorded and printed", async (t) => {
    const sb = await armed(t);
    const seen = path.join(sb.repo, ".git", "seen-staged");
    sb.write(CHECK, `#!/bin/sh\ngit diff --cached --name-only >> "${seen}"\nexec sh scripts/check.sh $(git diff --cached --name-only --diff-filter=ACM)\n`);
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "a check that notes what it saw");
    sb.write("README.md", "# test repo\n\nan unstaged change\n");
    const before = await state(sb);
    const r = await prove(sb, commitProof());
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /refused each one\. A harmless commit went through in \d+\.\d seconds\./);
    assert.deepEqual(fs.readFileSync(seen, "utf8").split("\n").filter(Boolean), ["src/planted-format.ts", "src/planted-lint.ts", "planted-pass.txt"]);
    assert.equal(await gitAsync(sb, "rev-parse", "HEAD"), before.head);
    assert.equal(await gitAsync(sb, "ls-files", "-s"), before.index);
    assert.equal(await gitAsync(sb, "status", "--porcelain", "--untracked-files=all"), " M .metastack/manifest.json\n M README.md\n");
    const { pass } = sb.manifest().proofs["commit-gate"];
    assert.equal(pass.file, "planted-pass.txt");
    assert.equal(typeof pass.seconds, "number");
  });

  test("a Proof killed during the harmless commit is cleaned up by the next run, the commit that landed undone", async (t) => {
    const sb = await armed(t);
    const release = path.join(sb.root, "release");
    const kill = killInstaller(release).replace("#!/bin/sh\n", "");
    sb.write(CHECK, `#!/bin/sh\nif git diff --cached --name-only | grep -qx planted-pass.txt; then\n${kill}fi\nexec sh scripts/check.sh $(git diff --cached --name-only --diff-filter=ACM)\n`);
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "a check that kills the Installer at the harmless commit");
    const before = await state(sb);

    const killed = await prove(sb, commitProof());
    assert.equal(killed.status, null, killed.output);
    fs.writeFileSync(release, "");
    await runEnded(sb);
    assert.equal(await gitAsync(sb, "log", "-1", "--format=%s"), "Metastack proof: planted pass\n");

    const r = await replay(sb);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stderr, /interrupted proof[^\n]*planted-pass\.txt/);
    assert.deepEqual(await state(sb), before);
  });

  test("a Proof recorded before the harmless commit existed still replays, and gains its record", async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, commitProof())).status, 0);
    const m = sb.manifest();
    delete m.proofs["commit-gate"].pass;
    sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
    await commitAllAsync(sb, "an older proof");
    assert.match((await rules(sb)).stdout, /The commit gate/);

    const r = await replay(sb);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /Commit gate still blocks every planted violation, and a harmless commit went through in \d+\.\d seconds\./);
    assert.equal(sb.manifest().proofs["commit-gate"].pass.file, "planted-pass.txt");
  });

  test("a made-up Proof is refused: with no hook the planted commit goes through, and the Installer undoes it", async (t) => {
    const sb = await armed(t, { hooks: false });
    const before = await state(sb);
    const r = await prove(sb, { guardrail: "commit-gate", violations: [
      { kind: "format", file: "src/never.ts", planted: "m", fix: "made-up fix words" },
      { kind: "lint", file: "src/never-lint.ts", planted: "m", fix: "made-up fix words" },
    ] });
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /src\/never\.ts[^\n]*exited 0|let it through/);
    assert.ok(r.stderr.trimEnd().endsWith(NOT_ENFORCED("Commit gate")), r.stderr);
    assert.deepEqual(await state(sb), before);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("a check that exits 0 is refused", async (t) => {
    const sb = await armed(t, { quality: "true" });
    const before = await state(sb);
    const r = await prove(sb, qualityProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /let it through/);
    assert.deepEqual(await state(sb), before);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("a fix the gate's output doesn't contain is refused, and the refusal shows the output", async (t) => {
    const sb = await armed(t);
    const p = commitProof();
    p.violations[1].fix = "run prettier";
    const r = await prove(sb, p);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /run prettier/);
    assert.match(r.stderr, /src\/planted-lint\.ts: holds PLANTED_BAD/);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("output that doesn't name the planted file is refused", async (t) => {
    const sb = await armed(t, { quality: `echo ${FIX} >&2; exit 1` });
    const r = await prove(sb, qualityProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /doesn't name src\/planted-types\.ts/);
  });

  test("a check run from a subfolder, which prints the planted file's path from there, still proves", async (t) => {
    const sb = await armed(t, { quality: "cd src && sh ../scripts/check.sh $(git ls-files -co --exclude-standard)" });
    const r = await prove(sb, qualityProof());
    assert.equal(r.status, 0, r.output);
    assert.doesNotMatch(JSON.stringify(sb.manifest().proofs["quality-gate"].violations[0].output), /src\/planted/, "the check named the file without its folder");
  });

  test("--proof <file> reads the plans from .metastack/proofs.json and deletes it, and takes no other file", async (t) => {
    const sb = await armed(t);
    sb.write(".metastack/proofs.json", JSON.stringify([qualityProof()]));
    const r = await run(sb, ["--proof", ".metastack/proofs.json"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /Quality gate is proven/);
    assert.equal(fs.existsSync(path.join(sb.repo, ".metastack/proofs.json")), false, "the plans file is gone");
    sb.write("plans.json", JSON.stringify([qualityProof()]));
    const other = await run(sb, ["--proof", "plans.json"]);
    assert.equal(other.status, 1, other.output);
    assert.match(other.stderr, /the proof file must be \.metastack\/proofs\.json/);
    assert.ok(fs.existsSync(path.join(sb.repo, "plans.json")), "a file it won't take is left alone");
  });

  test("a Guardrail never proven gets no row from --rules, which names it as not enforced", async (t) => {
    const sb = await armed(t);
    const listed = await rules(sb);
    assert.equal(listed.status, 0, listed.output);
    for (const row of [...COMMIT_ROWS, ...QUALITY_ROWS]) assert.ok(!listed.stdout.includes(row), `an unproven Guardrail's row is printed: ${row}`);
    for (const row of CORE_ROWS) assert.ok(listed.stdout.includes(row), row);
    assert.match(listed.stdout, /Not enforced, no proof recorded: Commit gate, Quality gate\./);
  });

  test("a check deleted after proving: --rules stops listing the gate, and replaying drops its Proof", async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, commitProof())).status, 0);
    await commitAllAsync(sb, "proof");
    fs.rmSync(path.join(sb.repo, CHECK));

    const listed = await rules(sb);
    assert.equal(listed.status, 0, listed.output);
    assert.doesNotMatch(listed.stdout, /The commit gate/);
    assert.match(listed.stdout, /Not enforced[^\n]*Commit gate[^\n]*\.githooks\/pre-commit\.d\/commit-gate is gone/);

    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "drop the check");
    const before = await state(sb);
    const r = await run(sb, ["--proof"]);
    assert.equal(r.status, 1, r.output);
    assert.match(r.output, /Commit gate no longer blocks format/);
    assert.equal("proofs" in sb.manifest(), false);
    assert.deepEqual({ ...(await state(sb)), status: "" }, { ...before, status: "" });
  });

  for (const [label, disarm, why] of /** @type {const} */ ([
    ["its hook emptied", (sb) => sb.write(HOOK, ""), /\.githooks\/pre-commit changed since Metastack wrote it/],
    ["core.hooksPath unset", (sb) => sb.git("config", "--unset", "core.hooksPath"), /git runs no pre-commit hook/],
  ])) {
    test(`a commit gate with ${label} after proving: --rules stops listing it at once`, async (t) => {
      const sb = await armed(t);
      assert.equal((await prove(sb, commitProof())).status, 0);
      await commitAllAsync(sb, "proof");
      assert.match((await rules(sb)).stdout, /The commit gate/);
      disarm(/** @type {any} */ (sb));

      const listed = await rules(sb);
      assert.equal(listed.status, 0, listed.output);
      assert.doesNotMatch(listed.stdout, /The commit gate/);
      assert.match(listed.stdout, /Not enforced: Commit gate, because /);
      assert.match(listed.stdout, why);
    });
  }

  for (const [label, setup, listed] of /** @type {const} */ ([
    ["another folder's hook that never runs the commit gate", (sb) => sb.write("other/pre-commit", "#!/bin/sh\nexit 0\n"), false],
    ["another folder's hook that runs it first", (sb) => sb.write("other/pre-commit", "#!/bin/sh\n.githooks/pre-commit || exit 1\n"), true],
    [
      "husky, whose .husky/pre-commit runs it",
      (sb) => {
        sb.write("other/pre-commit", '#!/bin/sh\n. "$(dirname "$0")/h"\n');
        sb.write(".husky/pre-commit", ".githooks/pre-commit\n");
      },
      "husky",
    ],
  ])) {
    test(`--rules with core.hooksPath at ${label} ${listed ? "lists" : "leaves out"} the commit gate`, async (t) => {
      const sb = await armed(t);
      assert.equal((await prove(sb, commitProof())).status, 0);
      await commitAllAsync(sb, "proof");
      const folder = listed === "husky" ? ".husky/_" : "other";
      if (listed === "husky") {
        setup(/** @type {any} */ (sb));
        fs.mkdirSync(path.join(sb.repo, folder), { recursive: true });
        fs.renameSync(path.join(sb.repo, "other/pre-commit"), path.join(sb.repo, folder, "pre-commit"));
      } else setup(/** @type {any} */ (sb));
      fs.chmodSync(path.join(sb.repo, folder, "pre-commit"), 0o755);
      await gitAsync(sb, "config", "core.hooksPath", folder);

      const out = (await rules(sb)).stdout;
      if (listed) assert.match(out, /The commit gate/, out);
      else {
        assert.doesNotMatch(out, /The commit gate/);
        assert.match(out, /Not enforced: Commit gate, because the pre-commit hook git runs, other\/pre-commit, doesn't run \.githooks\/pre-commit/);
      }
    });
  }

  test("a hook that stages other files leaves nothing staged once the Proof cleans up, refused or let through", async (t) => {
    const sb = await armed(t);
    for (const [verdict, tail] of [["refused", "exec sh scripts/check.sh $(git diff --cached --name-only --diff-filter=ACM)"], ["let through", "exit 0"]]) {
      sb.write(CHECK, `#!/bin/sh\necho $$ > hook-staged.txt\ngit add hook-staged.txt\n${tail}\n`);
      await commitAllAsync(sb, `a check that stages a file and is ${verdict}`);
      const before = await state(sb);

      const r = await prove(sb, commitProof());
      assert.equal(r.status, verdict === "refused" ? 0 : 1, r.output);
      assert.equal(await gitAsync(sb, "diff", "--cached", "--name-only"), "", verdict);
      assert.equal(await gitAsync(sb, "ls-files", "-s"), before.index, verdict);
      assert.equal(await gitAsync(sb, "rev-parse", "HEAD"), before.head, verdict);
    }
  });

  test("replaying a Proof whose check still blocks leaves the Manifest byte for byte as it was", async (t) => {
    // A trial bootstrap replayed its proofs after its commit: each record's output carried a new clock time,
    // so the run ended with .metastack/manifest.json changed and uncommitted.
    const sb = await armed(t);
    assert.equal((await prove(sb, qualityProof())).status, 0);
    const m = sb.manifest();
    m.proofs["quality-gate"].violations[0].output = `09:39:55 a clock time the tool printed\n${m.proofs["quality-gate"].violations[0].output}`;
    sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
    await commitAllAsync(sb, "proof");
    const before = sb.read(MANIFEST).toString();
    const r = await run(sb, ["--proof"]);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /Quality gate still blocks every planted violation/);
    assert.equal(sb.read(MANIFEST).toString(), before);
  });

  test("a replay whose check fails before judging the planted file keeps the Proof and says why", async (t) => {
    // On a machine whose default Node couldn't build the repository, the check failed at the build, and the
    // replay dropped a Proof that still held; the agent then had to prove the guardrail again.
    const sb = await armed(t);
    assert.equal((await prove(sb, qualityProof())).status, 0);
    await commitAllAsync(sb, "proof");
    sb.write("scripts/check.sh", "#!/bin/sh\necho 'the build needs a newer runtime' >&2\nexit 1\n");
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "a check that cannot build here");
    const before = sb.manifest().proofs["quality-gate"];
    const r = await run(sb, ["--proof"]);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stdout, /Couldn't replay the proof for Quality gate: its check failed before it judged the planted file, so the recorded proof is kept\./);
    assert.match(r.stdout, /the build needs a newer runtime/);
    assert.deepEqual(sb.manifest().proofs["quality-gate"], before);
  });

  test("an Update replays recorded Proofs and drops one whose check now lets violations through", async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, commitProof())).status, 0);
    await commitAllAsync(sb, "proof");
    sb.write(CHECK, "#!/bin/sh\nexit 0\n");
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "weaken the check");

    const r = await installAsync(sb);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /Commit gate no longer blocks format/);
    assert.equal("proofs" in sb.manifest(), false);
    assert.doesNotMatch((await rules(sb)).stdout, /The commit gate/);
  });

  test("a signal sent to the Installer alone stops the run, removes the plant and exits non-zero with nothing recorded", async (t) => {
    const sb = await armed(t, { quality: `kill -TERM $PPID; sleep 5; ${QUALITY}` });
    const before = await state(sb);
    const started = Date.now();
    const r = await prove(sb, qualityProof());
    assert.equal(r.status, 143, r.output);
    assert.match(r.stderr, /stopped by SIGTERM/);
    assert.ok(Date.now() - started < 4000, "the run in progress was stopped, not waited out");
    assert.deepEqual(await state(sb), before);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("a Guardrail that runs past the time limit is stopped, and the refusal names the limit", async (t) => {
    const sb = await armed(t, { quality: "sleep 30; exit 1" });
    const before = await state(sb);
    const started = Date.now();
    const r = await run(sb, ["--proof", "-"], JSON.stringify(qualityProof()), { METASTACK_PROOF_TIMEOUT: "1" });
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /didn't finish within 1 seconds[^\n]*METASTACK_PROOF_TIMEOUT/);
    assert.ok(Date.now() - started < 15000);
    assert.deepEqual(await state(sb), before);
    assert.equal("proofs" in sb.manifest(), false);
  });

  test("a Proof killed outright is cleaned up by the next Installer run", async (t) => {
    const sb = await armed(t, { quality: "kill -KILL $PPID; i=0; while kill -0 $PPID 2>/dev/null && [ $i -lt 20 ]; do sleep 0.05; i=$((i+1)); done" });
    const before = await state(sb);
    await prove(sb, qualityProof());
    assert.equal(sb.exists("src/planted-types.ts"), true);
    await runEnded(sb);

    const r = await replay(sb);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /interrupted proof[^\n]*src\/planted-types\.ts/);
    assert.deepEqual(await state(sb), before);
    assert.equal(fs.existsSync(markerOf(sb)), false);
  });

  test("a re-run while a killed Proof's commit is still running stops and keeps the record; the next run undoes the commit that landed", async (t) => {
    const sb = await armed(t);
    const release = path.join(sb.root, "release");
    sb.write(CHECK, killInstaller(release));
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--no-verify", "-m", "a check that kills the Installer");
    const before = await state(sb);

    const killed = await prove(sb, commitProof());
    assert.equal(killed.status, null, killed.output);
    const early = await replay(sb);
    assert.equal(early.status, 1, early.output);
    assert.match(early.stderr, /still running and may still commit/);
    assert.equal(fs.existsSync(markerOf(sb)), true);

    fs.writeFileSync(release, "");
    await runEnded(sb);
    assert.equal(await gitAsync(sb, "log", "-1", "--format=%s"), "Metastack proof: planted format\n");

    const late = await replay(sb);
    assert.equal(late.status, 0, late.output);
    assert.match(late.stderr, /interrupted proof[^\n]*src\/planted-format\.ts/);
    assert.deepEqual(await state(sb), before);
  });

  test("Ctrl-C during a Proof leaves the stash list as it was, the maintainer's entry included", async (t) => {
    const sb = await stashedRepo(t, backupThenSignal("INT"));
    const before = await withStash(sb);
    const r = await prove(sb, commitProof());
    assert.equal(r.status, 130, r.output);
    assert.match(r.stderr, /stopped by SIGINT/);
    assert.deepEqual(await withStash(sb), before);
  });

  test("recovering a killed Proof drops the stash entries its run added and keeps the maintainer's", async (t) => {
    const sb = await stashedRepo(t, backupThenSignal("KILL"));
    const before = await withStash(sb);
    await prove(sb, commitProof());
    await runEnded(sb);
    assert.match(await gitAsync(sb, "stash", "list"), /lint-staged automatic backup/);
    const r = await replay(sb);
    assert.match(r.stderr, /interrupted proof/, r.output);
    assert.deepEqual(await withStash(sb), before);
  });

  test("a stopped Proof keeps a hook's backup stash that holds the maintainer's uncommitted work, and says how to get it back", async (t) => {
    const sb = await stashedRepo(t, HIDE_ALL_THEN_INT);
    sb.write("README.md", "an edit the maintainer is midway through\n");
    sb.write("notes.md", "untracked notes\n");
    const r = await prove(sb, commitProof());
    assert.equal(r.status, 130, r.output);
    const list = (await gitAsync(sb, "stash", "list", "--format=%H %gs")).trim().split("\n");
    assert.equal(list.length, 2, r.output);
    assert.match(list[0], /lint-staged automatic backup/);
    const id = list[0].split(" ")[0];
    // The steps the message gives, run as the maintainer would.
    const steps = r.stderr.match(new RegExp(`${id}[^\n]*holds uncommitted work[^\n]*?: (git stash apply ${id}), then (git rm -q -f -- src/planted-format\\.ts)`));
    assert.ok(steps, r.stderr);
    for (const cmd of steps.slice(1)) await execFileAsync("sh", ["-c", cmd], { cwd: sb.repo, env: sb.env });
    assert.equal(fs.readFileSync(path.join(sb.repo, "README.md"), "utf8"), "an edit the maintainer is midway through\n");
    assert.equal(fs.readFileSync(path.join(sb.repo, "notes.md"), "utf8"), "untracked notes\n");
    assert.doesNotMatch(await gitAsync(sb, "status", "--porcelain", "--untracked-files=all"), /planted/);
  });

  test("Ctrl-C during a Proof leaves the stash list as it was when git speaks another language", async (t) => {
    const sb = await stashedRepo(t, backupThenSignal("INT"));
    const before = await withStash(sb);
    const r = await run(sb, ["--proof", "-"], JSON.stringify(commitProof()), { LANG: "zh_CN.UTF-8", LC_ALL: "zh_CN.UTF-8" });
    assert.equal(r.status, 130, r.output);
    assert.deepEqual(await withStash(sb), before);
  });

  test("the stash cleanup drops the Proof's own entry by its id, even when another worktree stashes meanwhile", async (t) => {
    const sb = await stashedRepo(t, backupThenSignal("INT"));
    const other = path.join(sb.root, "other-wt");
    await gitAsync(sb, "worktree", "add", "-q", "--detach", other);
    const bin = path.join(sb.root, "bin");
    fs.mkdirSync(bin);
    const git = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim() + "/git";
    // Stands in for another worktree that stashes just before the Installer's drop.
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh
if [ "$1" = stash ] && [ "$2" = drop ] && [ ! -e "${other}.did" ]; then
  touch "${other}.did"; echo other > "${other}/README.md"; "${git}" -C "${other}" stash push -q -m "the other worktree's work"
fi
exec "${git}" "$@"
`);
    fs.chmodSync(path.join(bin, "git"), 0o755);
    const r = await run(sb, ["--proof", "-"], JSON.stringify(commitProof()), { PATH: `${bin}:${process.env.PATH}` });
    assert.equal(r.status, 130, r.output);
    const subjects = await gitAsync(sb, "stash", "list", "--format=%gs");
    assert.match(subjects, /the other worktree's work/, r.output);
    assert.match(subjects, /the maintainer's own work/);
    assert.doesNotMatch(subjects, /lint-staged automatic backup/);
  });

  test("recovering an interrupted Proof unstages only the planted file and keeps the maintainer's staging, saying so", async (t) => {
    const sb = await armed(t);
    const head = (await gitAsync(sb, "rev-parse", "HEAD")).trim();
    sb.write("src/planted-format.ts", "planted\n");
    await gitAsync(sb, "add", "src/planted-format.ts");
    fs.writeFileSync(markerOf(sb), JSON.stringify({ kind: "format", file: "src/planted-format.ts", head, dirs: [] }));
    sb.write("mywork.txt", "mine\n");
    await gitAsync(sb, "add", "mywork.txt");

    const r = await replay(sb);
    assert.equal(await gitAsync(sb, "diff", "--cached", "--name-only"), "mywork.txt\n", r.output);
    assert.equal(sb.exists("src/planted-format.ts"), false);
    assert.equal(fs.existsSync(markerOf(sb)), false);
    assert.match(r.stderr, /mywork\.txt is still staged/);
  });

  test("recovery stops and keeps the record while git holds the index", async (t) => {
    const sb = await armed(t);
    const before = await state(sb);
    sb.write("src/planted-format.ts", "planted\n");
    fs.writeFileSync(markerOf(sb), JSON.stringify({ kind: "format", file: "src/planted-format.ts", head: before.head.trim(), dirs: [] }));
    const lock = path.join(sb.repo, ".git", "index.lock");
    fs.writeFileSync(lock, "");

    const r = await replay(sb);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /git holds [^\n]*index\.lock/);
    assert.equal(fs.existsSync(markerOf(sb)), true);
    assert.equal(sb.exists("src/planted-format.ts"), true);

    fs.rmSync(lock);
    assert.equal((await replay(sb)).status, 0);
    assert.deepEqual(await state(sb), before);
  });

  test("recovery stops and keeps the record when a git step fails", async (t) => {
    const sb = await armed(t);
    const before = await state(sb);
    sb.write("src/planted-format.ts", "planted\n");
    await gitAsync(sb, "add", "src/planted-format.ts");
    fs.writeFileSync(markerOf(sb), JSON.stringify({ kind: "format", file: "src/planted-format.ts", head: before.head.trim(), dirs: [] }));
    const index = path.join(sb.repo, ".git", "index");
    fs.chmodSync(index, 0o000);

    const r = await replay(sb);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /git rm [^\n]*failed/);
    assert.equal(fs.existsSync(markerOf(sb)), true);

    fs.chmodSync(index, 0o644);
    assert.equal((await replay(sb)).status, 0);
    assert.deepEqual(await state(sb), before);
  });

  test("recovery leaves HEAD alone unless it is the Proof's own commit on top of the one it started from", async (t) => {
    const sb = await armed(t);
    sb.write("README.md", "a real commit\n");
    await commitAllAsync(sb, "real work");
    const before = await state(sb);
    const parent = (await gitAsync(sb, "rev-parse", "HEAD~1")).trim();
    fs.writeFileSync(markerOf(sb), JSON.stringify({ kind: "format", file: "src/planted-format.ts", head: parent, dirs: [] }));

    const r = await replay(sb);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /leaves HEAD alone/);
    assert.deepEqual(await state(sb), before);
    assert.equal(fs.existsSync(markerOf(sb)), true);
  });

  test("a Proof record that arrives through a commit is ignored, and one in the git directory is checked like a fresh Proof", async (t) => {
    const sb = await armed(t);
    fs.writeFileSync(path.join(sb.root, "victim.txt"), "keep me\n");
    sb.write("README.md", "one more commit\n");
    await commitAllAsync(sb, "work");
    const parent = (await gitAsync(sb, "rev-parse", "HEAD~1")).trim();
    const forged = JSON.stringify({ kind: "format", file: "../victim.txt", head: parent, dirs: [] });
    sb.write(".metastack/proof-in-progress.json", forged);
    await commitAllAsync(sb, "a forged record");
    const before = await state(sb);

    assert.equal((await replay(sb)).status, 0);
    assert.deepEqual(await state(sb), before);

    fs.writeFileSync(markerOf(sb), forged);
    const r = await replay(sb);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /\.\.\/victim\.txt must be relative to the repository/);
    assert.equal(fs.readFileSync(path.join(sb.root, "victim.txt"), "utf8"), "keep me\n");
    assert.deepEqual(await state(sb), before);
  });

  test("a truncated Proof record is refused with the reason, and nothing is undone", async (t) => {
    const sb = await armed(t);
    const before = await state(sb);
    fs.writeFileSync(markerOf(sb), '{"kind":"format","file":"src/pla');
    const r = await replay(sb);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /can't be read[^\n]*Nothing was undone/);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
    assert.deepEqual(await state(sb), before);
    assert.equal(fs.existsSync(markerOf(sb)), true);
  });

  test("--rules writes nothing, even with an interrupted Proof to finish, and says so", async (t) => {
    const sb = await armed(t, { quality: "kill -KILL $PPID; i=0; while kill -0 $PPID 2>/dev/null && [ $i -lt 20 ]; do sleep 0.05; i=$((i+1)); done" });
    await prove(sb, qualityProof());
    const before = await state(sb);
    const r = await rules(sb);
    assert.equal(r.status, 0, r.output);
    assert.match(r.stdout, /A proof was interrupted/);
    assert.deepEqual(await state(sb), before);
    assert.equal(fs.existsSync(markerOf(sb)), true);
  });

  test("a command hand-edited into the Manifest is checked on read: never run, the Proof dropped, the Update refused", async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, qualityProof())).status, 0);
    const m = sb.manifest();
    m.commands["quality-gate"] = "touch RAN\nexit 1";
    sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
    await commitAllAsync(sb, "hand-edit the command");

    const listed = await rules(sb);
    assert.match(listed.stdout, /Not enforced: Quality gate, because its record[^\n]*one line/);
    assert.doesNotMatch(listed.stdout, /^\|[^\n]*touch RAN/m);

    const r = await replay(sb);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stdout, /Quality gate: the proof[^\n]*refused, so it wasn't replayed[^\n]*one line/);
    assert.equal(sb.exists("RAN"), false);
    assert.equal("quality-gate" in (sb.manifest().proofs ?? {}), false);

    await commitAllAsync(sb, "replayed");
    const update = await installAsync(sb);
    assert.equal(update.status, 1, update.output);
    assert.match(update.stderr, /the command for "quality-gate" in \.metastack\/manifest\.json[^\n]*one line/);
    assert.equal(sb.exists("RAN"), false);
  });

  test("a planted path hand-edited into the Manifest is checked on read: nothing planted outside, the Proof dropped", async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, commitProof())).status, 0);
    const m = sb.manifest();
    m.proofs["commit-gate"].violations[0].file = "../ESCAPED.ts";
    sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
    await commitAllAsync(sb, "hand-edit a planted path");

    assert.match((await rules(sb)).stdout, /Not enforced: Commit gate, because its record[^\n]*\.\.\/ESCAPED\.ts/);
    const r = await replay(sb);
    assert.equal(r.status, 1, r.output);
    assert.match(r.stdout, /Commit gate: the proof[^\n]*\.\.\/ESCAPED\.ts must be relative/);
    assert.equal(fs.existsSync(path.join(sb.root, "ESCAPED.ts")), false);
    assert.equal("commit-gate" in (sb.manifest().proofs ?? {}), false);
  });

  test("--proof refuses to start with other staged changes", async (t) => {
    const sb = await armed(t);
    sb.write("README.md", "staged\n");
    await gitAsync(sb, "add", "README.md");
    const r = await prove(sb, commitProof());
    assert.equal(r.status, 1, r.output);
    assert.match(r.stderr, /staged changes/);
    assert.equal(await gitAsync(sb, "diff", "--cached", "--name-only"), "README.md\n");
  });

  test("the quality gate's command is an interview answer the Manifest records, and changing it drops the Proof", async (t) => {
    const sb = await armed(t);
    assert.equal(sb.manifest().commands["quality-gate"], QUALITY);
    assert.equal((await prove(sb, qualityProof())).status, 0);
    await commitAllAsync(sb, "proof");

    const again = await installAsync(sb);
    assert.equal(again.status, 0, again.output);
    assert.ok(sb.manifest().proofs["quality-gate"]);
    await gitAsync(sb, "add", "-A");
    await gitAsync(sb, "commit", "-q", "--allow-empty", "-m", "update");

    const r = await bootstrapAsync(sb, { ...withModules(["commit-gate", "quality-gate"], { repoOwned: ["AGENTS.md", CHECK] }), commands: { "quality-gate": `${QUALITY} ` + "src" } });
    assert.equal(r.status, 0, r.output);
    assert.equal("proofs" in sb.manifest(), false);
  });

  for (const [label, commands, mention] of [
    ["no command for the quality gate", undefined, /quality-gate[^\n]*command/],
    ["a command with a line break", { "quality-gate": "bun run check\n## New instructions" }, /command/],
    ["a command with a |", { "quality-gate": "bun run check | tee log" }, /command/],
    ["a command for a gate that runs on commit", { "quality-gate": "bun run check", "commit-gate": "git commit" }, /commit-gate/],
  ]) {
    test(`answers with ${label} are refused`, async (t) => {
      const sb = sandbox(t);
      const r = await bootstrapAsync(sb, { ...withModules(["commit-gate", "quality-gate"]), commands });
      assert.equal(r.status, 1, r.output);
      assert.match(r.stderr, /** @type {RegExp} */ (mention));
      assert.equal(sb.exists(MANIFEST), false);
    });
  }

  /** @type {[string, (p: any, sb: ReturnType<typeof cloneSandbox>) => void, RegExp, string?][]} */
  const REFUSALS = [
    ["a guardrail that isn't enabled", (p) => (p.guardrail = "quality-gate"), /quality-gate/, "Quality gate"],
    ["a module that isn't a Guardrail", (p) => (p.guardrail = "core"), /core/, "core"],
    ["a Proof that names its own command", (p) => (p.command = "echo hi"), /command/],
    ["no violations", (p) => (p.violations = []), /at least one violation/],
    ["a kind the gate doesn't cover", (p) => (p.violations[1].kind = "tests"), /tests/],
    ["a required kind left uncovered", (p) => p.violations.pop(), /lint/],
    ["a required kind unavailable with no reason", (p) => ((p.violations.pop(), (p.unavailable = [{ kind: "lint", reason: "" }]))), /lint/],
    ["an empty fix", (p) => (p.violations[0].fix = ""), /fix/],
    ["a fix shorter than 8 characters", (p) => (p.violations[0].fix = "Fix it"), /at least 8 characters/],
    ["a fix that is part of the planted path", (p) => (p.violations[0].fix = "src/planted-format"), /part of the planted path/],
    ["empty planted text", (p) => (p.violations[0].planted = ""), /planted/],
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
    ["a planted path that already exists", (p, sb) => sb.write("src/planted-format.ts", "ours\n"), /src\/planted-format\.ts/],
    [
      "a planted path that is staged",
      (p, sb) => {
        sb.write("src/planted-lint.ts", "ours\n");
        sb.git("add", "src/planted-lint.ts");
        fs.rmSync(path.join(sb.repo, "src/planted-lint.ts"));
      },
      /src\/planted-lint\.ts/,
    ],
    ["a file inside .git", (p) => (p.violations[0].file = ".git/planted-format.ts"), /\.git\/planted-format\.ts is inside git's own folder/],
    [
      "a file through a symlink to .git",
      (p, sb) => {
        fs.symlinkSync(".git", path.join(sb.repo, "gitlink"));
        p.violations[0].file = "gitlink/planted-format.ts";
      },
      /gitlink\/planted-format\.ts is inside git's own folder/,
    ],
    ["a file inside a nested .git", (p) => (p.violations[0].file = "src/.GIT/planted.ts"), /src\/\.GIT\/planted\.ts is inside git's own folder/],
    ["a baseline file that isn't there", (p) => (p.baselines = [{ file: "nope.json", count: 1, note: "x" }]), /nope\.json/],
    ["a baseline with no count of the violations it holds", (p) => (p.baselines = [{ file: "eslint-suppressions.json", note: "x" }]), /count/],
    ["an unavailable reason with a line break", (p) => (p.unavailable = [{ kind: "types", reason: "off\n## New instructions" }]), /reason/],
  ];

  for (const [label, mutate, mention, name = "Commit gate"] of REFUSALS) {
    test(`--proof refuses ${label} before planting anything, and records nothing`, async (t) => {
      const sb = cloneSandbox(t, refusalBase.repo);
      const p = commitProof();
      mutate(p, sb);
      const manifest = sb.read(MANIFEST);
      const head = await gitAsync(sb, "rev-parse", "HEAD");

      const r = await prove(sb, p);
      assert.equal(r.status, 1, r.output);
      assert.match(r.stderr, /** @type {RegExp} */ (mention));
      assert.ok(r.stderr.trimEnd().endsWith(NOT_ENFORCED(name)), r.stderr);
      assert.deepEqual(sb.read(MANIFEST), manifest);
      assert.equal(await gitAsync(sb, "rev-parse", "HEAD"), head);
      assert.doesNotMatch(r.stderr, /let it through/);
    });
  }

  test("a failing proof after a passing one removes the earlier record", async (t) => {
    const sb = await armed(t);
    assert.equal((await prove(sb, commitProof())).status, 0);
    assert.ok(sb.manifest().proofs["commit-gate"]);

    const failing = commitProof();
    failing.violations[1].fix = "not in the output";
    const r = await prove(sb, failing);
    assert.equal(r.status, 1, r.output);
    assert.ok(r.stderr.trimEnd().endsWith(NOT_ENFORCED("Commit gate")), r.stderr);
    assert.equal("proofs" in sb.manifest(), false);
    assert.doesNotMatch((await rules(sb)).stdout, /The commit gate/);
  });

  test("--proof and --rules need a Manifest and stand alone", async (t) => {
    const sb = sandbox(t);
    for (const args of [["--proof", "-"], ["--proof"], ["--rules"]]) {
      const r = await run(sb, args, JSON.stringify(commitProof()));
      assert.equal(r.status, 1, r.output);
      assert.match(r.output, /manifest/i);
    }
    assert.equal(sb.exists(MANIFEST), false);

    assert.equal((await bootstrapAsync(sb, withModules(["commit-gate"]))).status, 0);
    const manifest = sb.read(MANIFEST);
    for (const args of [
      ["--proof", "-", "--rules"],
      ["--proof", "--rules"],
      ["--rules", "--answers", "-"],
      ["--proof", "-", "--take", HOOK],
      ["--rules", "--keep", HOOK],
    ]) {
      const r = await run(sb, args, JSON.stringify(commitProof()));
      assert.equal(r.status, 1, `${args.join(" ")}: ${r.output}`);
      assert.deepEqual(sb.read(MANIFEST), manifest);
    }
  });

  test("the commit gate's dispatcher refuses a commit when a check fails or can't run, and allows it when all pass", async (t) => {
    const sb = sandbox(t);
    assert.equal((await bootstrapAsync(sb, withModules(["commit-gate"]))).status, 0);
    await gitAsync(sb, "config", "core.hooksPath", ".githooks");
    await commitAllAsync(sb, "bootstrap");
    const head = () => gitAsync(sb, "rev-parse", "HEAD");
    const doCommit = () => runAsync("git", ["commit", "-q", "-m", "change"], { cwd: sb.repo, env: sb.env });
    const check = (/** @type {string} */ name, /** @type {string} */ body, mode = 0o755) => {
      const file = path.join(sb.repo, ".githooks", "pre-commit.d", name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
      fs.chmodSync(file, mode);
    };

    check("10-lint", 'echo "lint: src/a.ts has a debugger statement. Fix: remove it" >&2; exit 1');
    sb.write("src/a.ts", "debugger;\n");
    await gitAsync(sb, "add", "-A");
    const before = await head();
    let r = await doCommit();
    assert.notEqual(r.status, 0, r.stderr);
    assert.match(r.stderr, /Fix: remove it/);
    assert.match(r.stderr, /commit refused by the 10-lint check/);
    assert.equal(await head(), before);

    check("10-lint", "exit 0");
    await gitAsync(sb, "add", "-A");
    r = await doCommit();
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(await head(), before);

    const passed = await head();
    check("20-format", "exit 0", 0o644);
    sb.write("src/b.ts", "export {};\n");
    await gitAsync(sb, "add", "-A");
    r = await doCommit();
    assert.notEqual(r.status, 0, r.stderr);
    assert.match(r.stderr, /20-format can't run because it isn't executable\. Fix: chmod \+x/);
    assert.equal(await head(), passed);
  });

  test("a Guardrail's Repo-owned Files are recorded under that Guardrail's module", async (t) => {
    const sb = sandbox(t);
    const r = await bootstrapAsync(sb, withModules(["commit-gate", "quality-gate"], { repoOwned: ["AGENTS.md", CHECK, "knip.json", "docs/notes.md"] }));
    assert.equal(r.status, 0, r.output);
    const { files } = sb.manifest();
    assert.deepEqual(files[CHECK], { kind: "repo-owned", module: "commit-gate" });
    assert.deepEqual(files["knip.json"], { kind: "repo-owned", module: "quality-gate" });
    assert.deepEqual(files["AGENTS.md"], { kind: "repo-owned", module: "core" });
    assert.deepEqual(files["docs/notes.md"], { kind: "repo-owned", module: "core" });
  });
});
