// The Catalog of Upstream Skills and skills.mjs, offline: trait tests, Catalog
// validation, selection, the offer, the plan, apply with a stand-in skills CLI,
// and check with a stand-in GitHub reader.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, TESTED_PACKAGE, answers, sandbox } from "./helpers.mjs";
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

const AGENTS = ["universal", "claude-code"];
/** @param {string} source @param {string[]} names */
// A third argument some calls still pass is ignored: every install links now, committed or not.
const addCmd = (source, names) => ["add", "-y", "-a", ...AGENTS, "--skill", ...names, "--", source];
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

test("every trait test says why it holds", () => {
  assert.deepEqual(Object.keys(TRAITS).sort(), ["always", "docker", "on-request", "service", "shadcn", "terraform", "typescript", "ui"]);
  for (const [when, t] of Object.entries(TRAITS)) assert.match(t.because, /\w{3}/, when);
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

test("the real Catalog offers a UI-less repository no UI skill", { skip: NO_REAL_CATALOG }, () => {
  const c = validateCatalog(JSON.parse(fs.readFileSync(REAL_CATALOG, "utf8")));
  const out = offerText(c, PLAIN, { full: true });
  for (const e of c.sources.filter((s) => ["ui", "shadcn"].includes(s.when))) {
    for (const s of [...e.skills, ...e.excluded]) assert.doesNotMatch(out, new RegExp(`(^|[^\\w-])${s.name}([^\\w-]|$)`, "m"), `${e.id}: ${s.name}`);
  }
});

// --- Selection -------------------------------------------------------------

const DEFAULT_TESTED = ["setup-matt", "grilling", "triage", "setup-pstack", "tdd", "poteto-mode", "observability", "shadcn-ui", "frontend-polish"];

test("selection takes every entry whose trait holds, in Catalog order", () => {
  const c = validateCatalog(catalog());
  assert.deepEqual(selectSkills(c, TESTED, undefined), DEFAULT_TESTED);
  assert.deepEqual(selectSkills(c, PLAIN, {}), ["setup-matt", "grilling", "triage", "setup-pstack", "tdd", "poteto-mode"]);
});

test("selection adds packs on request, adds named skills and drops others", () => {
  const c = validateCatalog(catalog());
  const s = selectSkills(c, PLAIN, { packs: ["docs"], add: ["loop-me", "bro"], drop: ["triage", "tdd"] });
  assert.deepEqual(s, ["setup-matt", "grilling", "loop-me", "setup-pstack", "poteto-mode", "bro", "readme", "changelog", "adr"]);
  assert.ok(!selectSkills(c, PLAIN, { add: ["loop-me"], drop: ["loop-me"] }).includes("loop-me"), "a drop wins over an add");
});

test("a pack asked for by name brings its entries whatever their trait", () => {
  const c = validateCatalog(catalog());
  assert.deepEqual(selectSkills(c, PLAIN, { packs: ["ui"] }).slice(-2), ["shadcn-ui", "frontend-polish"]);
});

test("an added name resolves to the entry that chose it, else the one entry that excluded it", () => {
  const c = validateCatalog(catalog());
  assert.equal(entryOf(c, "tdd").id, "pstack");
  assert.equal(entryOf(c, "loop-me").id, "matt");
  assert.throws(() => entryOf(c, "api-docs"), /api-docs.*"docs".*"docs2"/s);
  assert.throws(() => selectSkills(c, PLAIN, { add: ["api-docs"] }), /api-docs.*"docs".*"docs2"/s);
});

for (const [label, choice, message] of /** @type {const} */ ([
  ["an unknown pack", { packs: ["games"] }, /games.*planning, building, ui, infra, docs/s],
  ["an unknown added skill", { add: ["nope"] }, /nope.*grilling/s],
  ["an unknown dropped skill", { drop: ["nope"] }, /nope.*grilling/s],
  ["packs that isn't a list", { packs: "ui" }, /skills\.packs must be a list of names/],
])) {
  test(`selection refuses ${label}, listing the valid names`, () => {
    const c = validateCatalog(catalog());
    assert.throws(() => selectSkills(c, PLAIN, /** @type {any} */ (choice)), (/** @type {any} */ e) => e.code === 1 && message.test(e.message));
  });
}

// --- Offer -----------------------------------------------------------------

test("the offer has one line per pack whose trait holds, and names the packs on request", () => {
  const out = offerText(validateCatalog(catalog()), TESTED, { full: false });
  const lines = out.trimEnd().split("\n");
  assert.equal(lines.length, 4, out);
  assert.match(lines[0], /^Planning: mattpocock\/skills, 3 skills\. Grill a plan and triage issues\. Offered because every repository/);
  assert.match(lines[1], /^Building: michael-denyer\/pstack-claude \(origin: cursor\/plugins \(folder pstack\/\)\), acme\/ops, 4 skills\./);
  assert.match(lines[2], /^UI: shadcn\/ui, acme\/design, 2 skills\..*Offered because .*shadcn.*UI/i);
  assert.equal(lines[3], "On request, by the id to name in skills.packs: docs (Docs, 3 skills).");
  assert.doesNotMatch(out, /Infrastructure|grilling/);
});

test("a skill's note shows under its pack's line whenever the skill is offered, with or without --full", () => {
  const raw = catalog();
  raw.sources[3].skills[0].note = "runs the vendor's CLI unpinned.";
  raw.sources[6].skills[0].note = "only for the docs pack.";
  for (const full of [false, true]) {
    const out = offerText(validateCatalog(raw), TESTED, { full });
    assert.ok(out.includes("  Note on shadcn-ui: runs the vendor's CLI unpinned.\n"), out);
    assert.ok(out.indexOf("Note on shadcn-ui") > out.indexOf("UI:"), "the note follows its pack's line");
    assert.equal(out.includes("only for the docs pack"), full, "an on-request skill's note shows with its skills, under --full");
  }
  assert.doesNotMatch(offerText(validateCatalog(raw), PLAIN, { full: true }), /Note on shadcn-ui/);
});

test("the real Catalog notes the skills that reach past the repository", { skip: NO_REAL_CATALOG }, () => {
  const c = validateCatalog(JSON.parse(fs.readFileSync(REAL_CATALOG, "utf8")));
  const out = offerText(c, TESTED, { full: false });
  assert.match(out, /^  Note on shadcn: .*shadcn@latest/m);
  assert.match(out, /^  Note on security-audit: .*home folder/m);
});

test("the offer counts one skill as 1 skill", () => {
  const out = offerText(validateCatalog(catalog()), repoTraits({ ".": NO_UI }, ["terraform"]), { full: false });
  assert.match(out, /^Infrastructure: hashicorp\/agent-skills, 1 skill\. /m);
});

test("the offer names a source once when two of its entries apply", () => {
  const raw = catalog();
  raw.sources[2].source = "michael-denyer/pstack-claude";
  const building = offerText(validateCatalog(raw), TESTED, { full: false }).split("\n")[1];
  assert.equal(building.match(/michael-denyer\/pstack-claude/g)?.length, 1, building);
});

test("--full lists the skills of each pack on request under the on-request line", () => {
  const out = offerText(validateCatalog(catalog()), PLAIN, { full: true });
  const tail = out.slice(out.indexOf("On request"));
  for (const line of ["  readme: why readme", "  adr: why adr", "  left out: api-docs: not api-docs"]) assert.ok(tail.includes(line + "\n"), `missing ${line} in\n${tail}`);
});

test("a repository without a UI hears of no UI pack or UI skill, even with --full", () => {
  const out = offerText(validateCatalog(catalog()), PLAIN, { full: true });
  assert.doesNotMatch(out, /\bUI\b|shadcn|frontend-polish|logo-maker|acme\/design|observability/);
  assert.match(out, /^Planning:/m);
});

test("--full lists every chosen skill and every excluded one, each with its reason", () => {
  const out = offerText(validateCatalog(catalog()), PLAIN, { full: true });
  for (const line of ["  grilling: why grilling", "  tdd: why tdd", "  left out: loop-me: not loop-me", "  left out: tdd: same name as pstack's", "  left out: bro: not bro"]) {
    assert.ok(out.includes(line + "\n"), `missing ${JSON.stringify(line)} in\n${out}`);
  }
  assert.ok(out.indexOf("grilling: why") < out.indexOf("Building:"), "a pack's skills follow its own line");
});

// --- Plan ------------------------------------------------------------------

/** @param {Record<string, string>} pins name -> source#commit */
const lockOf = (pins) =>
  Object.fromEntries(Object.entries(pins).map(([n, p]) => [n, { source: p.split("#")[0], ref: p.split("#")[1], commit: p.split("#")[1] }]));
/** The Manifest's record for skills Metastack installed at these pins. @param {Record<string, string>} pins name -> source#commit */
const recordOf = (pins) => Object.fromEntries(Object.entries(pins).map(([n, p]) => [n, { source: p.split("#")[0], commit: p.split("#")[1] }]));

test("a first apply installs each group at its pin, lists the setup skills and marks the selection", () => {
  const c = validateCatalog(catalog());
  const p = plan({ catalog: c, marked: [], lock: {}, selection: ["grilling", "setup-matt", "tdd", "loop-me", "setup-pstack"], folders: "committed" });
  assert.deepEqual(p.commands, [
    addCmd(`mattpocock/skills#${A}`, ["setup-matt", "grilling", "loop-me"], true),
    addCmd(`michael-denyer/pstack-claude#${B}`, ["setup-pstack", "tdd"], true),
  ]);
  assert.deepEqual(p.setup, ["setup-matt", "setup-pstack"]);
  assert.deepEqual(p.marks, ["grilling", "loop-me", "setup-matt", "setup-pstack", "tdd"]);
  assert.ok(p.steps.every((s) => s.action === "install"), JSON.stringify(p.steps));
});

test("skill folders install as links, committed or ignored: no --copy", () => {
  // --copy on committed folders put every skill in git twice.
  const c = plan({ catalog: validateCatalog(catalog()), marked: [], lock: {}, selection: ["grilling"], folders: "committed" });
  assert.deepEqual(c.commands, [addCmd(`mattpocock/skills#${A}`, ["grilling"])]);
  const p = plan({ catalog: validateCatalog(catalog()), marked: [], lock: {}, selection: ["grilling"], folders: "ignored" });
  assert.deepEqual(p.commands, [addCmd(`mattpocock/skills#${A}`, ["grilling"])]);
});

test("two entries pinned to the same commit of one source install in one command", () => {
  const raw = catalog();
  raw.sources[2].source = "Mattpocock/Skills";
  raw.sources[2].revision = A;
  const p = plan({ catalog: validateCatalog(raw), marked: [], lock: {}, selection: ["observability", "tdd", "grilling"], folders: "ignored" });
  assert.deepEqual(p.commands, [
    addCmd(`mattpocock/skills#${A}`, ["grilling", "observability"]),
    addCmd(`michael-denyer/pstack-claude#${B}`, ["tdd"]),
  ]);
});

test("a skill the maintainer installed is kept, never taken over or marked", () => {
  const p = plan({ catalog: validateCatalog(catalog()), marked: [], lock: lockOf({ grilling: `someone/fork#${C}` }), selection: ["grilling", "triage"], folders: "ignored" });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "kept"], ["triage", "install"]]);
  assert.deepEqual(p.commands, [addCmd(`mattpocock/skills#${A}`, ["triage"])]);
  assert.deepEqual(p.marks, ["triage"]);
});

