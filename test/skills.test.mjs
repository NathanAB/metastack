// The Catalog of Upstream Skills and skills.mjs, offline: trait tests, Catalog
// validation, the machine-wide selection, the offer, the plan, apply against a
// sandboxed Skill Store with a stand-in skills CLI, the links into each
// Harness's skill folder, and check with a stand-in GitHub reader.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PACKAGE, TESTED_PACKAGE, sandboxRoot, snapshot } from "./helpers.mjs";
import { machinePaths } from "../skills/metastack/scripts/layout.mjs";
import { check as checkMachine, remove as removeMachine } from "../skills/metastack/scripts/machine.mjs";
import {
  TRAITS,
  apply,
  check,
  entryOf,
  offerText,
  plan,
  selectSkills,
  validateCatalog,
} from "../skills/metastack/scripts/skills.mjs";

const SCRIPT = path.join(PACKAGE, "scripts", "skills.mjs");
const REAL_CATALOG = path.join(PACKAGE, "catalog.json");
const NO_REAL_CATALOG = !fs.existsSync(REAL_CATALOG) && "skills/metastack/catalog.json is not in this checkout yet";
const sha = (/** @type {string} */ c) => c.repeat(40);
const [A, B, C, D, E, F, G, H] = ["a", "b", "c", "d", "e", "f", "1", "2"].map(sha);

/** What the stand-in skills CLI installs for a skill: one SKILL.md, and its computedHash. */
const skillText = (/** @type {string} */ name) => `---\nname: ${name}\n---\n`;
const hashOf = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");
const skill = (/** @type {string} */ name, dir = "skills") => ({ name, path: `${dir}/${name}`, computedHash: hashOf(skillText(name)), why: `why ${name}` });
const left = (/** @type {string} */ name, why = `not ${name}`) => ({ name, path: `skills/${name}`, computedHash: hashOf(skillText(name)), why });

/** @param {string} source @param {string[]} names */
const addCmd = (source, names) => ["add", "-y", "-a", "universal", "--skill", ...names, "--", source];
const removeCmd = (/** @type {string[]} */ ...names) => ["remove", "-y", "--", ...names];

/** A small Catalog shaped like the real one. Each call returns a fresh copy. */
function catalog() {
  return {
    schema: 1,
    cli: "skills@1.10.1",
    packs: {
      planning: { title: "Planning", summary: "Grill a plan and triage issues." },
      building: { title: "Building", summary: "Build and verify changes." },
      ui: { title: "UI", summary: "Build interfaces." },
      infra: { title: "Infrastructure", summary: "Write Terraform." },
      docs: { title: "Docs", summary: "Write documentation." },
    },
    sources: [
      {
        id: "matt", pack: "planning", source: "mattpocock/skills", revision: A, when: "always", setup: "setup-matt",
        skills: [skill("setup-matt"), skill("grilling"), skill("triage")],
        excluded: [left("loop-me"), left("tdd", "same name as pstack's")],
      },
      {
        id: "pstack", pack: "building", source: "michael-denyer/pstack-claude", revision: B, when: "always",
        origin: "cursor/plugins (folder pstack/)", setup: "setup-pstack",
        skills: [skill("setup-pstack"), skill("tdd"), skill("poteto-mode")],
        excluded: [left("bro")],
      },
      { id: "ops", pack: "building", source: "acme/ops", revision: C, when: "service", skills: [skill("observability")], excluded: [] },
      { id: "shadcn", pack: "ui", source: "shadcn/ui", revision: D, when: "shadcn", skills: [skill("shadcn-ui")], excluded: [] },
      { id: "design", pack: "ui", source: "acme/design", revision: E, when: "ui", skills: [skill("frontend-polish")], excluded: [left("logo-maker")] },
      { id: "tf", pack: "infra", source: "hashicorp/agent-skills", revision: F, when: "terraform", skills: [skill("terraform-style")], excluded: [] },
      {
        id: "docs", pack: "docs", source: "acme/docs", revision: G, when: "on-request",
        skills: [skill("readme"), skill("changelog")], excluded: [left("api-docs")],
      },
      { id: "docs2", pack: "docs", source: "acme/more-docs", revision: H, when: "on-request", skills: [skill("adr")], excluded: [left("api-docs")] },
    ],
    declined: [{ source: "someone/everything", why: "too broad" }],
  };
}

const NO_UI = { language: "go", runtime: "go", ui: null, database: null };
const repoTraits = (/** @type {Record<string, object>} */ packages, infrastructure = /** @type {string[]} */ ([])) => ({
  repository: { remote: null, infrastructure },
  packages,
});
const TESTED = repoTraits({ ".": TESTED_PACKAGE });
const PLAIN = repoTraits({ ".": NO_UI });

// --- Trait tests -------------------------------------------------------------

for (const [when, label, traits, holds] of /** @type {const} */ ([
  ["always", "a Go service", PLAIN, true],
  ["ui", "a Vite UI", TESTED, true],
  ["ui", "a Go service", PLAIN, false],
  ["shadcn", "a shadcn UI", TESTED, true],
  ["shadcn", "an MUI UI", repoTraits({ ".": { ...TESTED_PACKAGE, ui: { framework: "react", components: "MUI" } } }), false],
  ["shadcn", "a monorepo with a ShadCN UI", repoTraits({ web: { ...TESTED_PACKAGE, ui: { components: "ShadCN" } }, lib: NO_UI }), true],
  ["service", "a package with a database", repoTraits({ ".": { ...NO_UI, database: "postgres" } }), true],
  ["service", "a Vite UI", TESTED, true],
  ["service", "a Go library", PLAIN, false],
  ["terraform", "Terraform", repoTraits({ ".": NO_UI }, ["terraform"]), true],
  ["terraform", "Docker only", repoTraits({ ".": NO_UI }, ["docker"]), false],
  ["terraform", "no infrastructure", PLAIN, false],
  ["docker", "Terraform and Docker", repoTraits({ ".": NO_UI }, ["terraform", "docker"]), true],
  ["docker", "Terraform only", repoTraits({ ".": NO_UI }, ["terraform"]), false],
  ["typescript", "a monorepo with one TypeScript package", repoTraits({ web: TESTED_PACKAGE, api: NO_UI }), true],
  ["typescript", "a package spelled TypeScript", repoTraits({ ".": { ...NO_UI, language: "TypeScript" } }), true],
  ["typescript", "a Go package", PLAIN, false],
  ["on-request", "a Vite UI", TESTED, false],
])) {
  test(`trait test "${when}" ${holds ? "holds" : "does not hold"} for ${label}`, () => {
    assert.equal(TRAITS[when].holds(traits), holds);
  });
}

test("a repository with no infrastructure list has no terraform or docker", () => {
  const traits = { repository: { remote: null }, packages: { ".": NO_UI } };
  assert.equal(TRAITS.terraform.holds(traits), false);
  assert.equal(TRAITS.docker.holds(traits), false);
});

test("every trait says which repositories it fits", () => {
  assert.deepEqual(Object.keys(TRAITS).sort(), ["always", "docker", "on-request", "service", "shadcn", "terraform", "typescript", "ui"]);
  for (const [when, t] of Object.entries(TRAITS)) assert.match(t.fits, /\w{3}/, when);
});

// --- Catalog validation --------------------------------------------------------

test("the fixture Catalog is valid, though Matt's tdd is excluded and pstack's chosen", () => {
  assert.doesNotThrow(() => validateCatalog(catalog()));
});

