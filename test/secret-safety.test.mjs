// The secret-safety Guardrail through the real Installer: the commit hook it shares with
// the commit gate, the trait that offers it, and the workflow guide's rule for agents.
// With METASTACK_TESTED_ENV=1 it also runs the starter check with the real tools.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { MANIFEST, PACKAGE, WORKFLOW, answers, fingerprint, sandbox } from "./helpers.mjs";
import { bunCacheDir, cloneRepoWithBun, runAsync } from "./tested-setup.mjs";

const MODULE = path.join(PACKAGE, "modules", "secret-safety");
const HOOK = ".githooks/pre-commit";
const CHECK = ".githooks/pre-commit.d/secret-safety";
const REPOSITORY = { ci: null, remote: null, instructionFiles: [], hookRunner: null, monorepo: null, envSecrets: [".env.example"] };

/** @param {string[]} modules @param {object} [repository] */
const withModules = (modules, repository = REPOSITORY) => ({ ...answers({ repository }), modules });

test("secret safety alone writes the commit hook as its own Managed File", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["secret-safety"]));
  assert.equal(r.status, 0, r.output);
  assert.deepEqual(sb.read(HOOK), fs.readFileSync(path.join(PACKAGE, "modules", "commit-gate", "files", HOOK)));
  assert.deepEqual(sb.manifest().files[HOOK], { kind: "managed", module: "secret-safety", fingerprint: fingerprint(sb.read(HOOK)) });
  assert.equal(fs.statSync(path.join(sb.repo, HOOK)).mode & 0o111, 0o111);
  assert.match(r.stdout, /Guardrails with no proof yet: Secret safety\n/);
});

test("with the commit gate on too, the gate owns the hook; turning the gate off hands it to secret safety and keeps the shared prepare script", (t) => {
  const sb = sandbox(t);
  sb.write("package.json", JSON.stringify({ name: "x", scripts: { prepare: "git config core.hooksPath .githooks || true", "check:staged": "lint-staged" } }, null, 2) + "\n");
  sb.commitAll("setup");
  assert.equal(sb.bootstrap(withModules(["commit-gate", "secret-safety"])).status, 0);
  assert.equal(sb.manifest().files[HOOK].module, "commit-gate");
  sb.commitAll("bootstrap");

  const r = sb.bootstrap(withModules(["secret-safety"]));
  assert.equal(r.status, 0, r.output);
  assert.ok(sb.exists(HOOK));
  assert.equal(sb.manifest().files[HOOK].module, "secret-safety");
  assert.doesNotMatch(r.stdout, /\.githooks\/pre-commit: removed/);
  const leftovers = r.stdout.slice(r.stdout.indexOf("Leftovers of modules turned off"));
  assert.match(leftovers, /package\.json: script "check:staged"/);
  assert.doesNotMatch(leftovers, /"prepare"/);
  assert.doesNotMatch(leftovers, /core\.hooksPath/);
});

test("with the commit gate owning the shared hook, emptying it takes secret safety's row out of --rules too", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["commit-gate", "secret-safety"])).status, 0);
  sb.git("config", "core.hooksPath", ".githooks");
  const m = sb.manifest();
  const fix = "move the value into .env.local";
  m.proofs = { "secret-safety": { revision: m.revision, violations: [{ kind: "staged-secret", file: "planted-secret.txt", planted: "x", fix, exitCode: 1, output: fix }] } };
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  const rules = () => sb.install(["--rules"]).stdout;
  assert.match(rules(), /^\| No commit holds a credential/m);

  sb.write(HOOK, "");
  assert.doesNotMatch(rules(), /^\| No commit holds a credential/m);
  assert.match(rules(), /Not enforced: Secret safety, because \.githooks\/pre-commit changed since Metastack wrote it/);
});

test("secret safety is refused when the repository shows no environment secrets", (t) => {
  const sb = sandbox(t);
  const r = sb.bootstrap(withModules(["secret-safety"], { ...REPOSITORY, envSecrets: null }));
  assert.equal(r.status, 1, r.output);
  assert.match(r.stderr, /module "secret-safety" needs the trait "envSecrets"/);
  assert.equal(sb.exists(MANIFEST), false);
});