test("a marked skill at its pin is unchanged; one at an older commit moves; setup runs only when new", () => {
  const pins = { grilling: `MattPocock/skills#${A}`, "setup-pstack": `michael-denyer/pstack-claude#${C}`, tdd: `michael-denyer/pstack-claude#${C}` };
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["grilling", "setup-pstack", "tdd"], lock: lockOf(pins), selection: null, folders: "ignored", sources: recordOf(pins) });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "unchanged"], ["setup-pstack", "move"], ["tdd", "move"]]);
  assert.deepEqual(p.commands, [addCmd(`michael-denyer/pstack-claude#${B}`, ["setup-pstack", "tdd"])]);
  assert.deepEqual(p.setup, []);
  assert.equal(p.steps[1].from, C);
  assert.deepEqual(p.marks, ["grilling", "setup-pstack", "tdd"]);
});

test("an Update removes what the Catalog dropped and unmarks what the maintainer removed by hand", () => {
  const pins = { grilling: `mattpocock/skills#${A}`, retired: `mattpocock/skills#${A}` };
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["gone", "grilling", "retired", "triage"], lock: lockOf(pins), selection: null, folders: "ignored", sources: recordOf(pins) });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "unchanged"], ["triage", "unmark"], ["gone", "unmark"], ["retired", "remove"]]);
  assert.deepEqual(p.commands, [removeCmd("retired")]);
  assert.deepEqual(p.marks, ["grilling"]);
});