/** @type {[string, (c: any) => void, RegExp][]} */
const BAD = [
  ["schema 2", (c) => (c.schema = 2), /schema/],
  ["no cli", (c) => delete c.cli, /cli/],
  ["an unknown when", (c) => (c.sources[1].when = "mobile"), /"pstack".*when.*mobile.*always/s],
  ["an unknown pack", (c) => (c.sources[0].pack = "misc"), /"matt".*pack.*misc/s],
  ["a source that isn't owner/repo", (c) => (c.sources[0].source = "https://github.com/mattpocock/skills"), /"matt".*source/s],
  ["a short revision", (c) => (c.sources[2].revision = "abc1234"), /"ops".*revision/s],
  ["a branch as revision", (c) => (c.sources[2].revision = "main"), /"ops".*revision/s],
  ["no id", (c) => delete c.sources[3].id, /sources\[3\].*id/s],
  ["a duplicate id", (c) => (c.sources[3].id = "ops"), /"ops"/],
  ["no chosen skills", (c) => (c.sources[2].skills = []), /"ops".*skills/s],
  ["a skill with no path", (c) => delete c.sources[0].skills[1].path, /"matt".*skills\[1\].*path/s],
  ["a skill with no why", (c) => (c.sources[0].skills[2].why = ""), /"matt".*skills\[2\].*why/s],
  ["an excluded skill with no why", (c) => delete c.sources[1].excluded[0].why, /"pstack".*excluded\[0\].*why/s],
  ["a chosen name in two entries", (c) => c.sources[2].skills.push(skill("grilling")), /grilling.*"matt".*"ops"|grilling.*"ops".*"matt"/s],
  ["an excluded name twice in one entry", (c) => c.sources[0].excluded.push(left("loop-me")), /"matt".*loop-me/s],
  ["a name both chosen and excluded in one entry", (c) => c.sources[0].excluded.push(left("triage")), /"matt".*triage/s],
  ["a setup that isn't a chosen skill", (c) => (c.sources[0].setup = "loop-me"), /"matt".*setup.*loop-me/s],
  ["a declined source with no why", (c) => (c.declined = [{ source: "a/b" }]), /declined\[0\].*why/s],
  ["declined that isn't a list", (c) => (c.declined = { source: "a/b", why: "x" }), /declined/],
  ["a skill named like an option", (c) => (c.sources[0].skills[1].name = "--all"), /"matt".*skills\[1\]\.name.*--all/s],
  ["a skill named with a glob", (c) => (c.sources[0].skills[1].name = "grill*"), /"matt".*skills\[1\]\.name/s],
  ["an excluded skill named like an option", (c) => (c.sources[0].excluded[0].name = "-y"), /"matt".*excluded\[0\]\.name/s],
  ["a source that climbs out", (c) => (c.sources[0].source = "../.."), /"matt".*source/s],
  ["a source that starts like an option", (c) => (c.sources[0].source = "-x/y"), /"matt".*source/s],
  ["a skill path that climbs out", (c) => (c.sources[0].skills[1].path = "skills/../../x"), /"matt".*skills\[1\]\.path/s],
  ["a skill with no computedHash", (c) => delete c.sources[0].skills[1].computedHash, /"matt".*skills\[1\].*computedHash/s],
  ["a skill whose note is empty", (c) => (c.sources[3].skills[0].note = " "), /"shadcn".*skills\[0\].*note/s],
  ["an excluded skill with a malformed computedHash", (c) => (c.sources[1].excluded[0].computedHash = "abc"), /"pstack".*excluded\[0\]\.computedHash/s],
];
for (const [label, mutate, message] of BAD) {
  test(`a Catalog with ${label} is refused, naming the entry and field`, () => {
    const c = catalog();
    mutate(c);
    assert.throws(() => validateCatalog(c), (/** @type {any} */ e) => e.code === 1 && message.test(e.message));
  });
}

test("the real Catalog is valid and pins every entry", { skip: NO_REAL_CATALOG }, () => {
  const c = validateCatalog(JSON.parse(fs.readFileSync(REAL_CATALOG, "utf8")));
  assert.ok(c.sources.length > 0);
  assert.match(c.cli, /^skills@\d+\.\d+\.\d+$/);
});

// --- Selection -------------------------------------------------------------

const RECOMMENDED = ["setup-matt", "grilling", "triage", "setup-pstack", "tdd", "poteto-mode", "observability", "shadcn-ui", "frontend-polish", "terraform-style"];
const PLANNED = ["grilling", "setup-matt", "triage"];
/** The choice that leaves only the planning entry's three skills. */
const PLANNING = { drop: RECOMMENDED.filter((n) => !PLANNED.includes(n)) };

test("the machine gets every entry that isn't on request, in Catalog order, whatever one repository holds", () => {
  const c = validateCatalog(catalog());
  for (const choice of [undefined, null, {}]) assert.deepEqual(selectSkills(c, choice), RECOMMENDED);
});

test("selection adds packs on request, adds named skills and drops others", () => {
  const c = validateCatalog(catalog());
  const s = selectSkills(c, { packs: ["docs"], add: ["loop-me", "bro"], drop: ["triage", "tdd", ...RECOMMENDED.slice(6)] });
  assert.deepEqual(s, ["setup-matt", "grilling", "loop-me", "setup-pstack", "poteto-mode", "bro", "readme", "changelog", "adr"]);
  assert.ok(!selectSkills(c, { add: ["loop-me"], drop: ["loop-me"] }).includes("loop-me"), "a drop wins over an add");
});

test("an added name resolves to the entry that chose it, else the one entry that excluded it", () => {
  const c = validateCatalog(catalog());
  assert.equal(entryOf(c, "tdd").id, "pstack");
  assert.equal(entryOf(c, "loop-me").id, "matt");
  assert.throws(() => entryOf(c, "api-docs"), /api-docs.*"docs".*"docs2"/s);
  assert.throws(() => selectSkills(c, { add: ["api-docs"] }), /api-docs.*"docs".*"docs2"/s);
});

for (const [label, choice, message] of /** @type {const} */ ([
  ["an unknown pack", { packs: ["games"] }, /games.*planning, building, ui, infra, docs/s],
  ["an unknown added skill", { add: ["nope"] }, /nope.*grilling/s],
  ["an unknown dropped skill", { drop: ["nope"] }, /nope.*grilling/s],
  ["packs that isn't a list", { packs: "ui" }, /packs must be a list of names/],
  ["a repository's traits passed where the choice goes", TESTED, /"repository".*packs, add and drop/s],
])) {
  test(`selection refuses ${label}`, () => {
    const c = validateCatalog(catalog());
    assert.throws(() => selectSkills(c, /** @type {any} */ (choice)), (/** @type {any} */ e) => e.code === 1 && message.test(e.message));
  });
}

// --- Offer -----------------------------------------------------------------

test("the offer has one line per pack the machine gets, saying which repositories it fits, then the packs on request and the total", () => {
  const out = offerText(validateCatalog(catalog()));
  assert.deepEqual(out.trimEnd().split("\n"), [
    "Planning: mattpocock/skills, 3 skills. Grill a plan and triage issues. Fits every repository.",
    "Building: michael-denyer/pstack-claude (origin: cursor/plugins (folder pstack/)), acme/ops, 4 skills. Build and verify changes. Fits every repository; repositories with a UI or a database.",
    "UI: shadcn/ui, acme/design, 2 skills. Build interfaces. Fits repositories whose UI uses shadcn components; repositories with a UI.",
    "Infrastructure: hashicorp/agent-skills, 1 skill. Write Terraform. Fits repositories with Terraform.",
    "On request, by the name to pass with --packs: docs (Docs, 3 skills).",
    "In all: 10 skills, installed once for every repository on this machine.",
  ]);
});

test("the offer shows a pack asked for with the rest, and counts what the choice adds and drops", () => {
  const out = offerText(validateCatalog(catalog()), { choice: { packs: ["docs"], add: ["loop-me"], drop: ["triage", "tdd"] } });
  assert.match(out, /^Docs: acme\/docs, acme\/more-docs, 3 skills\. Write documentation\. Fits any repository, once you ask for it\.$/m);
  assert.doesNotMatch(out, /On request/);
  assert.match(out, /^In all: 12 skills \(added: loop-me; dropped: triage, tdd\), installed once/m);
});

test("a skill's note shows under its pack's line whenever the skill is offered, with or without --full", () => {
  const raw = catalog();
  raw.sources[3].skills[0].note = "runs the vendor's CLI unpinned.";
  raw.sources[6].skills[0].note = "only for the docs pack.";
  for (const full of [false, true]) {
    const out = offerText(validateCatalog(raw), { full });
    assert.ok(out.includes("  Note on shadcn-ui: runs the vendor's CLI unpinned.\n"), out);
    assert.ok(out.indexOf("Note on shadcn-ui") > out.indexOf("UI:"), "the note follows its pack's line");
    assert.equal(out.includes("only for the docs pack"), full, "an on-request skill's note shows with its skills, under --full");
  }
});

test("the real Catalog notes the skills that reach past the repository", { skip: NO_REAL_CATALOG }, () => {
  const out = offerText(validateCatalog(JSON.parse(fs.readFileSync(REAL_CATALOG, "utf8"))));
  assert.match(out, /^  Note on shadcn: .*shadcn@latest/m);
  assert.match(out, /^  Note on security-audit: .*home folder/m);
});

test("the offer names a source once when two of its entries apply", () => {
  const raw = catalog();
  raw.sources[2].source = "michael-denyer/pstack-claude";
  const building = offerText(validateCatalog(raw)).split("\n")[1];
  assert.equal(building.match(/michael-denyer\/pstack-claude/g)?.length, 1, building);
});

test("--full lists every chosen skill and every excluded one under its pack, each with its reason, and the on-request ones last", () => {
  const out = offerText(validateCatalog(catalog()), { full: true });
  for (const line of ["  grilling: why grilling", "  tdd: why tdd", "  left out: loop-me: not loop-me", "  left out: tdd: same name as pstack's", "  left out: bro: not bro"]) {
    assert.ok(out.includes(line + "\n"), `missing ${JSON.stringify(line)} in\n${out}`);
  }
  assert.ok(out.indexOf("grilling: why") < out.indexOf("Building:"), "a pack's skills follow its own line");
  const tail = out.slice(out.indexOf("On request"));
  for (const line of ["  readme: why readme", "  adr: why adr", "  left out: api-docs: not api-docs"]) assert.ok(tail.includes(line + "\n"), `missing ${line} in\n${tail}`);
});

// --- Plan ------------------------------------------------------------------

/** @param {Record<string, string>} pins name -> source#commit */
const lockOf = (pins) =>
  Object.fromEntries(Object.entries(pins).map(([n, p]) => [n, { source: p.split("#")[0], ref: p.split("#")[1], commit: p.split("#")[1] }]));

