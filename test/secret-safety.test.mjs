// The secret-safety Guardrail through the real Installer: its commit check in the
// Manifest beside the commit gate's, the trait that offers it, and the rule its
// setup guide gives agents. With METASTACK_TESTED_ENV=1 it also runs the starter
// check with the real tools.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { MANIFEST, PACKAGE, answers, sandbox, wireMachine } from "./helpers.mjs";
import { bunCacheDir, cloneRepoWithBun, runAsync, starterChecks } from "./tested-setup.mjs";

const MODULE = path.join(PACKAGE, "modules", "secret-safety");
/** The module's example check, as the answers carry it where the starters fit as they are. */
const CHECKS = starterChecks(["secret-safety"]);
const REPOSITORY = { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, envSecrets: [".env.example"] };

/** @param {string[]} modules @param {object} [repository] */
const withModules = (modules, repository = REPOSITORY) => ({ ...answers({ repository, checks: starterChecks(modules) }), modules });

test("secret safety alone records its own commit check and writes no hook into the repository", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["secret-safety"]));
  assert.equal(r.status, 0, r.output);
  assert.equal(sb.git("status", "--porcelain", "--untracked-files=all"), `?? ${MANIFEST}\n`);
  assert.deepEqual(sb.manifest().checks, CHECKS);
  assert.deepEqual(Object.keys(CHECKS), ["pre-commit"]);
  assert.match(r.stdout, /Guardrails with no proof yet: Secret safety\n/);
});

test("without its check in the answers, secret safety is on with no commit check yet, and --rules leaves its row out", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap({ ...withModules(["secret-safety"]), checks: undefined });
  assert.equal(r.status, 0, r.output);
  assert.equal("checks" in sb.manifest(), false);
  assert.match(r.stdout, /^Guardrails with no commit check yet: Secret safety$/m);
  const rules = sb.install(["--rules"]);
  assert.equal(rules.status, 0, rules.output);
  assert.doesNotMatch(rules.stdout, /^\| No commit holds a credential/m);
  assert.match(rules.stdout, /^Not enforced, no commit check recorded: Secret safety\./m);
});

test("with the commit gate on too, each has its own check; turning the gate off takes the gate's and leaves secret safety's", (t) => {
  const sb = sandbox(t);
  sb.write("package.json", JSON.stringify({ name: "x", scripts: { "check:staged": "lint-staged" } }, null, 2) + "\n");
  sb.commitAll("setup");
  assert.equal(sb.bootstrap(withModules(["commit-gate", "secret-safety"])).status, 0);
  assert.deepEqual(sb.manifest().checks["pre-commit"].map((/** @type {any} */ c) => c.name), ["commit-gate", "secret-safety"]);
  sb.commitAll("bootstrap");

  const r = sb.bootstrap({ ...withModules(["secret-safety"]), checks: undefined });
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.manifest().checks, CHECKS);
  assert.match(r.stdout, /^Commit checks taken out of \.metastack\/manifest\.json, since their guardrail is turned off: commit-gate$/m);
  const leftovers = r.stdout.slice(r.stdout.indexOf("Leftovers of modules turned off"));
  assert.match(leftovers, /package\.json: script "check:staged"/);
  assert.doesNotMatch(leftovers, /"prepare"|core\.hooksPath/);
});

test("neither commit guardrail's package.json additions wire git: no prepare script, since the machine's setup runs the checks", () => {
  for (const module of ["commit-gate", "secret-safety"]) {
    const fragment = JSON.parse(fs.readFileSync(path.join(PACKAGE, "modules", module, "package-fragment.json"), "utf8"));
    assert.equal("prepare" in (fragment.scripts ?? {}), false, module);
    assert.doesNotMatch(JSON.stringify(fragment), /hooksPath|\.githooks/, module);
  }
});

test("secret safety is refused when the repository shows no environment secrets", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["secret-safety"], { ...REPOSITORY, envSecrets: null }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /module "secret-safety" needs the trait "envSecrets"/);
  assert.equal(sb.exists(MANIFEST), false);
});