test("with secret safety on, the workflow guide says how to inspect the environment and not to read env files", (t) => {
  const sb = sandbox(t);
  assert.equal(sb.bootstrap(withModules(["secret-safety"])).status, 0);
  const guide = sb.read(WORKFLOW).toString();
  assert.match(guide, /^## Secrets$/m);
  assert.match(guide, /varlock load --agent/);
  const setup = fs.readFileSync(path.join(MODULE, "guide.md"), "utf8");
  // Two trial bootstraps ran a plain `varlock load` to check the schema they had just written by hand.
  assert.match(setup, /\*\*The rule holds for you while you set this up\.\*\*[^\n]*Never open, print or search an env file that holds values[^\n]*never run `varlock load` without `--agent`, `varlock run` or `varlock printenv`/);
  assert.match(setup, /naming the variable and never the value, so the maintainer can rotate it\./);
  assert.match(guide, /never read `\.env`/i);
  const off = sandbox(t);
  assert.equal(off.bootstrap(withModules([])).status, 0);
  assert.doesNotMatch(off.read(WORKFLOW).toString(), /varlock|## Secrets/);
});

test("the plant table's planted text is built at run time, never a fixed secret", () => {
  const guide = fs.readFileSync(path.join(MODULE, "guide.md"), "utf8");
  const row = guide.match(/^\| staged-secret \| `([^`]+)` \| (.+) \| `([^`]+)` \|$/m);
  assert.ok(row, "the guide has a plant table row for staged-secret");
  assert.match(row[2], /random/i);
  assert.doesNotMatch(guide, /:\/\/[^\s:/`]+:[0-9a-f]{8,}@/);
});

test("with its tools not installed, the hook refuses the commit saying to install them, not that a secret was found", (t) => {
  const sb = sandbox(t);
  fs.cpSync(path.join(MODULE, "repo-owned"), sb.repo, { recursive: true });
  sb.write("package.json", '{ "name": "app", "private": true }\n');
  sb.commitAll("setup");
  assert.equal(sb.bootstrap({ ...withModules(["secret-safety"]), repoOwned: ["AGENTS.md", CHECK] }).status, 0);
  sb.commitAll("bootstrap");
  sb.git("config", "core.hooksPath", ".githooks");
  sb.write("notes.txt", "nothing secret\n");
  sb.git("add", "notes.txt");
  const c = spawnSync("git", ["commit", "-q", "-m", "notes"], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  assert.notEqual(c.status, 0);
  assert.match(c.stderr, /Secret safety can't check this commit: its tools aren't installed\. Run `bun install`, then commit again\./);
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
    const repoOwned = ["AGENTS.md", CHECK, ".secretlintrc.json", ".secretlintignore"];
    const r = base.bootstrap({ ...withModules(["secret-safety"]), repoOwned });
    assert.equal(r.status, 0, r.output);
    base.git("config", "core.hooksPath", ".githooks");
    base.commitAll("bootstrap");
  });

  after(() => base && fs.rmSync(base.root, { recursive: true, force: true }));

  /** @param {ReturnType<typeof sandbox>} sb @param {string} cmd @param {string[]} args @param {string} [input] */
  const run = (sb, cmd, args, input) =>
    runAsync(cmd, args, { cwd: sb.repo, env: { ...sb.env, BUN_INSTALL_CACHE_DIR: cacheDir }, input });

  /** A Tested Environment repository cloned from the installed template, with secret safety armed. */
  async function armed(/** @type {import("node:test").TestContext} */ t) {
    const sb = sandbox(t, { install: false });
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
    const command = sb.read(WORKFLOW).toString().match(/`(bunx varlock load --agent)`/);
    assert.ok(command, "the guide names the bunx form");
    const [bin, ...args] = command[1].split(" ");
    const r = await run(sb, bin, args);
    assert.equal(r.status, 0, r.output);
    assert.match(r.output, /"API_TOKEN"/);
    assert.ok(!r.output.includes(secret), r.output);
    assert.ok(!r.output.includes(secret.slice(4)), "no more than a short prefix shows");
  });
});