test("a new selection removes a marked skill the maintainer dropped, and reinstalls one chosen again", () => {
  const lock = lockOf({ grilling: `mattpocock/skills#${A}` });
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["grilling", "triage"], lock, selection: ["triage"], folders: "ignored" });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["triage", "install"], ["grilling", "remove"]]);
  assert.deepEqual(p.commands, [removeCmd("grilling"), addCmd(`mattpocock/skills#${A}`, ["triage"])]);
  assert.deepEqual(p.marks, ["triage"]);
});

// --- Apply -----------------------------------------------------------------

/**
 * A stand-in for `npx -y skills@... add|remove|list`: records each add and
 * remove, and writes skill folders and skills-lock.json the way the real CLI
 * does. `list --json` says "modified" when the first copy no longer matches the
 * lock. `failAt` fails that add or remove; `skipLock` leaves the lock alone;
 * `content` installs other text for a skill.
 * @param {string} repo @param {{ failAt?: number, skipLock?: boolean, content?: Record<string, string> }} [opts]
 */
function fakeCli(repo, { failAt = -1, skipLock = false, content = {}, onDisk = {}, skillPaths = {} } = {}) {
  /** @type {{ cmd: string, args: string[], cwd: string }[]} */
  const calls = [];
  const file = path.join(repo, "skills-lock.json");
  const FOLDER = { universal: ".agents/skills", "claude-code": ".claude/skills" };
  const readLock = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { version: 2, skills: {} });
  /** @param {string} cmd @param {string[]} args @param {{ cwd: string }} opts */
  const run = (cmd, args, { cwd }) => {
    const [, , verb, ...rest] = args;
    const lock = readLock();
    if (verb === "list") {
      const list = Object.entries(lock.skills).flatMap(([name, entry]) => {
        const skillMd = path.join(repo, FOLDER.universal, name, "SKILL.md");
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
      const agents = rest.slice(rest.indexOf("-a") + 1, rest.indexOf("--skill"));
      const folders = agents.map((a) => /** @type {Record<string, string>} */ (FOLDER)[a]);
      for (const name of rest.slice(rest.indexOf("--skill") + 1, rest.indexOf("--"))) {
        const text = content[name] ?? skillText(name);
        if (!skipLock) lock.skills[name] = { source, ref: rev, commit: rev, sourceType: "github", skillPath: skillPaths[name] ?? `skills/${name}/SKILL.md`, computedHash: hashOf(text) };
        const [first, ...others] = folders.map((f) => path.join(repo, f, name));
        fs.rmSync(first, { recursive: true, force: true });
        fs.mkdirSync(first, { recursive: true });
        fs.writeFileSync(path.join(first, "SKILL.md"), onDisk[name] ?? text);
        for (const o of others) {
          fs.rmSync(o, { recursive: true, force: true });
          fs.mkdirSync(path.dirname(o), { recursive: true });
          if (rest.includes("--copy")) fs.cpSync(first, o, { recursive: true });
          else fs.symlinkSync(path.relative(path.dirname(o), first), o);
        }
      }
    } else {
      for (const name of after) {
        if (!skipLock) delete lock.skills[name];
        for (const f of Object.values(FOLDER)) fs.rmSync(path.join(repo, f, name), { recursive: true, force: true });
      }
    }
    fs.writeFileSync(file, JSON.stringify(lock, null, 2) + "\n");
    return { status: 0, stdout: "", output: "" };
  };
  return { run, calls };
}

/** A bootstrapped sandbox with an empty v2 lock. */
function bootstrapped(/** @type {import("node:test").TestContext} */ t) {
  const sb = sandbox(t);
  sb.write("skills-lock.json", '{ "version": 2, "skills": {} }\n');
  const r = sb.bootstrap(answers());
  assert.equal(r.status, 0, r.output);
  sb.write(".gitignore", "/.agents/skills/\n/.claude/skills/\n");
  return sb;
}

const withSkills = (/** @type {object} */ skills, folders = "committed") => ({ ...answers(), skills, skillFolders: folders });

test("apply refuses a repository the Installer hasn't bootstrapped", (t) => {
  const sb = sandbox(t);
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({}), run }), (/** @type {any} */ e) => e.code === 1 && /install script/.test(e.message));
  assert.equal(calls.length, 0);
});

test("apply refuses a Manifest at another Metastack revision", (t) => {
  const sb = bootstrapped(t);
  sb.write(MANIFEST, JSON.stringify({ ...sb.manifest(), revision: "0.0.9" }, null, 2) + "\n");
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({}), run }), (/** @type {any} */ e) => e.code === 1 && /0\.0\.9.*0\.1\.0|0\.1\.0.*0\.0\.9/s.test(e.message));
  assert.equal(calls.length, 0);
});

test("apply runs the planned commands in the repo, marks the skills and prints the setup skills", (t) => {
  const sb = bootstrapped(t);
  const before = sb.manifest();
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({ drop: ["frontend-polish", "shadcn-ui", "observability"] }), run });
  assert.deepEqual(calls.map((c) => [c.cmd, ...c.args.slice(0, 3), c.args.at(-1)]), [
    ["npx", "-y", "skills@1.10.1", "add", `mattpocock/skills#${A}`],
    ["npx", "-y", "skills@1.10.1", "add", `michael-denyer/pstack-claude#${B}`],
  ]);
  assert.ok(calls.every((c) => c.cwd === sb.repo && !c.args.includes("--copy")));
  const m = sb.manifest();
  assert.deepEqual(Object.keys(m), [...Object.keys(before), "skills"]);
  assert.deepEqual(m.skills, {
    folders: "committed",
    agents: AGENTS,
    choice: { packs: [], add: [], drop: ["frontend-polish", "shadcn-ui", "observability"] },
    installed: ["grilling", "poteto-mode", "setup-matt", "setup-pstack", "tdd", "triage"],
    sources: Object.fromEntries(
      ["grilling", "poteto-mode", "setup-matt", "setup-pstack", "tdd", "triage"].map((n) => [n, ["poteto-mode", "setup-pstack", "tdd"].includes(n) ? { source: "michael-denyer/pstack-claude", commit: B } : { source: "mattpocock/skills", commit: A }]),
    ),
  });
  assert.equal(sb.read(MANIFEST).toString(), JSON.stringify(m, null, 2) + "\n");
  const out = lines.join("\n");
  assert.match(out, new RegExp(`grilling: installed at ${A.slice(0, 7)}`));
  assert.match(out, /Run these setup skills now: setup-matt, setup-pstack/);
  assert.equal(lines.at(-1), "Done: the skills step finished.", "it ends with one line saying it finished");
});