test("a first plan installs each group at its pin for the universal agent only, lists the setup skills and marks the selection", () => {
  const c = validateCatalog(catalog());
  const p = plan({ catalog: c, marked: [], lock: {}, selection: ["grilling", "setup-matt", "tdd", "loop-me", "setup-pstack"] });
  assert.deepEqual(p.commands, [
    addCmd(`mattpocock/skills#${A}`, ["setup-matt", "grilling", "loop-me"]),
    addCmd(`michael-denyer/pstack-claude#${B}`, ["setup-pstack", "tdd"]),
  ]);
  assert.deepEqual(p.setup, ["setup-matt", "setup-pstack"]);
  assert.deepEqual(p.marks, ["grilling", "loop-me", "setup-matt", "setup-pstack", "tdd"]);
  assert.ok(p.steps.every((s) => s.action === "install"), JSON.stringify(p.steps));
});

test("two entries pinned to the same commit of one source install in one command", () => {
  const raw = catalog();
  raw.sources[2].source = "Mattpocock/Skills";
  raw.sources[2].revision = A;
  const p = plan({ catalog: validateCatalog(raw), marked: [], lock: {}, selection: ["observability", "tdd", "grilling"] });
  assert.deepEqual(p.commands, [
    addCmd(`mattpocock/skills#${A}`, ["grilling", "observability"]),
    addCmd(`michael-denyer/pstack-claude#${B}`, ["tdd"]),
  ]);
});

test("a recorded skill at its pin is unchanged; one at an older commit moves; setup runs only when new", () => {
  const pins = { grilling: `MattPocock/skills#${A}`, "setup-pstack": `michael-denyer/pstack-claude#${C}`, tdd: `michael-denyer/pstack-claude#${C}` };
  const names = ["grilling", "setup-pstack", "tdd"];
  const p = plan({ catalog: validateCatalog(catalog()), marked: names, lock: lockOf(pins), selection: names });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "unchanged"], ["setup-pstack", "move"], ["tdd", "move"]]);
  assert.deepEqual(p.commands, [addCmd(`michael-denyer/pstack-claude#${B}`, ["setup-pstack", "tdd"])]);
  assert.deepEqual(p.setup, []);
  assert.equal(p.steps[1].from, C);
  assert.deepEqual(p.marks, names);
});

test("a skill in the store that the record doesn't list is installed again, even at its pin", () => {
  // An agent once stopped the skills CLI partway: the store held skills that nothing recorded.
  const p = plan({ catalog: validateCatalog(catalog()), marked: [], lock: lockOf({ "setup-matt": `mattpocock/skills#${A}` }), selection: ["setup-matt"] });
  assert.deepEqual(p.steps, [{ name: "setup-matt", action: "install", source: "mattpocock/skills", revision: A }]);
  assert.deepEqual(p.commands, [addCmd(`mattpocock/skills#${A}`, ["setup-matt"])]);
  assert.deepEqual(p.setup, ["setup-matt"]);
});

test("a name in force is installed again at its pin", () => {
  const pins = { grilling: `mattpocock/skills#${A}`, triage: `mattpocock/skills#${A}` };
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["grilling", "triage"], lock: lockOf(pins), selection: ["grilling", "triage"], force: ["triage"] });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action, s.from]), [["grilling", "unchanged", undefined], ["triage", "move", A]]);
  assert.deepEqual(p.commands, [addCmd(`mattpocock/skills#${A}`, ["triage"])]);
});

test("everything outside the selection leaves: the CLI removes what its lock lists, recorded or not, and a name it already lost just leaves the record", () => {
  const pins = { grilling: `mattpocock/skills#${A}`, retired: `mattpocock/skills#${A}`, stray: `someone/else#${C}` };
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["gone", "grilling", "retired"], lock: lockOf(pins), selection: ["grilling"] });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "unchanged"], ["gone", "remove"], ["retired", "remove"], ["stray", "remove"]]);
  assert.deepEqual(p.commands, [removeCmd("retired", "stray")]);
  assert.deepEqual(p.marks, ["grilling"]);
});

// --- Apply -----------------------------------------------------------------

/**
 * A stand-in for `npx -y skills@... add|remove|list`, run in the Skill Store:
 * records each add and remove, and writes skill folders and skills-lock.json
 * the way the real CLI does for the universal agent. `list --json` says
 * "modified" when a skill no longer matches the lock. `failAt` fails that add
 * or remove; `skipLock` leaves the lock alone; `content` installs other text
 * for a skill; `onDisk` writes other text than the lock's hash covers;
 * `skillPaths` records another path in the source.
 * @param {string} store
 * @param {{ failAt?: number, skipLock?: boolean, content?: Record<string, string>, onDisk?: Record<string, string>, skillPaths?: Record<string, string> }} [opts]
 */
function fakeCli(store, { failAt = -1, skipLock = false, content = {}, onDisk = {}, skillPaths = {} } = {}) {
  /** @type {{ cmd: string, args: string[], cwd: string }[]} */
  const calls = [];
  const file = path.join(store, "skills-lock.json");
  const folder = path.join(store, ".agents", "skills");
  /** @param {string} cmd @param {string[]} args @param {{ cwd: string }} opts */
  const run = (cmd, args, { cwd }) => {
    assert.equal(cwd, store, "the skills CLI runs in the store");
    const [, , verb, ...rest] = args;
    const lock = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { version: 2, skills: {} };
    if (verb === "list") {
      const list = Object.entries(lock.skills).flatMap(([name, entry]) => {
        const skillMd = path.join(folder, name, "SKILL.md");
        if (!fs.existsSync(skillMd)) return [];
        const status = hashOf(fs.readFileSync(skillMd, "utf8")) === /** @type {any} */ (entry).computedHash ? "tracked" : "modified";
        return [{ name, path: path.dirname(skillMd), scope: "project", status }];
      });
      return { status: 0, stdout: JSON.stringify(list), output: "" };
    }
    calls.push({ cmd, args, cwd });
    if (calls.length - 1 === failAt) return { status: 1, stdout: "", output: "boom from the skills CLI" };
    const after = rest.slice(rest.indexOf("--") + 1);
    if (verb === "add") {
      const [source, rev] = after[0].split("#");
      assert.deepEqual(rest.slice(rest.indexOf("-a") + 1, rest.indexOf("--skill")), ["universal"], "only the universal agent");
      for (const name of rest.slice(rest.indexOf("--skill") + 1, rest.indexOf("--"))) {
        const text = content[name] ?? skillText(name);
        if (!skipLock) lock.skills[name] = { source, ref: rev, commit: rev, sourceType: "github", skillPath: skillPaths[name] ?? `skills/${name}/SKILL.md`, computedHash: hashOf(text) };
        fs.rmSync(path.join(folder, name), { recursive: true, force: true });
        fs.mkdirSync(path.join(folder, name), { recursive: true });
        fs.writeFileSync(path.join(folder, name, "SKILL.md"), onDisk[name] ?? text);
      }
    } else {
      for (const name of after) {
        if (!skipLock) delete lock.skills[name];
        fs.rmSync(path.join(folder, name), { recursive: true, force: true });
      }
    }
    fs.writeFileSync(file, JSON.stringify(lock, null, 2) + "\n");
    return { status: 0, stdout: "", output: "" };
  };
  return { run, calls };
}

/**
 * A sandboxed machine: a home folder with a `~/.claude`, so the universal
 * skill folder and Claude Code's are the two that get links. `harnesses` names
 * other folders to make in the home folder.
 * @param {import("node:test").TestContext} t @param {{ harnesses?: string[] }} [opts]
 */
function machine(t, { harnesses = [".claude"] } = {}) {
  const { root, env } = sandboxRoot(t);
  const home = /** @type {string} */ (env.HOME);
  for (const h of harnesses) fs.mkdirSync(path.join(home, h), { recursive: true });
  const m = {
    root,
    env: /** @type {NodeJS.ProcessEnv} */ (env),
    home,
    /** Read on each use, so a test can move a path through `env` before its first run. */
    get at() {
      return machinePaths(m.env);
    },
    universal: path.join(home, ".agents", "skills"),
    claude: path.join(home, ".claude", "skills"),
    /** @param {Parameters<typeof fakeCli>[1]} [opts] */
    cli: (opts) => fakeCli(m.at.store, opts),
    /** One run with a stand-in CLI that works. @param {Partial<Parameters<typeof apply>[0]>} [over] */
    apply: (over = {}) => apply({ env: m.env, catalog: catalog(), run: m.cli().run, ...over }),
    record: () => JSON.parse(fs.readFileSync(m.at.record, "utf8")),
    lock: () => JSON.parse(fs.readFileSync(path.join(m.at.store, "skills-lock.json"), "utf8")).skills,
    /** A skill's SKILL.md in the store. @param {string} name */
    stored: (name) => path.join(m.at.storeSkills, name, "SKILL.md"),
    /** Every file and link under the sandbox, with its bytes or target. A failed run leaves empty folders, which don't count. */
    files: () => Object.fromEntries(Object.entries(snapshot(root, [])).filter(([, v]) => v !== "dir")),
  };
  return m;
}

/** A machine after a first run that installed the planning skills. */
function applied(/** @type {import("node:test").TestContext} */ t, /** @type {Parameters<typeof machine>[1]} */ opts = {}) {
  const m = machine(t, opts);
  m.apply({ choice: PLANNING });
  return m;
}

/** The fixture Catalog with the planning entry pinned to another commit. */
const moved = () => {
  const c = catalog();
  c.sources[0].revision = F;
  return c;
};

