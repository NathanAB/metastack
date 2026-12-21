// The real skills CLI: it installs Metastack machine-wide, skills.mjs installs
// Catalog skills with it into a Skill Store, and every Catalog pin resolves.
// Needs the network, so it runs only with METASTACK_SKILLS_CLI=1.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { CHECKOUT, PACKAGE, sandboxRoot } from "./helpers.mjs";
import { runAsync } from "./tested-setup.mjs";
import { machinePaths } from "../skills/metastack/scripts/layout.mjs";

const SKILLS = "skills@1.10.1";
const NETWORK = process.env.METASTACK_SKILLS_CLI !== "1" && "set METASTACK_SKILLS_CLI=1 to run";

/**
 * Runs `fn` over `items` with at most `limit` concurrent operations.
 * @template T, R
 * @param {T[]} items @param {number} limit @param {(item: T) => Promise<R>} fn @returns {Promise<R[]>}
 */
async function mapLimit(items, limit, fn) {
  /** @type {R[]} */
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

describe("skills CLI and Catalog checks", { skip: NETWORK, concurrency: 4, timeout: 600_000 }, () => {
  /** @type {string | null} */ let ownCache = null;
  /** @type {string} */ let npmCache;

  before(async () => {
    // Only CI's shared cache is reused. `npm test` always sets npm_config_cache,
    // to the developer's own ~/.npm, which a test run must not write to.
    if (process.env.CI && process.env.npm_config_cache) {
      npmCache = process.env.npm_config_cache;
    } else {
      ownCache = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-npm-cache-")));
      npmCache = ownCache;
    }
    // Pre-warm the pinned skills CLI once before concurrent npx calls share the cache.
    const warm = await runAsync("npx", ["-y", SKILLS, "--version"], {
      cwd: CHECKOUT,
      env: { ...process.env, npm_config_cache: npmCache, CI: "1", DO_NOT_TRACK: "1" },
    });
    assert.equal(warm.status, 0, warm.output);
  });

  after(() => ownCache && fs.rmSync(ownCache, { recursive: true, force: true }));

  test("npx skills add -g puts Metastack where the machine's setup looks for it, and its scripts run from there", { timeout: 300_000 }, async (t) => {
    const { root, env } = sandboxRoot(t);
    const runEnv = { ...env, npm_config_cache: npmCache, CI: "1", DO_NOT_TRACK: "1" };
    for (const dir of [".claude", ".codex"]) fs.mkdirSync(path.join(env.HOME, dir));

    const add = await runAsync("npx", ["-y", SKILLS, "add", CHECKOUT, "-g", "-y", "-a", "claude-code", "codex"], { cwd: root, env: runEnv });
    assert.equal(add.status, 0, add.output);
    const { pkg } = machinePaths(runEnv);
    assert.ok(fs.existsSync(path.join(pkg, "SKILL.md")), add.output);
    assert.equal(fs.realpathSync(path.join(env.HOME, ".claude", "skills", "metastack")), pkg, "Claude Code reads the same copy");

    const offer = await runAsync(process.execPath, [path.join(pkg, "scripts", "skills.mjs"), "offer"], { cwd: root, env: runEnv });
    assert.equal(offer.status, 0, offer.output);
    assert.match(offer.stdout, /^In all: \d+ skills, /m);
  });

  const REV1 = "7739eaed7f8f3915437a8def198a6d0d7206dbc7";
  const REV2 = "c31e1691f9d22911b0819d8bf8e4624fdf190a9f";
  const FIXTURES = path.join(CHECKOUT, "test", "fixtures");

  /** A SKILL.md as GitHub serves it at a commit. */
  const pinned = async (/** @type {string} */ rev, /** @type {string} */ dir) =>
    (await fetch(`https://raw.githubusercontent.com/mattpocock/skills/${rev}/${dir}/SKILL.md`)).text();

  test("skills.mjs installs Catalog skills at their pins into a store that is no git repository, links them, and a later run moves and removes only its own", { timeout: 600_000 }, async (t) => {
    const triagePromise = pinned(REV1, "skills/engineering/triage");
    const grillingPromise = pinned(REV2, "skills/productivity/grilling");

    const { root, env } = sandboxRoot(t);
    Object.assign(env, { npm_config_cache: npmCache, CI: "1", DO_NOT_TRACK: "1" });
    const at = machinePaths(env);
    fs.mkdirSync(path.join(at.home, ".claude"));
    const FOLDERS = [path.join(at.home, ".agents", "skills"), path.join(at.home, ".claude", "skills")];
    const script = path.join(CHECKOUT, "skills", "metastack", "scripts", "skills.mjs");
    /** @param {string} cmd @param {string[]} args */
    const run = (cmd, args) => runAsync(cmd, args, { cwd: root, env });
    const lock = () => JSON.parse(fs.readFileSync(path.join(at.store, "skills-lock.json"), "utf8")).skills;
    const installed = () => JSON.parse(fs.readFileSync(at.record, "utf8")).skills.installed;
    const pin = (/** @type {any} */ e) => e?.commit ?? e?.ref;
    const there = (/** @type {string} */ p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;

    const first = await run(process.execPath, [script, "apply", "--catalog", path.join(FIXTURES, "catalog-mattpocock-1.json")]);
    assert.equal(first.status, 0, first.output);
    assert.equal(pin(lock().grilling), REV1);
    assert.equal(pin(lock().triage), REV1);
    assert.deepEqual(installed(), ["grilling", "triage"]);
    assert.ok(!there(path.join(at.store, ".git")), "the store needs no git repository");
    const triage = await triagePromise;
    // Real files once, in the store, and a link to them by full path in each coding agent's folder.
    assert.equal(fs.lstatSync(path.join(at.storeSkills, "triage")).isSymbolicLink(), false);
    for (const dir of FOLDERS) {
      assert.equal(fs.readlinkSync(path.join(dir, "triage")), path.join(at.storeSkills, "triage"), dir);
      assert.equal(fs.readFileSync(path.join(dir, "triage", "SKILL.md"), "utf8"), triage, dir);
    }

    // The maintainer installs a skill of their own machine-wide, beside Metastack's links.
    const own = await run("npx", ["-y", SKILLS, "add", `mattpocock/skills#${REV1}`, "--skill", "grill-me", "-g", "-y", "-a", "claude-code"]);
    assert.equal(own.status, 0, own.output);
    const mine = FOLDERS.map((dir) => path.join(dir, "grill-me", "SKILL.md")).filter((f) => fs.existsSync(f));
    assert.ok(mine.length > 0, own.output);
    assert.deepEqual(installed(), ["grilling", "triage"]);
    assert.equal(lock()["grill-me"], undefined, "it isn't in Metastack's store");

    // A coding agent edits a skill where it reads it: through the link.
    fs.writeFileSync(path.join(FOLDERS[1], "grilling", "SKILL.md"), "my edits\n");
    const update2 = path.join(FIXTURES, "catalog-mattpocock-2.json");
    const edited = await run(process.execPath, [script, "apply", "--catalog", update2]);
    assert.equal(edited.status, 3, edited.output);
    assert.match(edited.output, /grilling: .*store\/\.agents\/skills\/grilling/);
    assert.equal(pin(lock().grilling), REV1);

    const update = await run(process.execPath, [script, "apply", "--catalog", update2, "--take", "grilling"]);
    assert.equal(update.status, 0, update.output);
    assert.match(update.output, /triage: removed/);
    assert.equal(pin(lock().grilling), REV2);
    const grilling = await grillingPromise;
    for (const dir of FOLDERS) assert.equal(fs.readFileSync(path.join(dir, "grilling", "SKILL.md"), "utf8"), grilling, dir);
    assert.equal(lock().triage, undefined);
    for (const dir of FOLDERS) assert.ok(!there(path.join(dir, "triage")), dir);
    for (const f of mine) assert.ok(fs.existsSync(f), `${f} is the maintainer's and stays`);
    assert.deepEqual(installed(), ["grilling"]);

    const again = await run(process.execPath, [script, "apply", "--catalog", update2]);
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /grilling: unchanged/);
  });

  // The release gate: CI runs this, so a Catalog entry that no longer resolves at its pin fails the build.
  test("every Catalog entry resolves at its pin", { timeout: 600_000 }, async (t) => {
    const catalog = JSON.parse(fs.readFileSync(path.join(CHECKOUT, "skills", "metastack", "catalog.json"), "utf8"));
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "metastack-catalog-check-")));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const script = path.join(CHECKOUT, "skills", "metastack", "scripts", "skills.mjs");
    const env = { ...process.env, npm_config_cache: npmCache, CI: "1", DO_NOT_TRACK: "1" };

    const results = await mapLimit(catalog.sources, 6, async (entry) => {
      const part = path.join(tmp, `${entry.id}.json`);
      fs.writeFileSync(part, JSON.stringify({ ...catalog, sources: [entry] }));
      const r = await runAsync(process.execPath, [script, "check", "--catalog", part], { cwd: CHECKOUT, env });
      return { id: entry.id, r };
    });
    for (const { id, r } of results) {
      assert.equal(r.status, 0, `${id}:\n${r.output}`);
      assert.doesNotMatch(r.stdout, /^FAIL/m, `${id}:\n${r.output}`);
    }
  });

  /** The `description` of a SKILL.md's frontmatter, folded block or one line. */
  const descriptionOf = (/** @type {string} */ md) => {
    const fm = md.split(/^---\s*$/m)[1] ?? "";
    const m = fm.match(/^description:\s*(?:[>|][-+]?\s*\n((?:[ \t]+.*\n?)+)|(.*))$/m);
    return (m?.[1] ?? m?.[2] ?? "").replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim();
  };
  /** Lowercase words, so a reworded case or punctuation still matches. */
  const words = (/** @type {string} */ s) => s.toLowerCase().match(/[a-z0-9'-]+/g) ?? [];

  test("each Catalog skill's userOnly matches its pinned SKILL.md, and the guide restates no description the agent already sees", {
    timeout: 300_000,
  }, async () => {
    const { validateCatalog, selectSkills, userOnlyIn } = await import("../skills/metastack/scripts/skills.mjs");
    const { choiceDefs, renderGuide, resolveChoices } = await import("../skills/metastack/scripts/guide.mjs");
    const catalog = validateCatalog(JSON.parse(fs.readFileSync(path.join(PACKAGE, "catalog.json"), "utf8")));
    // The guide of a machine with the recommended skills, so every pack's steps and joins are in it.
    const installed = new Set(selectSkills(catalog));
    const guide = words(renderGuide({ pkg: PACKAGE, choices: resolveChoices(choiceDefs(PACKAGE), {}, {}).choices, skills: installed })).join(" ");
    const pairs = catalog.sources.flatMap((e) => e.skills.map((s) => ({ e, s })));
    const fetched = await mapLimit(pairs, 16, async ({ e, s }) => ({
      s,
      md: await (await fetch(`https://raw.githubusercontent.com/${e.source}/${e.revision}/${s.path}/SKILL.md`)).text(),
    }));
    for (const { s, md } of fetched) {
      assert.equal(userOnlyIn(md), s.userOnly === true, `${s.name}: userOnly in the Catalog disagrees with its SKILL.md`);
      if (s.userOnly || !installed.has(s.name)) continue;
      const d = words(descriptionOf(md));
      assert.ok(d.length > 0, `${s.name}: no description found`);
      // Any run of six words from the description, found in the guide, is a restatement.
      for (let i = 0; i + 6 <= d.length; i++) {
        const run = d.slice(i, i + 6).join(" ");
        assert.ok(!guide.includes(run), `the guide restates ${s.name}'s description: "${run}"`);
      }
    }
  });
});