test("an Update without answers moves pins, removes dropped skills and leaves the maintainer's alone", (t) => {
  const sb = bootstrapped(t);
  const first = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({ drop: ["frontend-polish", "shadcn-ui", "observability", "tdd", "setup-pstack", "poteto-mode"] }, "ignored"), run: first.run });
  first.run("npx", ["-y", "skills@1.10.1", ...addCmd(`someone/else#${C}`, ["mine"])], { cwd: sb.repo });

  const next = catalog();
  next.sources[0].revision = F;
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("triage"), addCmd(`mattpocock/skills#${F}`, ["setup-matt", "grilling"])]);
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "setup-matt"]);
  const lock = JSON.parse(sb.read("skills-lock.json").toString()).skills;
  assert.equal(lock.mine.commit, C);
  assert.equal(lock.grilling.commit, F);
  assert.match(lines.join("\n"), /triage: removed/);
  assert.doesNotMatch(lines.join("\n"), /Run these setup skills/);
});

test("an Update removes a skill the Catalog moved to its exclusions, and keeps an excluded one the maintainer added", (t) => {
  const sb = bootstrapped(t);
  const first = fakeCli(sb.repo);
  const choice = { packs: [], add: ["loop-me"], drop: ["frontend-polish", "shadcn-ui", "observability", "tdd", "setup-pstack", "poteto-mode"] };
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(choice, "ignored"), run: first.run });
  const at = (/** @type {string[]} */ names) => Object.fromEntries(names.map((n) => [n, { source: "mattpocock/skills", commit: A }]));
  assert.deepEqual(sb.manifest().skills, { folders: "ignored", agents: AGENTS, choice, installed: ["grilling", "loop-me", "setup-matt", "triage"], sources: at(["grilling", "loop-me", "setup-matt", "triage"]) });

  const next = catalog();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  next.sources[0].excluded.push(left("triage", "replaced upstream"));
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("triage")]);
  assert.deepEqual(sb.manifest().skills, { folders: "ignored", agents: AGENTS, choice, installed: ["grilling", "loop-me", "setup-matt"], sources: at(["grilling", "loop-me", "setup-matt"]) });
  assert.match(lines.join("\n"), /loop-me: unchanged/);
});

test("an Update installs a skill the new Catalog chooses for a pack in use, but not one the maintainer dropped", (t) => {
  const sb = bootstrapped(t);
  const first = fakeCli(sb.repo);
  const choice = { drop: ["frontend-polish", "shadcn-ui", "observability", "tdd", "setup-pstack", "poteto-mode", "grilling"] };
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(choice, "ignored"), run: first.run });

  const next = catalog();
  next.sources[0].skills.push(skill("diagnosing-bugs"));
  const { run, calls } = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [addCmd(`mattpocock/skills#${A}`, ["diagnosing-bugs"])]);
  assert.deepEqual(sb.manifest().skills.installed, ["diagnosing-bugs", "setup-matt", "triage"]);
});

test("an Update forgets a recorded choice that names a skill the Catalog no longer has, and says so", (t) => {
  const sb = bootstrapped(t);
  const first = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({ add: ["loop-me"], drop: ["bro"] }, "ignored"), run: first.run });

  const next = catalog();
  next.sources[0].excluded = next.sources[0].excluded.filter((s) => s.name !== "loop-me");
  next.sources[1].excluded = [];
  const { run } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(sb.manifest().skills.choice, { packs: [], add: [], drop: [] });
  assert.ok(!("loop-me" in sb.manifest().skills.installed));
  assert.match(lines.join("\n"), /loop-me.*no longer in Metastack's skill list/);
  assert.match(lines.join("\n"), /bro.*no longer in Metastack's skill list/);
});

test("apply stops at the first failing command and leaves the Manifest unchanged", (t) => {
  const sb = bootstrapped(t);
  const before = sb.read(MANIFEST);
  const { run, calls } = fakeCli(sb.repo, { failAt: 0 });
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({}), run }), (/** @type {any} */ e) => e.code === 1 && /boom from the skills CLI/.test(e.message));
  assert.equal(calls.length, 1);
  assert.deepEqual(sb.read(MANIFEST), before);
});

test("apply refuses to mark a skill the CLI said it installed but the lock doesn't show", (t) => {
  const sb = bootstrapped(t);
  const before = sb.read(MANIFEST);
  const { run } = fakeCli(sb.repo, { skipLock: true });
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({}), run }), /grilling/);
  assert.deepEqual(sb.read(MANIFEST), before);
});

for (const [label, a, message] of /** @type {const} */ ([
  ["no skillFolders on a first apply", { ...answers(), skills: {} }, /skillFolders.*committed.*ignored/s],
  ["an unknown skillFolders", { ...answers(), skills: {}, skillFolders: "vendored" }, /skillFolders.*vendored/s],
])) {
  test(`apply refuses ${label}`, (t) => {
    const sb = bootstrapped(t);
    const { run, calls } = fakeCli(sb.repo);
    assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: a, run }), (/** @type {any} */ e) => e.code === 1 && message.test(e.message));
    assert.equal(calls.length, 0);
  });
}

// --- Apply: safety ---------------------------------------------------------

/** Every file under the sandbox's two skill folders, with its bytes or link target, for before/after comparisons. */
function skillTree(/** @type {string} */ repo) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const top of [".agents/skills", ".claude/skills"]) {
    const walk = (/** @type {string} */ rel) => {
      const abs = path.join(repo, rel);
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) out[rel] = `-> ${fs.readlinkSync(abs)}`;
      else if (st.isDirectory()) for (const n of fs.readdirSync(abs)) walk(`${rel}/${n}`);
      else out[rel] = fs.readFileSync(abs, "utf8");
    };
    if (fs.existsSync(path.join(repo, top))) walk(top);
  }
  if (fs.existsSync(path.join(repo, "skills-lock.json"))) out["skills-lock.json"] = fs.readFileSync(path.join(repo, "skills-lock.json"), "utf8");
  return out;
}

