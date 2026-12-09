// The real install path: `npx skills add` puts Metastack into a repo, then the
// Installer runs from that copy. Needs the network, so it runs only with
// METASTACK_SKILLS_CLI=1.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { CHECKOUT, WORKFLOW, answers, sandbox, sandboxRoot } from "./helpers.mjs";
import { runAsync } from "./tested-setup.mjs";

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

  test("npx skills add installs Metastack and its Installer bootstraps the repo", { timeout: 300_000 }, async (t) => {
    const { root, env } = sandboxRoot(t);
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo);
    const runEnv = { ...env, npm_config_cache: npmCache, CI: "1", DO_NOT_TRACK: "1" };
    /** @param {string} cmd @param {string[]} args @param {string} [input] */
    const run = (cmd, args, input) => runAsync(cmd, args, { cwd: repo, env: runEnv, input });

    for (const args of [["init", "-q", "-b", "main"], ["commit", "-q", "--allow-empty", "-m", "initial"]]) {
      assert.equal((await run("git", args)).status, 0);
    }

    const add = await run("npx", ["-y", SKILLS, "add", CHECKOUT, "-y", "-a", "claude-code", "codex"]);
    assert.equal(add.status, 0, add.output);
    const list = await run("npx", ["-y", SKILLS, "list"]);
    assert.equal(list.status, 0, list.output);
    assert.match(list.output, /metastack/);

    const script = ".agents/skills/metastack/scripts/install.mjs";
    const install = await run(process.execPath, [script, "--answers", "-"], JSON.stringify(answers()));
    assert.equal(install.status, 0, install.output);
    assert.ok(fs.existsSync(path.join(repo, WORKFLOW)), install.output);
  });

  const REV1 = "7739eaed7f8f3915437a8def198a6d0d7206dbc7";
  const REV2 = "c31e1691f9d22911b0819d8bf8e4624fdf190a9f";
  const FIXTURES = path.join(CHECKOUT, "test", "fixtures");

  /** A SKILL.md as GitHub serves it at a commit. */
  const pinned = async (/** @type {string} */ rev, /** @type {string} */ dir) =>
    (await fetch(`https://raw.githubusercontent.com/mattpocock/skills/${rev}/${dir}/SKILL.md`)).text();

  test("skills.mjs installs Catalog skills at their pins, and an Update moves and removes only its own", { timeout: 600_000 }, async (t) => {
    const triagePromise = pinned(REV1, "skills/engineering/triage");
    const grillingPromise = pinned(REV2, "skills/productivity/grilling");

    const sb = sandbox(t);
    // Two homes the skills CLI would detect as different Harnesses: one with only Codex, one with only Claude Code.
    const [codexHome, claudeHome] = ["home-codex", "home-claude"].map((h) => path.join(sb.root, h));
    fs.mkdirSync(path.join(codexHome, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(claudeHome, ".claude"), { recursive: true });
    Object.assign(sb.env, { npm_config_cache: npmCache, CI: "1", DO_NOT_TRACK: "1" });
    assert.equal(sb.bootstrap().status, 0);
    fs.rmSync(path.join(sb.repo, "skills-lock.json"));
    /** @param {string} home @param {string} cmd @param {string[]} args @param {string} [input] */
    const run = (home, cmd, args, input) =>
      runAsync(cmd, args, { cwd: sb.repo, env: { ...sb.env, HOME: home }, input });
    const script = path.join(sb.pkg, "scripts", "skills.mjs");
    const lock = () => JSON.parse(sb.read("skills-lock.json").toString()).skills;
    const pin = (/** @type {any} */ e) => e?.commit ?? e?.ref;
    const COPIES = [".agents/skills", ".claude/skills"];

    const first = await run(codexHome, process.execPath, [script, "apply", "--answers", "-", "--catalog", path.join(FIXTURES, "catalog-mattpocock-1.json")],
      JSON.stringify({ ...answers(), skills: {}, skillFolders: "committed" }));
    assert.equal(first.status, 0, first.output);
    assert.equal(pin(lock().grilling), REV1);
    assert.equal(pin(lock().triage), REV1);
    assert.deepEqual(sb.manifest().skills.installed, ["grilling", "triage"]);
    const triage = await triagePromise;
    for (const dir of COPIES) {
      assert.equal(sb.read(`${dir}/triage/SKILL.md`).toString(), triage, dir);
    }
    // A committed skill is committed once: real files under .agents/skills, and a link to them, inside the
    // repository, in the other folder. Two real copies put every skill in git twice.
    assert.equal(fs.lstatSync(path.join(sb.repo, ".agents/skills/triage")).isSymbolicLink(), false);
    assert.equal(fs.readlinkSync(path.join(sb.repo, ".claude/skills/triage")), "../../.agents/skills/triage");

    const own = await run(codexHome, "npx", ["-y", SKILLS, "add", `mattpocock/skills#${REV1}`, "--skill", "grill-me", "-y"]);
    assert.equal(own.status, 0, own.output);
    const mine = lock()["grill-me"];
    assert.equal(pin(mine), REV1);
    assert.deepEqual(sb.manifest().skills.installed, ["grilling", "triage"]);

    sb.write(".claude/skills/grilling/SKILL.md", "my edits\n");
    const update2 = path.join(FIXTURES, "catalog-mattpocock-2.json");
    const edited = await run(claudeHome, process.execPath, [script, "apply", "--catalog", update2]);
    assert.equal(edited.status, 3, edited.output);
    assert.match(edited.output, /grilling: \.agents\/skills\/grilling/);
    assert.equal(pin(lock().grilling), REV1);

    const update = await run(claudeHome, process.execPath, [script, "apply", "--catalog", update2, "--take", "grilling"]);
    assert.equal(update.status, 0, update.output);
    assert.match(update.output, /triage: removed/);
    assert.equal(pin(lock().grilling), REV2);
    const grilling = await grillingPromise;
    for (const dir of COPIES) assert.equal(sb.read(`${dir}/grilling/SKILL.md`).toString(), grilling, dir);
    assert.equal(lock().triage, undefined);
    for (const dir of COPIES) assert.equal(sb.exists(`${dir}/triage`), false, dir);
    assert.deepEqual(lock()["grill-me"], mine);
    assert.ok(sb.exists(".agents/skills/grill-me/SKILL.md"));
    assert.deepEqual(sb.manifest().skills.installed, ["grilling"]);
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
  }, async (t) => {
    const { validateCatalog, selectSkills, userOnlyIn } = await import("../skills/metastack/scripts/skills.mjs");
    const catalog = validateCatalog(JSON.parse(fs.readFileSync(path.join(CHECKOUT, "skills", "metastack", "catalog.json"), "utf8")));
    const sb = sandbox(t);
    // A UI repository, so the UI packs and their joins are in the guide too.
    const a = answers();
    assert.equal(sb.bootstrap(a).status, 0);
    const guide = words(sb.read(WORKFLOW).toString()).join(" ");
    const installed = new Set(selectSkills(catalog, a.traits, undefined));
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