test("the setup guide holds the agent to the rule while it sets secret safety up, and the Installer writes no workflow guide", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["secret-safety"])).status, 0);
  assert.equal(sb.exists("docs/agents/workflow.md"), false);
  const setup = fs.readFileSync(path.join(MODULE, "guide.md"), "utf8");
  // Two trial bootstraps ran a plain `varlock load` to check the schema they had just written by hand.
  assert.match(setup, /\*\*The rule holds for you while you set this up\.\*\*[^\n]*Never open, print or search an env file that holds values[^\n]*never run `varlock load` without `--agent`, `varlock run` or `varlock printenv`/);
  assert.match(setup, /naming the variable and never the value, so the maintainer can rotate it\./);
});

test("the plant table's planted text is built at run time, never a fixed secret", () => {
  const guide = fs.readFileSync(path.join(MODULE, "guide.md"), "utf8");
  const row = guide.match(/^\| staged-secret \| `([^`]+)` \| (.+) \| `([^`]+)` \|$/m);
  assert.ok(row, "the guide has a plant table row for staged-secret");
  assert.match(row[2], /random/i);
  assert.doesNotMatch(guide, /:\/\/[^\s:/`]+:[0-9a-f]{8,}@/);
});

test("with its tools not installed, the check refuses the commit saying to install them, not that a secret was found", (t) => {
  const sb = sandbox(t);
  wireMachine(sb);
  fs.cpSync(path.join(MODULE, "repo-owned"), sb.repo, { recursive: true });
  sb.write("package.json", '{ "name": "app", "private": true }\n');
  sb.commitAll("setup");
  assert.equal(sb.bootstrap(withModules(["secret-safety"])).status, 0);
  sb.git("add", "-A");
  sb.git("commit", "-q", "--no-verify", "-m", "bootstrap");
  sb.write("notes.txt", "nothing secret\n");
  sb.git("add", "notes.txt");
  const c = spawnSync("git", ["commit", "-q", "-m", "notes"], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  assert.notEqual(c.status, 0);
  assert.match(c.stderr, /Secret safety can't check this commit: its tools aren't installed\. Run `bun install`, then commit again\./);
  assert.match(c.stderr, /^metastack: commit refused by the secret-safety check\./m);
  assert.doesNotMatch(c.stderr, /holds a secret/);
});

const on = process.env.METASTACK_TESTED_ENV === "1";

describe("secret safety with the real tools", { skip: !on && "set METASTACK_TESTED_ENV=1 to run", concurrency: 3, timeout: 300_000 }, () => {
  /** @type {ReturnType<typeof sandbox>} */ let base;
  /** @type {string} */ let cacheDir;

  before(async () => {
    const noop = /** @type {any} */ ({ after: () => {} });
    base = sandbox(noop);
    cacheDir = bunCacheDir(base.root);
    const fragment = JSON.parse(fs.readFileSync(path.join(MODULE, "package-fragment.json"), "utf8"));
    base.write("package.json", JSON.stringify({ name: "app", private: true, ...fragment }, null, 2) + "\n");
    fs.cpSync(path.join(MODULE, "repo-owned"), base.repo, { recursive: true });
    base.write(".gitignore", ".env.local\nnode_modules/\n");
    base.write(".env.schema", "# @defaultSensitive=true\n# ---\nAPI_TOKEN=\n");
    const install = await runAsync("bun", ["install"], { cwd: base.repo, env: { ...base.env, BUN_INSTALL_CACHE_DIR: cacheDir } });
    assert.equal(install.status, 0, install.output);
    base.commitAll("setup");
    const repoOwned = ["AGENTS.md", ".secretlintrc.json", ".secretlintignore", "lint-staged.secret-safety.config.mjs"];
    const r = base.bootstrap({ ...withModules(["secret-safety"]), repoOwned });
    assert.equal(r.status, 0, r.output);
    base.commitAll("bootstrap");
  });

  after(() => base && fs.rmSync(base.root, { recursive: true, force: true }));

  /** @param {ReturnType<typeof sandbox>} sb @param {string} cmd @param {string[]} args @param {string} [input] */
  const run = (sb, cmd, args, input) =>
    runAsync(cmd, args, { cwd: sb.repo, env: { ...sb.env, BUN_INSTALL_CACHE_DIR: cacheDir }, input });

  /** A Tested Environment repository cloned from the installed template, with secret safety armed, on a machine whose git runs the Hook Folder. */
  async function armed(/** @type {import("node:test").TestContext} */ t) {
    const sb = sandbox(t);
    wireMachine(sb);
    fs.rmSync(sb.repo, { recursive: true, force: true });
    await cloneRepoWithBun(base.repo, sb.repo, { ...sb.env, BUN_INSTALL_CACHE_DIR: cacheDir });
    return sb;
  }

  test("a staged credential is refused naming the file and what to do instead, and the Proof is recorded", async (t) => {
    const sb = await armed(t);
    const row = fs.readFileSync(path.join(MODULE, "guide.md"), "utf8").match(/^\| staged-secret \| `([^`]+)` \| .+ \| `([^`]+)` \|$/m);
    const [, file, fix] = /** @type {RegExpMatchArray} */ (row);
    const planted = `https://planted:${randomBytes(12).toString("hex")}@example.com/\n`;
    const proof = { guardrail: "secret-safety", violations: [{ kind: "staged-secret", file, planted, fix }] };
    const r = await run(sb, process.execPath, [path.join(sb.pkg, "scripts", "install.mjs"), "--proof", "-"], JSON.stringify(proof));
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /Secret safety is proven: the install script planted 1 violation and git commit refused it\./);
    const output = sb.manifest().proofs["secret-safety"].violations[0].output;
    assert.match(output, /move the value into \.env\.local/);

    sb.write("notes.txt", "nothing secret here\n");
    sb.git("add", "notes.txt");
    const c = await run(sb, "git", ["commit", "-q", "-m", "clean"]);
    assert.equal(c.status, 0, c.output);
  });

  test("a credential or a declared secret value only the staged copy holds is refused, and so is one under a path with brackets", async (t) => {
    const sb = await armed(t);
    const credential = () => `https://planted:${randomBytes(12).toString("hex")}@example.com/`;
    sb.write("partial.txt", `url = ${credential()}\n`);
    sb.git("add", "partial.txt");
    sb.write("partial.txt", "url = (moved to the environment)\n");
    const partial = await run(sb, "git", ["commit", "-q", "-m", "partial"]);
    assert.notEqual(partial.status, 0, partial.output);
    assert.match(partial.output, /partial\.txt/);
    assert.equal(sb.read("partial.txt").toString(), "url = (moved to the environment)\n", "the working copy is left as it was");
    sb.git("rm", "-q", "-f", "--cached", "partial.txt");

    const value = randomBytes(16).toString("hex");
    sb.write(".env.local", `API_TOKEN=${value}\n`);
    sb.write("config.txt", `token = ${value}\n`);
    sb.git("add", "config.txt");
    sb.write("config.txt", "token = (read from the environment)\n");
    const declared = await run(sb, "git", ["commit", "-q", "-m", "declared"]);
    assert.notEqual(declared.status, 0, declared.output);
    assert.match(declared.output, /config\.txt/);
    sb.git("rm", "-q", "-f", "--cached", "config.txt");

    sb.write("app/[id]/page.ts", `export const u = "${credential()}"\n`);
    sb.git("add", "app/[id]/page.ts");
    const bracket = await run(sb, "git", ["commit", "-q", "-m", "bracket"]);
    assert.notEqual(bracket.status, 0, bracket.output);
    assert.match(bracket.output, /found basic auth credential/);
  });

  test("the workflow guide's way to inspect the environment prints no raw secret value", async (t) => {
    const sb = await armed(t);
    const secret = randomBytes(16).toString("hex");
    sb.write(".env.local", `API_TOKEN=${secret}\n`);
    const command = fs.readFileSync(path.join(MODULE, "workflow.md"), "utf8").match(/`(bunx varlock load --agent)`/);
    assert.ok(command, "the module's section of the workflow guide names the bunx form");
    const [bin, ...args] = command[1].split(" ");
    const r = await run(sb, bin, args);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /"API_TOKEN"/);
    assert.ok(!r.output.includes(secret), r.output);
    assert.ok(!r.output.includes(secret.slice(4)), "no more than a short prefix shows");
  });
});