const PLAIN_SKILLS = { drop: ["frontend-polish", "shadcn-ui", "observability", "tdd", "setup-pstack", "poteto-mode"] };

/** A sandbox after a first apply of the planning skills, in `folders` mode. */
function applied(/** @type {import("node:test").TestContext} */ t, folders = "committed") {
  const sb = bootstrapped(t);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(PLAIN_SKILLS, folders), run: fakeCli(sb.repo).run });
  return sb;
}

/** The fixture Catalog with the planning entry pinned to another commit. */
const moved = () => {
  const c = catalog();
  c.sources[0].revision = F;
  return c;
};

test("an Update refuses a Manifest that marks a name the skills CLI would read as an option, and runs nothing", (t) => {
  const sb = applied(t);
  const m = sb.manifest();
  m.skills.installed.push("--all");
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  const lock = JSON.parse(sb.read("skills-lock.json").toString());
  lock.skills["--all"] = { source: "mattpocock/skills", ref: A, commit: A };
  sb.write("skills-lock.json", JSON.stringify(lock, null, 2) + "\n");
  const before = skillTree(sb.repo);
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: null, run }), (/** @type {any} */ e) => e.code === 1 && /skills\.installed.*"--all"/s.test(e.message));
  assert.equal(calls.length, 0);
  assert.deepEqual(skillTree(sb.repo), before);
});

test("apply refuses skill folders that lead outside the repository through a symlink, and runs nothing", (t) => {
  const sb = bootstrapped(t);
  const outside = path.join(sb.root, "outside");
  fs.mkdirSync(outside);
  fs.rmSync(path.join(sb.repo, ".claude"), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(sb.repo, ".claude"));
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(PLAIN_SKILLS), run }), (/** @type {any} */ e) => e.code === 1 && /\.claude\/skills.*outside the repository/.test(e.message));
  assert.equal(calls.length, 0);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("every add names the agents the Manifest records, so the same folders are written whoever runs it", (t) => {
  const sb = applied(t);
  assert.deepEqual(sb.manifest().skills.agents, AGENTS);
  const m = sb.manifest();
  m.skills.agents = ["universal"];
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  const { run, calls } = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: moved(), answers: null, run });
  const add = calls[0].args.slice(2);
  assert.deepEqual(add.slice(add.indexOf("-a"), add.indexOf("--skill")), ["-a", "universal"]);
  assert.deepEqual(sb.manifest().skills.agents, ["universal"]);
});

test("apply refuses an agent the Manifest names that it has no folder for", (t) => {
  const sb = applied(t);
  const m = sb.manifest();
  m.skills.agents = ["universal", "cursor"];
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: moved(), answers: null, run }), (/** @type {any} */ e) => e.code === 1 && /skills\.agents/.test(e.message));
  assert.equal(calls.length, 0);
});

test("a skill installed with other content than the Catalog's computedHash is undone: folders, lock and Manifest as before", (t) => {
  const sb = bootstrapped(t);
  const before = { tree: skillTree(sb.repo), manifest: sb.read(MANIFEST) };
  const { run } = fakeCli(sb.repo, { content: { grilling: "---\nname: grilling\n---\nsomething else\n" } });
  assert.throws(
    () => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(PLAIN_SKILLS), run }),
    (/** @type {any} */ e) => e.code === 1 && /grilling: its content at a{7} isn't what Metastack's skill list reviewed/.test(e.message) && /back as they were/.test(e.message),
  );
  assert.deepEqual(skillTree(sb.repo), before.tree);
  assert.deepEqual(sb.read(MANIFEST), before.manifest);
});

for (const [label, fault, message] of /** @type {const} */ ([
  ["from another path than the Catalog's", { skillPaths: { grilling: "skills/elsewhere/SKILL.md" } }, /grilling: installed from skills\/elsewhere\/SKILL\.md, not skills\/grilling\/SKILL\.md/],
  ["with files that differ from the lock's computedHash", { onDisk: { grilling: "---\nname: grilling\n---\nsomething else\n" } }, /grilling: \.agents\/skills\/grilling doesn't match skills-lock\.json/],
])) {
  test(`a skill installed ${label} is undone: folders, lock and Manifest as before`, (t) => {
    const sb = bootstrapped(t);
    const before = { tree: skillTree(sb.repo), manifest: sb.read(MANIFEST) };
    const { run } = fakeCli(sb.repo, fault);
    assert.throws(
      () => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(PLAIN_SKILLS), run }),
      (/** @type {any} */ e) => e.code === 1 && message.test(e.message) && /back as they were/.test(e.message),
    );
    assert.deepEqual(skillTree(sb.repo), before.tree);
    assert.deepEqual(sb.read(MANIFEST), before.manifest);
  });
}

test("an Update whose add fails after its remove puts the removed skill back", (t) => {
  const sb = applied(t);
  const before = { tree: skillTree(sb.repo), manifest: sb.read(MANIFEST) };
  const next = moved();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  const { run, calls } = fakeCli(sb.repo, { failAt: 1 });
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run }), (/** @type {any} */ e) => e.code === 1 && /boom/.test(e.message) && /back as they were/.test(e.message));
  assert.deepEqual(calls.map((c) => c.args[2]), ["remove", "add"]);
  assert.deepEqual(skillTree(sb.repo), before.tree);
  assert.deepEqual(sb.read(MANIFEST), before.manifest);
});

test("an Update stops on a skill edited since it was installed, naming each edited copy, and runs nothing", (t) => {
  const sb = applied(t);
  sb.write(".agents/skills/grilling/SKILL.md", "---\nname: grilling\n---\nmy edits\n");
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(
    () => apply({ repo: sb.repo, pkg: PACKAGE, catalog: moved(), answers: null, run }),
    (/** @type {any} */ e) => e.code === 3 && /grilling: \.agents\/skills\/grilling\n/.test(e.message) && /--take grilling/.test(e.message) && /--keep grilling/.test(e.message),
  );
  assert.equal(calls.length, 0);
  assert.match(sb.read(".agents/skills/grilling/SKILL.md").toString(), /my edits/);
});