const HAND = "---\nname: grilling\n---\n\nMy own skill, written by hand.\n";
const isLink = (/** @type {string} */ p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true;
const there = (/** @type {string} */ p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;

test("a first run installs the chosen skills in the store, records them in the machine's record and names the setup skills", (t) => {
  const m = machine(t);
  const { run, calls } = m.cli();
  const r = apply({ env: m.env, catalog: catalog(), choice: PLANNING, run });
  assert.deepEqual(calls.map((c) => [c.cmd, ...c.args]), [["npx", "-y", "skills@1.10.1", ...addCmd(`mattpocock/skills#${A}`, ["setup-matt", "grilling", "triage"])]]);
  for (const n of PLANNED) assert.equal(fs.readFileSync(m.stored(n), "utf8"), skillText(n));
  assert.deepEqual(m.record(), {
    schema: 1,
    skills: {
      choice: { packs: [], add: [], drop: PLANNING.drop },
      installed: PLANNED,
      sources: Object.fromEntries(PLANNED.map((n) => [n, { source: "mattpocock/skills", commit: A }])),
      links: { [m.universal]: PLANNED, [m.claude]: PLANNED },
    },
  });
  assert.deepEqual(r.installed, PLANNED);
  assert.deepEqual(r.setup, ["setup-matt"]);
  const out = r.lines.join("\n");
  assert.match(out, new RegExp(`grilling: installed at ${A.slice(0, 7)}`));
  assert.match(out, /^Linked for your coding agents in ~\/\.agents\/skills, ~\/\.claude\/skills\.$/m);
  assert.match(out, /^Run these setup skills now: setup-matt$/m);
  assert.equal(r.lines.at(-1), "Done: the skills step finished.", "it ends with one line saying it finished");
});

test("a machine with no record and no choice gets the recommended skills", (t) => {
  const m = machine(t);
  const r = m.apply();
  assert.deepEqual(r.installed, [...RECOMMENDED].sort());
  assert.deepEqual(r.setup, ["setup-matt", "setup-pstack"]);
  assert.deepEqual(m.record().skills.choice, { packs: [], add: [], drop: [] });
});

test("apply reads the skill list from Metastack's own folder when none is passed", { skip: NO_REAL_CATALOG }, (t) => {
  const m = machine(t);
  const { run, calls } = m.cli({ failAt: 0 });
  assert.throws(() => apply({ env: m.env, pkg: PACKAGE, run }), /boom/);
  const real = JSON.parse(fs.readFileSync(REAL_CATALOG, "utf8"));
  assert.equal(calls[0].args.at(-1), `${real.sources[0].source}#${real.sources[0].revision}`);
});

test("the record's other keys are kept as they were, on a first run and a later one", (t) => {
  const m = machine(t);
  const others = { revision: "0.2.0", choices: { "commit-approval": "maintainer" }, guide: { files: ["/x/CLAUDE.md"] }, wired: { hooksPath: "/x/hooks" } };
  fs.mkdirSync(path.dirname(m.at.record), { recursive: true });
  fs.writeFileSync(m.at.record, JSON.stringify({ schema: 1, ...others }));
  for (const c of [catalog(), moved()]) {
    m.apply({ catalog: c, choice: PLANNING });
    const { skills, schema, ...rest } = m.record();
    assert.deepEqual(rest, others);
    assert.equal(schema, 1);
    assert.deepEqual(skills.installed, PLANNED);
  }
});

test("a later run with no choice uses the recorded one: it moves pins and removes what the skill list dropped", (t) => {
  const m = applied(t);
  const next = moved();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  const { run, calls } = m.cli();
  const r = apply({ env: m.env, catalog: next, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("triage"), addCmd(`mattpocock/skills#${F}`, ["setup-matt", "grilling"])]);
  assert.deepEqual(m.record().skills.installed, ["grilling", "setup-matt"]);
  assert.deepEqual(m.record().skills.choice.drop, PLANNING.drop);
  assert.equal(m.lock().grilling.commit, F);
  assert.equal(m.record().skills.sources.grilling.commit, F);
  assert.match(r.lines.join("\n"), new RegExp(`grilling: moved from ${A.slice(0, 7)} to ${F.slice(0, 7)}`));
  assert.match(r.lines.join("\n"), /triage: removed/);
  assert.deepEqual(r.setup, [], "a setup skill that only moved isn't run again");
  assert.doesNotMatch(r.lines.join("\n"), /Run these setup skills/);
});

test("a later run removes a skill the skill list moved to its exclusions, and keeps an excluded one the maintainer added", (t) => {
  const m = machine(t);
  const choice = { packs: [], add: ["loop-me"], drop: PLANNING.drop };
  m.apply({ choice });
  assert.deepEqual(m.record().skills.installed, ["grilling", "loop-me", "setup-matt", "triage"]);

  const next = catalog();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  next.sources[0].excluded.push(left("triage", "replaced upstream"));
  const { run, calls } = m.cli();
  const r = apply({ env: m.env, catalog: next, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("triage")]);
  assert.deepEqual(m.record().skills.installed, ["grilling", "loop-me", "setup-matt"]);
  assert.deepEqual(m.record().skills.choice, choice);
  assert.match(r.lines.join("\n"), /loop-me: unchanged/);
});

test("a later run installs a skill the new skill list chooses, but not one the maintainer dropped", (t) => {
  const m = machine(t);
  m.apply({ choice: { drop: [...PLANNING.drop, "grilling"] } });
  const next = catalog();
  next.sources[0].skills.push(skill("diagnosing-bugs"));
  const { run, calls } = m.cli();
  apply({ env: m.env, catalog: next, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [addCmd(`mattpocock/skills#${A}`, ["diagnosing-bugs"])]);
  assert.deepEqual(m.record().skills.installed, ["diagnosing-bugs", "setup-matt", "triage"]);
  assert.ok(isLink(path.join(m.claude, "diagnosing-bugs")));
});

test("a new choice replaces the recorded one", (t) => {
  const m = applied(t);
  const choice = { packs: ["docs"], drop: RECOMMENDED };
  const r = m.apply({ choice });
  assert.deepEqual(r.installed, ["adr", "changelog", "readme"]);
  assert.deepEqual(m.record().skills.choice, { packs: ["docs"], add: [], drop: RECOMMENDED });
  assert.deepEqual(fs.readdirSync(m.claude).sort(), ["adr", "changelog", "readme"]);
});

test("a later run forgets a recorded choice that names a skill the skill list no longer has, and says so", (t) => {
  const m = machine(t);
  m.apply({ choice: { add: ["loop-me"], drop: [...PLANNING.drop, "bro"] } });
  const next = catalog();
  next.sources[0].excluded = next.sources[0].excluded.filter((s) => s.name !== "loop-me");
  next.sources[1].excluded = [];
  const r = m.apply({ catalog: next });
  assert.deepEqual(m.record().skills.choice, { packs: [], add: [], drop: PLANNING.drop });
  assert.ok(!m.record().skills.installed.includes("loop-me"));
  assert.match(r.lines.join("\n"), /loop-me.*no longer in Metastack's skill list/);
  assert.match(r.lines.join("\n"), /bro.*no longer in Metastack's skill list/);
});

// --- Apply: links ------------------------------------------------------------

test("each skill is linked, by full path, into the skill folder of every coding agent found on the machine", (t) => {
  const m = machine(t, { harnesses: [".claude", ".codex", ".copilot"] });
  m.apply({ choice: PLANNING });
  const copilot = path.join(m.home, ".copilot", "skills");
  for (const folder of [m.universal, m.claude, copilot]) {
    for (const n of PLANNED) {
      assert.equal(fs.readlinkSync(path.join(folder, n)), path.join(m.at.storeSkills, n), `${folder}/${n}`);
      assert.equal(fs.readFileSync(path.join(folder, n, "SKILL.md"), "utf8"), skillText(n));
    }
  }
  assert.deepEqual(Object.keys(m.record().skills.links).sort(), [m.universal, m.claude, copilot].sort());
  assert.ok(!there(path.join(m.home, ".cursor")), "a coding agent that isn't on the machine gets no folder");
  assert.ok(!there(path.join(m.home, ".codex", "skills")), "Codex reads the universal folder");
});

test("a second run changes nothing: no command, no file, no link remade", (t) => {
  const m = applied(t);
  const link = path.join(m.claude, "grilling");
  const before = { files: m.files(), link: fs.lstatSync(link), record: fs.statSync(m.at.record).mtimeMs };
  const { run, calls } = m.cli();
  const r = apply({ env: m.env, catalog: catalog(), run });
  assert.deepEqual(calls, []);
  assert.deepEqual(m.files(), before.files);
  assert.equal(fs.lstatSync(link).ino, before.link.ino, "the link is the one the first run made");
  assert.equal(fs.statSync(m.at.record).mtimeMs, before.record, "the record isn't written again");
  assert.match(r.lines.join("\n"), new RegExp(`grilling: unchanged at ${A.slice(0, 7)}`));
  assert.deepEqual(r.installed, PLANNED);
});

test("something already at a link's place is the maintainer's: it is left alone and reported, and never removed", (t) => {
  const m = machine(t);
  const own = path.join(m.claude, "grilling", "SKILL.md");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, HAND);
  const elsewhere = path.join(m.root, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(m.universal, { recursive: true });
  fs.symlinkSync(elsewhere, path.join(m.universal, "triage"));

  const r = m.apply({ choice: PLANNING });
  assert.deepEqual(r.installed, PLANNED, "the store still gets the skill, for the other folders");
  assert.equal(fs.readFileSync(own, "utf8"), HAND);
  assert.ok(!isLink(path.join(m.claude, "grilling")));
  assert.equal(fs.readlinkSync(path.join(m.universal, "triage")), elsewhere);
  assert.equal(fs.readlinkSync(path.join(m.universal, "grilling")), path.join(m.at.storeSkills, "grilling"));
  assert.deepEqual(m.record().skills.links, { [m.universal]: ["grilling", "setup-matt"], [m.claude]: ["setup-matt", "triage"] });
  assert.match(r.lines.join("\n"), /^  grilling: kept as yours in ~\/\.claude\/skills: /m);
  assert.match(r.lines.join("\n"), /^  triage: kept as yours in ~\/\.agents\/skills: /m);

  m.apply({ choice: { drop: [...PLANNING.drop, "grilling", "triage"] } });
  assert.equal(fs.readFileSync(own, "utf8"), HAND);
  assert.equal(fs.readlinkSync(path.join(m.universal, "triage")), elsewhere);
  assert.ok(!there(path.join(m.universal, "grilling")), "Metastack's own link is gone");
  assert.ok(!there(path.join(m.claude, "triage")));
});

test("dropping a skill removes its links, and only those", (t) => {
  const m = applied(t);
  const { run, calls } = m.cli();
  apply({ env: m.env, catalog: catalog(), choice: { drop: [...PLANNING.drop, "triage"] }, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("triage")]);
  for (const folder of [m.universal, m.claude]) assert.deepEqual(fs.readdirSync(folder).sort(), ["grilling", "setup-matt"]);
  assert.deepEqual(m.record().skills.links, { [m.universal]: ["grilling", "setup-matt"], [m.claude]: ["grilling", "setup-matt"] });
});

test("a dangling link into the store for a skill no longer installed is removed; a dangling link to anywhere else stays", (t) => {
  const m = applied(t);
  fs.symlinkSync(path.join(m.at.storeSkills, "retired"), path.join(m.claude, "retired"));
  fs.symlinkSync(path.join(m.root, "nowhere"), path.join(m.claude, "theirs"));
  m.apply();
  assert.ok(!there(path.join(m.claude, "retired")));
  assert.ok(isLink(path.join(m.claude, "theirs")));
});

test("a coding agent that appears later gets its links on the next run, with nothing installed again", (t) => {
  const m = applied(t, { harnesses: [] });
  assert.deepEqual(Object.keys(m.record().skills.links), [m.universal]);
  fs.mkdirSync(path.join(m.home, ".cursor"));
  const { run, calls } = m.cli();
  apply({ env: m.env, catalog: catalog(), run });
  assert.deepEqual(calls, []);
  const cursor = path.join(m.home, ".cursor", "skills");
  assert.deepEqual(fs.readdirSync(cursor).sort(), PLANNED);
  assert.deepEqual(m.record().skills.links[cursor], PLANNED);
});

test("a coding agent no longer on the machine loses the links its folder got, and keeps the rest of the folder", (t) => {
  const m = machine(t, { harnesses: [] });
  m.env.CLAUDE_CONFIG_DIR = path.join(m.root, "claude-config");
  fs.mkdirSync(m.env.CLAUDE_CONFIG_DIR);
  m.apply({ choice: PLANNING });
  const folder = path.join(m.env.CLAUDE_CONFIG_DIR, "skills");
  assert.deepEqual(fs.readdirSync(folder).sort(), PLANNED);
  fs.mkdirSync(path.join(folder, "own"));

  delete m.env.CLAUDE_CONFIG_DIR;
  m.apply();
  assert.deepEqual(fs.readdirSync(folder), ["own"]);
  assert.deepEqual(Object.keys(m.record().skills.links), [m.universal]);
});

/** A machine with Claude Code and Antigravity, whose skill folder gets real copies. */
function withAntigravity(/** @type {import("node:test").TestContext} */ t) {
  const m = machine(t, { harnesses: [".claude", ".gemini/config"] });
  return Object.assign(m, { antigravity: path.join(m.home, ".gemini", "config", "skills") });
}
const isFolder = (/** @type {string} */ p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory() === true;

test("Antigravity's skill folder gets a real copy of each skill, since it refuses a skill behind a link, and a second run leaves the copies alone", (t) => {
  const m = withAntigravity(t);
  const r = m.apply({ choice: PLANNING });
  for (const n of PLANNED) {
    assert.ok(isFolder(path.join(m.antigravity, n)), `${n} is a real folder`);
    assert.equal(fs.readFileSync(path.join(m.antigravity, n, "SKILL.md"), "utf8"), skillText(n));
    assert.ok(isLink(path.join(m.claude, n)), "every other coding agent still gets a link");
  }
  assert.deepEqual(m.record().skills.links[m.antigravity], PLANNED);
  assert.match(r.lines.join("\n"), /^Linked for your coding agents in ~\/\.agents\/skills, ~\/\.claude\/skills\.$/m);
  assert.match(r.lines.join("\n"), /^Copied into ~\/\.gemini\/config\/skills, whose coding agent doesn't read a skill through a link\.$/m);

  const before = m.files();
  m.apply();
  assert.deepEqual(m.files(), before);
});

test("a copy follows its skill: remade when the skill moves to a new pin or the copy is deleted, removed when the skill is dropped", (t) => {
  const m = withAntigravity(t);
  m.apply({ choice: PLANNING });
  fs.rmSync(path.join(m.antigravity, "triage"), { recursive: true });
  m.apply({ catalog: moved() });
  for (const n of PLANNED) {
    assert.equal(fs.readFileSync(path.join(m.antigravity, n, "SKILL.md"), "utf8"), fs.readFileSync(m.stored(n), "utf8"), n);
  }

  m.apply({ catalog: moved(), choice: { drop: [...PLANNING.drop, "triage"] } });
  assert.deepEqual(fs.readdirSync(m.antigravity).sort(), ["grilling", "setup-matt"]);
});

test("a copy the maintainer changed is theirs from then on: left alone and reported, like any skill of their own", (t) => {
  const m = withAntigravity(t);
  m.apply({ choice: PLANNING });
  fs.appendFileSync(path.join(m.antigravity, "grilling", "SKILL.md"), "mine\n");
  fs.mkdirSync(path.join(m.antigravity, "own"));
  const r = m.apply();
  assert.match(fs.readFileSync(path.join(m.antigravity, "grilling", "SKILL.md"), "utf8"), /mine\n$/);
  assert.match(r.lines.join("\n"), /grilling: kept as yours in ~\/\.gemini\/config\/skills/);
  assert.deepEqual(m.record().skills.links[m.antigravity], ["setup-matt", "triage"]);
  assert.ok(isFolder(path.join(m.antigravity, "own")));
});

test("Antigravity gets a real copy of Metastack itself in place of the skills CLI's link, and a metastack that isn't this one stays", (t) => {
  const m = withAntigravity(t);
  const pkg = path.join(m.home, ".agents", "skills", "metastack");
  fs.mkdirSync(path.join(pkg, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "SKILL.md"), "---\nname: metastack\n---\n");
  fs.writeFileSync(path.join(pkg, "scripts", "run.mjs"), "// 1\n");
  fs.mkdirSync(m.antigravity, { recursive: true });
  fs.symlinkSync("../../../.agents/skills/metastack", path.join(m.antigravity, "metastack"));

  m.apply({ choice: PLANNING, pkg });
  const copy = path.join(m.antigravity, "metastack");
  assert.ok(isFolder(copy));
  assert.equal(fs.readFileSync(path.join(copy, "scripts", "run.mjs"), "utf8"), "// 1\n");

  fs.writeFileSync(path.join(pkg, "scripts", "run.mjs"), "// 2\n");
  m.apply({ pkg });
  assert.equal(fs.readFileSync(path.join(copy, "scripts", "run.mjs"), "utf8"), "// 2\n", "an update reaches the copy");
  assert.ok(isLink(path.join(m.claude, "grilling")));

  const other = withAntigravity(t);
  fs.mkdirSync(path.join(other.antigravity, "metastack"), { recursive: true });
  fs.writeFileSync(path.join(other.antigravity, "metastack", "SKILL.md"), "theirs\n");
  other.apply({ choice: PLANNING, pkg });
  assert.equal(fs.readFileSync(path.join(other.antigravity, "metastack", "SKILL.md"), "utf8"), "theirs\n");
});

test("the machine check names a copy that is gone or changed, and removing Metastack takes its copies and leaves a changed one", (t) => {
  const m = withAntigravity(t);
  m.apply({ choice: PLANNING, pkg: PACKAGE });
  fs.writeFileSync(m.at.record, JSON.stringify({ ...m.record(), pkg: PACKAGE, revision: "0.0.0", wired: {} }));
  /** @type {string[]} */ const lines = [];
  const check = () => {
    lines.length = 0;
    checkMachine({ env: m.env, log: (l) => lines.push(l) });
    return lines.join("\n");
  };
  assert.match(check(), /^ok     3 skills, linked for your coding agents$/m);

  fs.rmSync(path.join(m.antigravity, "metastack"), { recursive: true });
  assert.match(check(), /^wrong  3 skills, linked for your coding agents: .*\.gemini\/config\/skills\/metastack is missing, or no longer the copy Metastack made/m, "Metastack's own copy is checked too");
  m.apply({ pkg: PACKAGE });
  assert.match(check(), /^ok     3 skills, linked for your coding agents$/m, "and a run makes it again");

  fs.appendFileSync(path.join(m.antigravity, "grilling", "SKILL.md"), "mine\n");
  assert.match(check(), /^wrong  3 skills, linked for your coding agents: .*\.gemini\/config\/skills\/grilling is missing, or no longer the copy Metastack made/m);

  removeMachine({ env: m.env, log: () => {} });
  assert.deepEqual(fs.readdirSync(m.antigravity), ["grilling"], "the changed copy is the maintainer's");
  assert.deepEqual(fs.readdirSync(m.claude), []);
});

test("a copy that fails partway leaves what was there, and the next run finishes it", (t) => {
  const m = withAntigravity(t);
  m.apply({ choice: PLANNING });
  const locked = path.join(m.at.storeSkills, "triage", "zz-locked.md");
  fs.writeFileSync(locked, "x\n");
  fs.chmodSync(locked, 0o000);
  t.after(() => fs.existsSync(locked) && fs.chmodSync(locked, 0o644));
  assert.throws(() => m.apply());
  assert.deepEqual(fs.readdirSync(path.join(m.antigravity, "triage")).sort(), [".metastack-copy", "SKILL.md"], "the old copy is whole");

  fs.chmodSync(locked, 0o644);
  m.apply();
  assert.equal(fs.readFileSync(path.join(m.antigravity, "triage", "zz-locked.md"), "utf8"), "x\n");
  assert.deepEqual(fs.readdirSync(m.antigravity).sort(), PLANNED, "nothing half-made is left behind");
  assert.deepEqual(m.record().skills.links[m.antigravity], PLANNED);
});

test("a skill that holds a link is copied as plain files, and the copy counts as current", (t) => {
  const m = withAntigravity(t);
  m.apply({ choice: PLANNING });
  fs.symlinkSync("SKILL.md", path.join(m.at.storeSkills, "triage", "alias.md"));
  fs.symlinkSync(".", path.join(m.at.storeSkills, "triage", "loop"));
  m.apply();
  const alias = path.join(m.antigravity, "triage", "alias.md");
  assert.ok(fs.lstatSync(alias).isFile(), "a link to a file becomes that file");
  assert.equal(fs.readFileSync(alias, "utf8"), skillText("triage"));
  assert.ok(!fs.existsSync(path.join(m.antigravity, "triage", "loop")), "a link to a folder is left out");
  const made = fs.statSync(alias).ino;
  m.apply();
  assert.equal(fs.statSync(alias).ino, made, "a second run doesn't copy it again");
});

test("Finder's .DS_Store in a copy doesn't make it the maintainer's, and an unchanged copy under another name is theirs", (t) => {
  const m = withAntigravity(t);
  m.apply({ choice: PLANNING });
  fs.writeFileSync(path.join(m.antigravity, "triage", ".DS_Store"), "finder\n");
  fs.cpSync(path.join(m.antigravity, "grilling"), path.join(m.antigravity, "my-grilling"), { recursive: true });
  fs.writeFileSync(path.join(m.at.storeSkills, "triage", "extra.md"), "new\n");
  const r = m.apply();
  assert.equal(fs.readFileSync(path.join(m.antigravity, "triage", "extra.md"), "utf8"), "new\n", "the copy still follows the store");
  assert.doesNotMatch(r.lines.join("\n"), /triage: kept as yours/);
  assert.ok(isFolder(path.join(m.antigravity, "my-grilling")), "the maintainer's duplicate stays");
});

test("one folder under two names, one of them Antigravity's, gets copies once and a second run changes nothing", (t) => {
  const m = machine(t, { harnesses: [".claude"] });
  fs.mkdirSync(path.join(m.home, ".gemini", "config"), { recursive: true });
  fs.mkdirSync(m.claude, { recursive: true });
  const antigravity = path.join(m.home, ".gemini", "config", "skills");
  fs.symlinkSync(m.claude, antigravity);
  m.apply({ choice: PLANNING, pkg: PACKAGE });
  for (const n of PLANNED) assert.ok(isFolder(path.join(m.claude, n)), `${n} is a real copy under both names`);
  const made = fs.statSync(path.join(m.claude, "triage", "SKILL.md")).ino;
  m.apply({ pkg: PACKAGE });
  assert.equal(fs.statSync(path.join(m.claude, "triage", "SKILL.md")).ino, made);

  fs.writeFileSync(m.at.record, JSON.stringify({ ...m.record(), pkg: PACKAGE, revision: "0.0.0", wired: {} }));
  /** @type {string[]} */ const lines = [];
  checkMachine({ env: m.env, log: (l) => lines.push(l) });
  assert.match(lines.join("\n"), /^ok     3 skills, linked for your coding agents$/m);
  removeMachine({ env: m.env, log: () => {} });
  assert.deepEqual(fs.readdirSync(m.claude), [], "remove takes each copy once, and finishes");
});

test("two skill folders that are one folder under two names get one set of links", (t) => {
  const m = machine(t);
  fs.mkdirSync(m.universal, { recursive: true });
  fs.symlinkSync(m.universal, m.claude);
  m.apply({ choice: PLANNING });
  assert.deepEqual(fs.readdirSync(m.universal).sort(), PLANNED);
  assert.ok(isLink(m.claude), "the maintainer's link between the two folders stays");
  assert.equal(fs.readlinkSync(path.join(m.universal, "triage")), path.join(m.at.storeSkills, "triage"));
});

test("a folder that can't be linked fails the run after the record is written, and the next run finishes it", (t) => {
  const m = machine(t);
  fs.writeFileSync(m.claude, "not a folder\n");
  assert.throws(() => m.apply({ choice: PLANNING }), (/** @type {any} */ e) => e.code === 1 && /installed in ~\/\.metastack\/store, but these folders couldn't be linked:\n  ~\/\.claude\/skills: /.test(e.message));
  assert.deepEqual(m.record().skills.installed, PLANNED);
  assert.deepEqual(m.record().skills.links, { [m.universal]: PLANNED });

  fs.rmSync(m.claude);
  const { run, calls } = m.cli();
  apply({ env: m.env, catalog: catalog(), run });
  assert.deepEqual(calls, [], "the store was already right");
  assert.deepEqual(fs.readdirSync(m.claude).sort(), PLANNED);
});

test("METASTACK_HOME moves the store and the record, and the home folder gets nothing but links", (t) => {
  const m = machine(t);
  m.env.METASTACK_HOME = path.join(m.root, "ms");
  m.apply({ choice: PLANNING });
  assert.ok(!there(path.join(m.home, ".metastack")));
  assert.deepEqual(m.record().skills.installed, PLANNED);
  assert.deepEqual(fs.readdirSync(m.root).sort(), ["home", "ms", "tmp"], "nothing is written beside the two");
  assert.deepEqual(fs.readdirSync(path.join(m.root, "ms")).sort(), ["machine.json", "store"]);
  const inHome = Object.entries(snapshot(m.home, [])).filter(([, v]) => v !== "dir");
  assert.equal(inHome.length, 6);
  for (const [p, v] of inHome) assert.equal(v, `link:${path.join(m.root, "ms", "store", ".agents", "skills", path.basename(p))}`, p);
});

// --- Apply: safety ---------------------------------------------------------

test("a run stops at the first failing command, with the store as it was and nothing recorded or linked", (t) => {
  const m = machine(t);
  const before = m.files();
  const { run, calls } = m.cli({ failAt: 0 });
  assert.throws(() => apply({ env: m.env, catalog: catalog(), run }), (/** @type {any} */ e) => e.code === 1 && /boom from the skills CLI/.test(e.message) && /back as it was/.test(e.message));
  assert.equal(calls.length, 1);
  assert.deepEqual(m.files(), before);
  assert.ok(!there(m.at.record));
});

test("apply refuses to record a skill the CLI said it installed but the lock doesn't show", (t) => {
  const m = machine(t);
  const { run } = m.cli({ skipLock: true });
  assert.throws(() => apply({ env: m.env, catalog: catalog(), choice: PLANNING, run }), /grilling: skills-lock\.json shows nothing/);
  assert.deepEqual(m.files(), {});
});

for (const [label, fault, message] of /** @type {const} */ ([
  ["with other content than the reviewed computedHash", { content: { grilling: "---\nname: grilling\n---\nsomething else\n" } }, /grilling: its content at f{7} isn't what Metastack's skill list reviewed/],
  ["from another path than the skill list's", { skillPaths: { grilling: "skills/elsewhere/SKILL.md" } }, /grilling: installed from skills\/elsewhere\/SKILL\.md, not skills\/grilling\/SKILL\.md/],
  ["with files that differ from the lock's computedHash", { onDisk: { grilling: "---\nname: grilling\n---\nsomething else\n" } }, /grilling: its files don't match skills-lock\.json/],
])) {
  test(`a skill installed ${label} is undone: store, record and links as before`, (t) => {
    const m = applied(t);
    const before = m.files();
    const { run } = m.cli(fault);
    assert.throws(() => apply({ env: m.env, catalog: moved(), run }), (/** @type {any} */ e) => e.code === 1 && message.test(e.message) && /back as it was/.test(e.message));
    assert.deepEqual(m.files(), before);
  });
}

test("a run whose add fails after its remove puts the removed skill back", (t) => {
  const m = applied(t);
  const before = m.files();
  const next = moved();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  const { run, calls } = m.cli({ failAt: 1 });
  assert.throws(() => apply({ env: m.env, catalog: next, run }), (/** @type {any} */ e) => e.code === 1 && /boom/.test(e.message) && /back as it was/.test(e.message));
  assert.deepEqual(calls.map((c) => c.args[2]), ["remove", "add"]);
  assert.deepEqual(m.files(), before);
  assert.equal(fs.readFileSync(path.join(m.claude, "triage", "SKILL.md"), "utf8"), skillText("triage"), "its link works again");
});

test("apply refuses a record that lists a name the skills CLI would read as an option, and runs nothing", (t) => {
  const m = applied(t);
  const rec = m.record();
  rec.skills.installed.push("--all");
  fs.writeFileSync(m.at.record, JSON.stringify(rec, null, 2) + "\n");
  const before = m.files();
  const { run, calls } = m.cli();
  assert.throws(() => apply({ env: m.env, catalog: catalog(), run }), (/** @type {any} */ e) => e.code === 1 && /machine\.json: skills\.installed.*"--all"/s.test(e.message));
  assert.equal(calls.length, 0);
  assert.deepEqual(m.files(), before);
});

test("a skill the store holds but the record doesn't list was left by a run that never finished: it is installed again and checked, or removed", (t) => {
  const m = machine(t);
  fs.mkdirSync(m.at.store, { recursive: true });
  const partial = m.cli({ content: { grilling: "half written\n" } });
  partial.run("npx", ["-y", "skills@1.10.1", ...addCmd(`mattpocock/skills#${A}`, ["grilling"])], { cwd: m.at.store });
  partial.run("npx", ["-y", "skills@1.10.1", ...addCmd(`michael-denyer/pstack-claude#${B}`, ["bro"])], { cwd: m.at.store });

  const { run, calls } = m.cli();
  const r = apply({ env: m.env, catalog: catalog(), choice: PLANNING, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("bro"), addCmd(`mattpocock/skills#${A}`, ["setup-matt", "grilling", "triage"])]);
  assert.equal(fs.readFileSync(m.stored("grilling"), "utf8"), skillText("grilling"));
  assert.deepEqual(r.installed, PLANNED);
  assert.match(r.lines.join("\n"), /grilling: installed at a{7}/);
});

test("a skill whose files were deleted from the store is installed again, so its links work", (t) => {
  const m = applied(t);
  fs.rmSync(path.join(m.at.storeSkills, "triage"), { recursive: true });
  const { run, calls } = m.cli();
  const r = apply({ env: m.env, catalog: catalog(), run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [addCmd(`mattpocock/skills#${A}`, ["triage"])]);
  assert.equal(fs.readFileSync(path.join(m.claude, "triage", "SKILL.md"), "utf8"), skillText("triage"));
  assert.match(r.lines.join("\n"), /triage: installed again at a{7}: its files were missing/);
});

// --- Apply: edited skills ----------------------------------------------------

test("a run stops on a skill edited since it was installed, naming where it is, and changes nothing", (t) => {
  const m = applied(t);
  // A coding agent edits a skill where it reads it: through the link, in the store.
  fs.writeFileSync(path.join(m.claude, "grilling", "SKILL.md"), "---\nname: grilling\n---\nmy edits\n");
  const before = m.files();
  const { run, calls } = m.cli();
  assert.throws(
    () => apply({ env: m.env, catalog: moved(), run }),
    (/** @type {any} */ e) => e.code === 3 && /grilling: ~\/\.metastack\/store\/\.agents\/skills\/grilling\n/.test(e.message) && /--take grilling/.test(e.message) && /--keep grilling/.test(e.message),
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(m.files(), before);
  assert.match(fs.readFileSync(m.stored("grilling"), "utf8"), /my edits/);
});

test("a skill the CLI calls missing while its folder is there counts as edited", (t) => {
  // The real CLI lists a skill whose SKILL.md lost its front matter as "missing". Taken for unedited,
  // the next run would overwrite the maintainer's text.
  const m = applied(t);
  const { run } = m.cli();
  /** @type {typeof run} */
  const missing = (cmd, args, o) => {
    const r = run(cmd, args, o);
    if (!args.includes("list")) return r;
    const list = JSON.parse(r.stdout).map((/** @type {any} */ x) => (x.name === "triage" ? { ...x, path: null, status: "missing" } : x));
    return { ...r, stdout: JSON.stringify(list), output: JSON.stringify(list) };
  };
  assert.throws(() => apply({ env: m.env, catalog: catalog(), run: missing }), (/** @type {any} */ e) => e.code === 3 && /triage: ~\/\.metastack\/store\/\.agents\/skills\/triage\n/.test(e.message));
});

test("--take installs Metastack's version over the edits; --keep hands the edited skill to the maintainer and stops installing it", (t) => {
  const m = applied(t);
  fs.writeFileSync(m.stored("grilling"), "edited\n");
  fs.writeFileSync(m.stored("triage"), "mine now\n");
  const { run, calls } = m.cli();
  const r = apply({ env: m.env, catalog: catalog(), run, take: ["grilling"], keep: ["triage"] });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("triage"), addCmd(`mattpocock/skills#${A}`, ["grilling"])]);
  assert.equal(fs.readFileSync(m.stored("grilling"), "utf8"), skillText("grilling"));
  for (const folder of [m.universal, m.claude]) {
    assert.ok(!isLink(path.join(folder, "triage")), `${folder}/triage is a folder of the maintainer's own`);
    assert.equal(fs.readFileSync(path.join(folder, "triage", "SKILL.md"), "utf8"), "mine now\n");
  }
  assert.ok(!there(path.join(m.at.storeSkills, "triage")), "the store no longer holds it");
  assert.equal(m.lock().triage, undefined);
  const rec = m.record().skills;
  assert.deepEqual(rec.installed, ["grilling", "setup-matt"]);
  assert.deepEqual(rec.choice.drop, [...PLANNING.drop, "triage"]);
  assert.deepEqual(rec.links, { [m.universal]: ["grilling", "setup-matt"], [m.claude]: ["grilling", "setup-matt"] });
  const out = r.lines.join("\n");
  assert.match(out, /grilling: installed again at a{7}, replacing your edits/);
  assert.match(out, /triage: kept as yours: your edited copy is now your own folder in ~\/\.agents\/skills, ~\/\.claude\/skills, and Metastack no longer installs it/);
  assert.doesNotMatch(out, /triage: removed/);

  const later = m.cli();
  const again = apply({ env: m.env, catalog: moved(), run: later.run });
  assert.ok(later.calls.every((c) => !c.args.includes("triage")));
  assert.equal(fs.readFileSync(path.join(m.claude, "triage", "SKILL.md"), "utf8"), "mine now\n");
  assert.doesNotMatch(again.lines.join("\n"), /triage/);
});

test("--keep puts the edited copy only where Metastack's link was, or nothing was", (t) => {
  const m = applied(t);
  fs.rmSync(path.join(m.claude, "triage"));
  fs.mkdirSync(path.join(m.claude, "triage"));
  fs.writeFileSync(path.join(m.claude, "triage", "SKILL.md"), HAND);
  fs.rmSync(path.join(m.universal, "triage"));
  fs.writeFileSync(m.stored("triage"), "mine now\n");
  const r = m.apply({ keep: ["triage"] });
  assert.equal(fs.readFileSync(path.join(m.claude, "triage", "SKILL.md"), "utf8"), HAND);
  assert.equal(fs.readFileSync(path.join(m.universal, "triage", "SKILL.md"), "utf8"), "mine now\n");
  assert.match(r.lines.join("\n"), /triage: kept as yours: your edited copy is now your own folder in ~\/\.agents\/skills, and/);
});

test("--keep is refused, with nothing changed, when every skill folder already holds the maintainer's own skill of that name", (t) => {
  const m = applied(t);
  for (const folder of [m.universal, m.claude]) {
    fs.rmSync(path.join(folder, "triage"));
    fs.mkdirSync(path.join(folder, "triage"));
    fs.writeFileSync(path.join(folder, "triage", "SKILL.md"), HAND);
  }
  fs.writeFileSync(m.stored("triage"), "mine now\n");
  const before = m.files();
  const { run, calls } = m.cli();
  assert.throws(() => apply({ env: m.env, catalog: catalog(), run, keep: ["triage"] }), (/** @type {any} */ e) => e.code === 1 && /--keep triage has nowhere to put your edited copy/.test(e.message) && /--take triage/.test(e.message));
  assert.equal(calls.length, 0);
  assert.deepEqual(m.files(), before);
});

for (const [label, over, message] of /** @type {const} */ ([
  ["--keep for a skill with no edits", { keep: ["grilling"] }, /grilling has no edits/],
  ["--take for a skill with no edits", { take: ["grilling"] }, /grilling has no edits/],
])) {
  test(`${label} is refused`, (t) => {
    const m = applied(t);
    const { run, calls } = m.cli();
    assert.throws(() => apply({ env: m.env, catalog: catalog(), run, ...over }), (/** @type {any} */ e) => e.code === 1 && message.test(e.message));
    assert.equal(calls.length, 0);
  });
}

test("a skill named in both --take and --keep is refused", (t) => {
  const m = applied(t);
  fs.writeFileSync(m.stored("grilling"), "edited\n");
  assert.throws(() => m.apply({ take: ["grilling"], keep: ["grilling"] }), (/** @type {any} */ e) => e.code === 1 && /both --take and --keep/.test(e.message));
  assert.equal(fs.readFileSync(m.stored("grilling"), "utf8"), "edited\n");
});

// --- The script ------------------------------------------------------------

/** Runs the script outside any repository, in a sandboxed machine. @param {ReturnType<typeof machine>} m @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
function script(m, args, env = m.env) {
  const file = path.join(m.root, "catalog.json");
  fs.writeFileSync(file, JSON.stringify(catalog()));
  return spawnSync(process.execPath, [SCRIPT, args[0], "--catalog", file, ...args.slice(1)], { cwd: m.root, env, encoding: "utf8" });
}

test("the script's offer needs no repository: it reads the --catalog file, its flags, and otherwise the recorded choice", (t) => {
  const m = machine(t);
  const plain = script(m, ["offer"]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /^UI: shadcn\/ui/m);
  assert.match(plain.stdout, /^In all: 10 skills, /m);
  assert.doesNotMatch(plain.stdout, /grilling/);

  const asked = script(m, ["offer", "--full", "--packs", "docs", "--drop", "triage,tdd", "--drop", "shadcn-ui"]);
  assert.equal(asked.status, 0, asked.stderr);
  assert.match(asked.stdout, /^Docs: acme\/docs, acme\/more-docs, 3 skills\./m);
  assert.match(asked.stdout, /^  grilling: why grilling$/m);
  assert.match(asked.stdout, /^In all: 10 skills \(dropped: triage, tdd, shadcn-ui\), /m);

  m.apply({ choice: PLANNING });
  assert.match(script(m, ["offer"]).stdout, /^In all: 3 skills \(dropped: /m);
});

test("the script's apply passes its flags as the choice, and runs every skills CLI command in the store with DO_NOT_TRACK set", (t) => {
  const m = machine(t);
  const bin = path.join(m.root, "bin");
  const seen = path.join(m.root, "npx-seen");
  fs.mkdirSync(bin);
  // A stand-in npx that installs nothing: every add runs, then the script finds nothing installed.
  fs.writeFileSync(path.join(bin, "npx"), `#!/bin/sh\necho "DO_NOT_TRACK=$DO_NOT_TRACK PWD=$(pwd) $*" >> "${seen}"\n`, { mode: 0o755 });
  const r = script(m, ["apply", "--packs", "docs", "--drop", ["triage", ...PLANNING.drop].join(",")], { ...m.env, PATH: `${bin}:${m.env.PATH}` });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^metastack: /m);
  const lines = fs.readFileSync(seen, "utf8").trim().split("\n");
  assert.ok(lines.length >= 3 && lines.every((l) => l.startsWith(`DO_NOT_TRACK=1 PWD=${m.at.store} -y skills@1.10.1 `)), lines.join("\n"));
  assert.ok(lines[0].endsWith(`add -y -a universal --skill setup-matt grilling -- mattpocock/skills#${A}`), lines[0]);
  assert.ok(lines[1].endsWith(`--skill readme changelog -- acme/docs#${G}`), lines[1]);
  assert.ok(!there(m.at.record), "a failed run records nothing");
});

for (const args of [["apply", "--answers", "-"], ["offer", "--take", "grilling"], ["check", "--packs", "docs"], ["install"]]) {
  test(`the script refuses "${args.join(" ")}" with its usage`, (t) => {
    const r = script(machine(t), args);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /^metastack: usage: skills\.mjs offer /);
  });
}

// --- Check -----------------------------------------------------------------

/**
 * A stand-in GitHub where each Catalog entry is fine unless `over` says otherwise.
 * @param {{ repos?: Record<string, { fullName: string, defaultBranch: string } | null>, ahead?: number }} over
 */
function fakeGitHub(over = {}) {
  return {
    repo: (/** @type {string} */ s) => (over.repos && s in over.repos ? over.repos[s] : { fullName: s, defaultBranch: "main" }),
    aheadBy: async () => over.ahead ?? 0,
  };
}

/**
 * A stand-in throwaway install: each skill lands at its path with its computedHash, unless `over` says otherwise.
 * @param {{ fail?: string[], missing?: string[], paths?: Record<string, string>, hashes?: Record<string, string> }} over
 */
const fakeInstall = (over = {}) => (/** @type {any} */ e) => ({
  status: over.fail?.includes(e.id) ? 1 : 0,
  output: over.fail?.includes(e.id) ? "fatal: remote did not send all necessary objects" : "",
  lock: Object.fromEntries(
    [...e.skills, ...e.excluded]
      .filter((s) => !over.missing?.includes(s.name))
      .map((s) => [s.name, { skillPath: over.paths?.[s.name] ?? `${s.path}/SKILL.md`, computedHash: over.hashes?.[s.name] ?? s.computedHash }]),
  ),
});

test("check passes a Catalog whose pins all resolve, reporting how far each branch moved", async () => {
  const r = await check(validateCatalog(catalog()), fakeGitHub({ ahead: 3 }), fakeInstall());
  assert.equal(r.failed, false, r.lines.join("\n"));
  assert.match(r.lines.join("\n"), /^ok\s+matt: moved ahead by 3 commits on main$/m);
});

for (const [label, gh, install, message] of /** @type {const} */ ([
  ["a removed repository", { repos: { "acme/ops": null } }, {}, /^FAIL ops: removed/m],
  ["a renamed repository", { repos: { "acme/ops": { fullName: "acme/operations", defaultBranch: "main" } } }, {}, /^FAIL ops: renamed to acme\/operations/m],
  ["a pin the skills CLI can't install", {}, { fail: ["ops"] }, /^FAIL ops: the skills CLI couldn't install from acme\/ops#c{40}: fatal/m],
  ["a missing skill", {}, { missing: ["triage"] }, /^FAIL matt: skill triage not found at its pin/m],
  ["a skill at another path", {}, { paths: { triage: "skills/old/triage/SKILL.md" } }, /^FAIL matt: skill triage is at skills\/old\/triage\/SKILL\.md, not skills\/triage\/SKILL\.md/m],
  ["a skill whose content changed at its pin", {}, { hashes: { triage: "f".repeat(64) } }, /^FAIL matt: skill triage has computedHash f{64} at its pin, not the reviewed one/m],
  ["an excluded skill missing at its pin", {}, { missing: ["loop-me"] }, /^FAIL matt: skill loop-me not found/m],
])) {
  test(`check fails on ${label}`, async () => {
    const r = await check(validateCatalog(catalog()), fakeGitHub(/** @type {any} */ (gh)), fakeInstall(/** @type {any} */ (install)));
    assert.equal(r.failed, true);
    assert.match(r.lines.join("\n"), message);
  });
}

test("a repository renamed only in case still passes", async () => {
  const r = await check(validateCatalog(catalog()), fakeGitHub({ repos: { "acme/ops": { fullName: "Acme/Ops", defaultBranch: "main" } } }), fakeInstall());
  assert.equal(r.failed, false, r.lines.join("\n"));
});

/** A SKILL.md with this frontmatter line, or none. */
const skillMd = (/** @type {string} */ name, line = "") => `---\nname: ${name}\ndescription: Does ${name}.\n${line ? line + "\n" : ""}---\n\n# ${name}\n`;

test("check fails on a skill the Catalog marks user-only when its pin lets the agent start it, and the reverse", async () => {
  const c = catalog();
  Object.assign(c.sources[0].skills[2], { userOnly: true, suggest: "when issues wait." });
  const md = (/** @type {Record<string, string>} */ lines) => (/** @type {any} */ e) => ({
    ...fakeInstall()(e),
    skillMd: Object.fromEntries([...e.skills, ...e.excluded].map((/** @type {any} */ s) => [s.name, skillMd(s.name, lines[s.name])])),
  });
  // loop-me is left out, so whether a person must start it doesn't matter.
  const agrees = await check(validateCatalog(c), fakeGitHub(), md({ triage: "disable-model-invocation: true", "loop-me": "disable-model-invocation: true" }));
  assert.equal(agrees.failed, false, agrees.lines.join("\n"));
  const notAtPin = await check(validateCatalog(c), fakeGitHub(), md({}));
  assert.match(notAtPin.lines.join("\n"), /^FAIL matt: skill triage isn't user-only at its pin/m);
  const unmarked = await check(validateCatalog(c), fakeGitHub(), md({ triage: "disable-model-invocation: true", grilling: "disable-model-invocation: true" }));
  assert.match(unmarked.lines.join("\n"), /^FAIL matt: skill grilling is user-only at its pin/m);
});

for (const [label, over] of /** @type {const} */ ([
  ["userOnly with no suggest", { userOnly: true }],
  ["a suggest on a skill the agent can start", { suggest: "when issues wait." }],
])) {
  test(`the Catalog is refused with ${label}`, () => {
    const c = catalog();
    Object.assign(c.sources[0].skills[2], over);
    assert.throws(() => validateCatalog(c), /triage|userOnly/);
  });
}