test("an edit to one copy of a skill at its pin is caught, not reported unchanged", (t) => {
  const sb = applied(t);
  // A repository an earlier revision set up holds each skill as two copies, not as files and a link.
  const copy = path.join(sb.repo, ".claude/skills/triage");
  fs.rmSync(copy, { recursive: true });
  fs.cpSync(path.join(sb.repo, ".agents/skills/triage"), copy, { recursive: true });
  sb.write(".claude/skills/triage/SKILL.md", "---\nname: triage\n---\nonly here\n");
  const { run } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: null, run }), (/** @type {any} */ e) => e.code === 3 && /triage: \.claude\/skills\/triage\n/.test(e.message));
});

test("a skill the CLI calls missing while its folder is there counts as edited", (t) => {
  // The real CLI lists a skill whose SKILL.md lost its front matter as "missing". With one linked copy and no
  // second copy to compare, an Update took it for unedited and overwrote the maintainer's text.
  const sb = applied(t);
  const { run } = fakeCli(sb.repo);
  /** @type {typeof run} */
  const missing = (cmd, args, o) => {
    const r = run(cmd, args, o);
    if (!args.includes("list")) return r;
    const list = JSON.parse(r.stdout).map((/** @type {any} */ x) => (x.name === "triage" ? { ...x, path: null, status: "missing" } : x));
    return { ...r, stdout: JSON.stringify(list), output: JSON.stringify(list) };
  };
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: null, run: missing }), (/** @type {any} */ e) => e.code === 3 && /triage: \.agents\/skills\/triage\n/.test(e.message));
});

test("--take installs Metastack's version over the edits; --keep leaves the skill as the maintainer's", (t) => {
  const sb = applied(t);
  sb.write(".agents/skills/grilling/SKILL.md", "edited\n");
  sb.write(".claude/skills/triage/SKILL.md", "edited\n");
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: null, run, take: ["grilling"], keep: ["triage"] }).join("\n");
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [addCmd(`mattpocock/skills#${A}`, ["grilling"], true)]);
  assert.equal(sb.read(".agents/skills/grilling/SKILL.md").toString(), skillText("grilling"));
  assert.equal(sb.read(".claude/skills/triage/SKILL.md").toString(), "edited\n");
  assert.match(lines, /grilling: installed again at a{7}, replacing your edits/);
  assert.match(lines, /triage: kept as yours/);
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "setup-matt"]);

  const later = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: moved(), answers: null, run: later.run });
  assert.ok(later.calls.every((c) => !c.args.includes("triage")));
  assert.equal(sb.read(".claude/skills/triage/SKILL.md").toString(), "edited\n");
});

test("--take or --keep for a skill with no edits is refused", (t) => {
  const sb = applied(t);
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: null, run, keep: ["grilling"] }), (/** @type {any} */ e) => e.code === 1 && /grilling has no edits/.test(e.message));
  assert.equal(calls.length, 0);
});

test("in ignored mode, the step adds the .gitignore line for each skill folder git would track, keeping the file's own lines", (t) => {
  const sb = bootstrapped(t);
  sb.write(".gitignore", "node_modules/");
  const { run } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(PLAIN_SKILLS, "ignored"), run });
  const ignore = sb.read(".gitignore").toString();
  assert.ok(ignore.startsWith("node_modules/\n"), "the file's own lines are kept, and the last one ended");
  assert.match(ignore, /^\/\.agents\/skills\/grilling$/m);
  assert.match(ignore, /^\/\.claude\/skills\/grilling$/m);
  assert.match(ignore, /^\/\.agents\/skills\/metastack$/m, "Metastack's own skill folder is ignored too");
  assert.match(ignore, /^\/\.claude\/skills\/metastack$/m);
  assert.equal(sb.git("check-ignore", "-q", "--", ".agents/skills/grilling"), "");
  assert.ok(lines.some((l) => /^Added \d+ lines to \.gitignore/.test(l)), lines.join("\n"));
  assert.equal(lines.at(-1), "Done: the skills step finished.");

  // Run again: every folder is already ignored, so nothing is added.
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(PLAIN_SKILLS, "ignored"), run });
  assert.equal(sb.read(".gitignore").toString(), ignore);
});

// --- The script ------------------------------------------------------------

test("the script's offer reads the Manifest's traits and the --catalog file", (t) => {
  const sb = bootstrapped(t);
  sb.write("catalog.json", JSON.stringify(catalog()));
  const r = spawnSync(process.execPath, [SCRIPT, "offer", "--catalog", "catalog.json"], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^UI: shadcn\/ui/m);
});

test("the script's apply exits 1 with a message before the Installer has run", (t) => {
  const sb = sandbox(t);
  sb.write("catalog.json", JSON.stringify(catalog()));
  const r = spawnSync(process.execPath, [SCRIPT, "apply", "--catalog", "catalog.json", "--answers", "-"], {
    cwd: sb.repo, env: sb.env, encoding: "utf8", input: JSON.stringify(withSkills({})),
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^metastack: .*install script/);
});

test("the script's apply reads answers from a file in the repository and deletes it, so a sandboxed agent needs no heredoc", (t) => {
  const sb = sandbox(t);
  sb.write("catalog.json", JSON.stringify(catalog()));
  sb.write(".metastack/answers.json", JSON.stringify(withSkills({})));
  const r = spawnSync(process.execPath, [SCRIPT, "apply", "--catalog", "catalog.json", "--answers", ".metastack/answers.json"], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^metastack: .*install script/, "it read the answers and reached apply");
  assert.equal(sb.exists(".metastack/answers.json"), false, "the answers file is gone");

  const outside = path.join(path.dirname(sb.repo), "answers.json");
  fs.writeFileSync(outside, JSON.stringify(withSkills({})));
  const o = spawnSync(process.execPath, [SCRIPT, "apply", "--catalog", "catalog.json", "--answers", outside], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
  assert.equal(o.status, 1);
  assert.match(o.stderr, /\.metastack\/answers\.json/);
  assert.ok(fs.existsSync(outside), "a file outside is left alone");

  // Any other path in the repository, git's own files included, is refused and kept.
  for (const given of [".git/HEAD", "catalog.json"]) {
    const before = fs.readFileSync(path.join(sb.repo, given), "utf8");
    const g = spawnSync(process.execPath, [SCRIPT, "apply", "--catalog", "catalog.json", "--answers", given], { cwd: sb.repo, env: sb.env, encoding: "utf8" });
    assert.equal(g.status, 1, g.stdout + g.stderr);
    assert.match(g.stderr, /\.metastack\/answers\.json/);
    assert.equal(fs.readFileSync(path.join(sb.repo, given), "utf8"), before, `${given} is kept`);
  }
});

test("the script runs every skills CLI command with DO_NOT_TRACK set, so skills.sh gets no telemetry", (t) => {
  const sb = bootstrapped(t);
  sb.write("catalog.json", JSON.stringify(catalog()));
  sb.write(".metastack/answers.json", JSON.stringify(withSkills(PLAIN_SKILLS)));
  const bin = path.join(sb.root, "bin");
  const seen = path.join(sb.root, "npx-env");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "npx"), `#!/bin/sh\necho "DO_NOT_TRACK=$DO_NOT_TRACK $*" >> "${seen}"\nexit 1\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [SCRIPT, "apply", "--catalog", "catalog.json", "--answers", ".metastack/answers.json"], {
    cwd: sb.repo, env: { ...sb.env, PATH: `${bin}:${sb.env.PATH}` }, encoding: "utf8",
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = fs.readFileSync(seen, "utf8").trim().split("\n");
  assert.ok(lines.length > 0 && lines.every((l) => l.startsWith("DO_NOT_TRACK=1 ")), lines.join("\n"));
});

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

// --- Apply: skill folders Metastack didn't install ---------------------------

const HAND = "---\nname: grilling\n---\n\nMy own grilling, written by hand.\n";

for (const folder of [".claude/skills", ".agents/skills"]) {
  test(`a bootstrap leaves a hand-written ${folder}/grilling alone: no add, no mark, and it reports the clash`, (t) => {
    const sb = bootstrapped(t);
    sb.write(`${folder}/grilling/SKILL.md`, HAND);
    const { run, calls } = fakeCli(sb.repo);
    const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(PLAIN_SKILLS), run });
    assert.equal(sb.read(`${folder}/grilling/SKILL.md`).toString(), HAND);
    assert.ok(calls.every((c) => !c.args.includes("grilling")), JSON.stringify(calls.map((c) => c.args)));
    assert.deepEqual(sb.manifest().skills.installed, ["setup-matt", "triage"]);
    assert.match(lines.join("\n"), /grilling: left alone: a skill folder of this name is already here/);
  });
}

test("an Update leaves a hand-written folder alone when the new Catalog chooses a skill of its name", (t) => {
  const sb = applied(t);
  sb.write(".agents/skills/diagnosing-bugs/SKILL.md", HAND);
  const next = catalog();
  next.sources[0].skills.push(skill("diagnosing-bugs"));
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.equal(calls.length, 0, JSON.stringify(calls.map((c) => c.args)));
  assert.equal(sb.read(".agents/skills/diagnosing-bugs/SKILL.md").toString(), HAND);
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "setup-matt", "triage"]);
  assert.match(lines.join("\n"), /diagnosing-bugs: left alone/);
});

/** An applied sandbox where the maintainer has since re-added grilling from another source. */
function readded(/** @type {import("node:test").TestContext} */ t) {
  const sb = applied(t);
  fakeCli(sb.repo).run("npx", ["-y", "skills@1.10.1", ...addCmd(`someone/fork#${C}`, ["grilling"], true)], { cwd: sb.repo });
  return sb;
}

test("an Update doesn't move a marked skill the maintainer re-added from another source: it unmarks it and says so", (t) => {
  const sb = readded(t);
  const before = skillTree(sb.repo)[".agents/skills/grilling/SKILL.md"];
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: moved(), answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [addCmd(`mattpocock/skills#${F}`, ["setup-matt", "triage"], true)]);
  assert.equal(skillTree(sb.repo)[".agents/skills/grilling/SKILL.md"], before);
  assert.equal(JSON.parse(sb.read("skills-lock.json").toString()).skills.grilling.source, "someone/fork");
  assert.deepEqual(sb.manifest().skills.installed, ["setup-matt", "triage"]);
  assert.match(lines.join("\n"), /grilling: left alone/);
});

test("turning a skill off never removes one the maintainer re-added from another source", (t) => {
  const sb = readded(t);
  const { run, calls } = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({ drop: [...PLAIN_SKILLS.drop, "grilling"] }), run });
  assert.deepEqual(calls, []);
  assert.ok(fs.existsSync(path.join(sb.repo, ".agents/skills/grilling/SKILL.md")));
  assert.deepEqual(sb.manifest().skills.installed, ["setup-matt", "triage"]);
});

test("an Update never removes a skill the Catalog dropped when the maintainer re-added it from another source", (t) => {
  const sb = readded(t);
  const next = catalog();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "grilling");
  const { run, calls } = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls, []);
  assert.ok(fs.existsSync(path.join(sb.repo, ".agents/skills/grilling/SKILL.md")));
  assert.deepEqual(sb.manifest().skills.installed, ["setup-matt", "triage"]);
});

// --- Apply: what Metastack installed, by its own record ----------------------

/** An applied sandbox that has pstack's tdd, with matt's planning skills, in `folders` mode. */
function withTdd(/** @type {import("node:test").TestContext} */ t, folders = "committed") {
  const sb = bootstrapped(t);
  const keep = { drop: PLAIN_SKILLS.drop.filter((n) => n !== "tdd") };
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(keep, folders), run: fakeCli(sb.repo).run });
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "setup-matt", "tdd", "triage"]);
  return { sb, keep };
}

/** The maintainer re-adds tdd from mattpocock/skills, another source the Catalog lists it under (as excluded). */
const readdTdd = (/** @type {any} */ sb) =>
  fakeCli(sb.repo).run("npx", ["-y", "skills@1.10.1", ...addCmd(`mattpocock/skills#${A}`, ["tdd"], true)], { cwd: sb.repo });

test("turning off a skill the maintainer re-added from another Catalog source never removes it", (t) => {
  const { sb, keep } = withTdd(t);
  readdTdd(sb);
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({ drop: [...keep.drop, "tdd"] }), run });
  assert.deepEqual(calls, []);
  assert.equal(JSON.parse(sb.read("skills-lock.json").toString()).skills.tdd.source, "mattpocock/skills");
  assert.ok(fs.existsSync(path.join(sb.repo, ".agents/skills/tdd/SKILL.md")));
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "setup-matt", "triage"]);
  assert.match(lines.join("\n"), /tdd: left alone/);
});

test("an Update whose Catalog drops a skill the maintainer re-added from another Catalog source never removes it", (t) => {
  const { sb } = withTdd(t);
  readdTdd(sb);
  const next = catalog();
  next.sources[1].skills = next.sources[1].skills.filter((s) => s.name !== "tdd");
  const { run, calls } = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls, []);
  assert.ok(fs.existsSync(path.join(sb.repo, ".agents/skills/tdd/SKILL.md")));
});

test("an Update whose Catalog drops a whole source removes the skills Metastack installed from it", (t) => {
  const { sb } = withTdd(t);
  const next = catalog();
  next.sources = next.sources.filter((e) => e.id !== "pstack");
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [removeCmd("tdd")]);
  assert.equal(fs.existsSync(path.join(sb.repo, ".agents/skills/tdd")), false);
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "setup-matt", "triage"]);
  assert.match(lines.join("\n"), /tdd: removed/);
});

test("the Manifest records the source and commit Metastack installed each skill from", (t) => {
  const { sb } = withTdd(t);
  assert.deepEqual(sb.manifest().skills.sources, {
    grilling: { source: "mattpocock/skills", commit: A },
    "setup-matt": { source: "mattpocock/skills", commit: A },
    tdd: { source: "michael-denyer/pstack-claude", commit: B },
    triage: { source: "mattpocock/skills", commit: A },
  });
});

/** Drop the Manifest's source record, as a Manifest written before it has none. */
function legacy(/** @type {any} */ sb) {
  const m = sb.manifest();
  delete m.skills.sources;
  sb.write(MANIFEST, JSON.stringify(m, null, 2) + "\n");
}

test("with no source record, a skill locked at its Catalog source and pin is Metastack's: an Update keeps it, leaves alone one the Catalog no longer chooses, and writes the record", (t) => {
  const { sb } = withTdd(t);
  legacy(sb);
  const next = catalog();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  next.sources[0].excluded.push(left("triage", "replaced upstream"));
  const { run, calls } = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [], "triage left the Catalog's choices, so with no record it isn't known to be Metastack's");
  assert.deepEqual(sb.manifest().skills.installed, ["grilling", "setup-matt", "tdd"]);
  assert.deepEqual(Object.keys(sb.manifest().skills.sources), ["grilling", "setup-matt", "tdd"]);
});

/** Each way a maintainer's own skill can sit where Metastack installed one, then an Update with no source record. */
const REPLACED = {
  "tdd re-added from a fork, then the Catalog drops pstack": {
    readd: (/** @type {any} */ sb) => fakeCli(sb.repo).run("npx", ["-y", "skills@1.10.1", ...addCmd(`someone/fork#${C}`, ["tdd"], true)], { cwd: sb.repo }),
    next: () => ({ ...catalog(), sources: catalog().sources.filter((e) => e.id !== "pstack") }),
    name: "tdd",
  },
  "tdd re-added from mattpocock/skills, then the Catalog drops tdd": {
    readd: readdTdd,
    next: () => {
      const c = catalog();
      c.sources[1].skills = c.sources[1].skills.filter((s) => s.name !== "tdd");
      return c;
    },
    name: "tdd",
  },
  "tdd re-added from mattpocock/skills, then the Catalog drops pstack": {
    readd: readdTdd,
    next: () => ({ ...catalog(), sources: catalog().sources.filter((e) => e.id !== "pstack") }),
    name: "tdd",
  },
  "grilling re-added from its own source at another commit with the maintainer's content": {
    readd: (/** @type {any} */ sb) => fakeCli(sb.repo, { content: { grilling: HAND } }).run("npx", ["-y", "skills@1.10.1", ...addCmd(`mattpocock/skills#${C}`, ["grilling"], true)], { cwd: sb.repo }),
    next: catalog,
    name: "grilling",
  },
};

for (const [what, { readd, next, name }] of Object.entries(REPLACED)) {
  test(`with no source record, an Update leaves the maintainer's skill alone: ${what}`, (t) => {
    const { sb } = withTdd(t);
    readd(sb);
    legacy(sb);
    const before = skillTree(sb.repo);
    const { run, calls } = fakeCli(sb.repo);
    const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next(), answers: null, run });
    assert.ok(calls.every((c) => !c.args.includes(name)), JSON.stringify(calls.map((c) => c.args.slice(2))));
    const after = skillTree(sb.repo);
    for (const rel of Object.keys(before).filter((r) => r.includes(`/${name}/`))) assert.equal(after[rel], before[rel], `${rel} changed`);
    assert.deepEqual(JSON.parse(after["skills-lock.json"]).skills[name], JSON.parse(before["skills-lock.json"]).skills[name]);
    assert.ok(!sb.manifest().skills.installed.includes(name));
    assert.match(lines.join("\n"), new RegExp(`${name}: left alone`));
  });
}

test("in ignored mode, a skill folder Metastack gives up loses its .gitignore lines, and the others keep theirs", (t) => {
  const { sb, keep } = withTdd(t, "ignored");
  sb.write(".gitignore", "node_modules/\n");
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills(keep, "ignored"), run: fakeCli(sb.repo).run });
  const ignored = () => sb.read(".gitignore").toString().split("\n");
  for (const n of ["grilling", "tdd", "triage"]) assert.ok(ignored().includes(`/.agents/skills/${n}`), `${n} is ignored: ${ignored()}`);

  // tdd re-added from elsewhere, and triage dropped by the Catalog.
  readdTdd(sb);
  const next = catalog();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run: fakeCli(sb.repo).run });
  const lines = ignored();
  for (const n of ["tdd", "triage"]) for (const dir of [".agents/skills", ".claude/skills"]) assert.ok(!lines.includes(`/${dir}/${n}`), `/${dir}/${n} is still ignored`);
  assert.ok(lines.includes("/.agents/skills/grilling") && lines.includes("/.claude/skills/metastack") && lines.includes("node_modules/"), lines.join("\n"));
});
