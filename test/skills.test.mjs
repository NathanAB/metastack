// The Catalog of Upstream Skills and skills.mjs, offline: trait tests, Catalog
// validation, selection, the offer, the plan, apply with a stand-in skills CLI,
// and check with a stand-in GitHub reader.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MANIFEST, PACKAGE, TESTED_PACKAGE, answers, sandbox } from "./helpers.mjs";
import {
  TRAITS,
  apply,
  check,
  entryOf,
  frontmatterName,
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

const skill = (/** @type {string} */ name, dir = "skills") => ({ name, path: `${dir}/${name}`, why: `why ${name}` });
const left = (/** @type {string} */ name, why = `not ${name}`) => ({ name, why });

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
      marketing: { title: "Marketing", summary: "Write copy." },
    },
    sources: [
      {
        id: "matt", pack: "planning", source: "mattpocock/skills", revision: A, when: "always", setup: "setup-matt",
        skills: [skill("setup-matt"), skill("grilling"), skill("triage")],
        excluded: [left("loop-me"), left("tdd", "same name as pstack's")],
      },
      {
        id: "pstack", pack: "building", source: "michael-denyer/pstack-claude", revision: B, when: "always",
        origin: "cursor/plugins (folder pstack/), written for Cursor", setup: "setup-pstack",
        skills: [skill("setup-pstack"), skill("tdd"), skill("poteto-mode")],
        excluded: [left("bro")],
      },
      { id: "ops", pack: "building", source: "acme/ops", revision: C, when: "service", skills: [skill("observability")], excluded: [] },
      { id: "shadcn", pack: "ui", source: "shadcn/ui", revision: D, when: "shadcn", skills: [skill("shadcn-ui")], excluded: [] },
      { id: "design", pack: "ui", source: "acme/design", revision: E, when: "ui", skills: [skill("frontend-polish")], excluded: [left("logo-maker")] },
      { id: "tf", pack: "infra", source: "hashicorp/agent-skills", revision: F, when: "terraform", skills: [skill("terraform-style")], excluded: [] },
      {
        id: "mkt", pack: "marketing", source: "acme/marketing", revision: G, when: "on-request",
        skills: [skill("copywriting"), skill("seo")], excluded: [left("cold-email")],
      },
      { id: "mkt2", pack: "marketing", source: "acme/more-marketing", revision: H, when: "on-request", skills: [skill("launch")], excluded: [left("cold-email")] },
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
  const s = selectSkills(c, PLAIN, { packs: ["marketing"], add: ["loop-me", "bro"], drop: ["triage", "tdd"] });
  assert.deepEqual(s, ["setup-matt", "grilling", "loop-me", "setup-pstack", "poteto-mode", "bro", "copywriting", "seo", "launch"]);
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
  assert.throws(() => entryOf(c, "cold-email"), /cold-email.*"mkt".*"mkt2"/s);
  assert.throws(() => selectSkills(c, PLAIN, { add: ["cold-email"] }), /cold-email.*"mkt".*"mkt2"/s);
});

for (const [label, choice, message] of /** @type {const} */ ([
  ["an unknown pack", { packs: ["games"] }, /games.*planning, building, ui, infra, marketing/s],
  ["an unknown added skill", { add: ["nope"] }, /nope.*grilling/s],
  ["an unknown dropped skill", { drop: ["nope"] }, /nope.*grilling/s],
  ["packs that isn't a list", { packs: "ui" }, /packs/],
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
  assert.match(lines[1], /^Building: michael-denyer\/pstack-claude \(origin: cursor\/plugins \(folder pstack\/\), written for Cursor\), acme\/ops, 4 skills\./);
  assert.match(lines[2], /^UI: shadcn\/ui, acme\/design, 2 skills\..*Offered because .*shadcn.*UI/i);
  assert.equal(lines[3], "On request, by the id to name in skills.packs: marketing (Marketing, 3 skills).");
  assert.doesNotMatch(out, /Infrastructure|grilling/);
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
  for (const line of ["  copywriting: why copywriting", "  launch: why launch", "  left out: cold-email: not cold-email"]) assert.ok(tail.includes(line + "\n"), `missing ${line} in\n${tail}`);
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

test("a first apply installs each group at its pin, lists the setup skills and marks the selection", () => {
  const c = validateCatalog(catalog());
  const p = plan({ catalog: c, marked: [], lock: {}, selection: ["grilling", "setup-matt", "tdd", "loop-me", "setup-pstack"], folders: "committed" });
  assert.deepEqual(p.commands, [
    ["add", `mattpocock/skills#${A}`, "-y", "--copy", "--skill", "setup-matt", "grilling", "loop-me"],
    ["add", `michael-denyer/pstack-claude#${B}`, "-y", "--copy", "--skill", "setup-pstack", "tdd"],
  ]);
  assert.deepEqual(p.setup, ["setup-matt", "setup-pstack"]);
  assert.deepEqual(p.marks, ["grilling", "loop-me", "setup-matt", "setup-pstack", "tdd"]);
  assert.ok(p.steps.every((s) => s.action === "install"), JSON.stringify(p.steps));
});

test("ignored skill folders install as links: no --copy", () => {
  const p = plan({ catalog: validateCatalog(catalog()), marked: [], lock: {}, selection: ["grilling"], folders: "ignored" });
  assert.deepEqual(p.commands, [["add", `mattpocock/skills#${A}`, "-y", "--skill", "grilling"]]);
});

test("two entries pinned to the same commit of one source install in one command", () => {
  const raw = catalog();
  raw.sources[2].source = "Mattpocock/Skills";
  raw.sources[2].revision = A;
  const p = plan({ catalog: validateCatalog(raw), marked: [], lock: {}, selection: ["observability", "tdd", "grilling"], folders: "ignored" });
  assert.deepEqual(p.commands, [
    ["add", `mattpocock/skills#${A}`, "-y", "--skill", "grilling", "observability"],
    ["add", `michael-denyer/pstack-claude#${B}`, "-y", "--skill", "tdd"],
  ]);
});

test("a skill the maintainer installed is kept, never taken over or marked", () => {
  const p = plan({ catalog: validateCatalog(catalog()), marked: [], lock: lockOf({ grilling: `someone/fork#${C}` }), selection: ["grilling", "triage"], folders: "ignored" });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "kept"], ["triage", "install"]]);
  assert.deepEqual(p.commands, [["add", `mattpocock/skills#${A}`, "-y", "--skill", "triage"]]);
  assert.deepEqual(p.marks, ["triage"]);
});

test("a marked skill at its pin is unchanged; one at an older commit moves; setup runs only when new", () => {
  const lock = lockOf({ grilling: `MattPocock/skills#${A}`, "setup-pstack": `michael-denyer/pstack-claude#${C}`, tdd: `michael-denyer/pstack-claude#${C}` });
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["grilling", "setup-pstack", "tdd"], lock, selection: null, folders: "ignored" });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "unchanged"], ["setup-pstack", "move"], ["tdd", "move"]]);
  assert.deepEqual(p.commands, [["add", `michael-denyer/pstack-claude#${B}`, "-y", "--skill", "setup-pstack", "tdd"]]);
  assert.deepEqual(p.setup, []);
  assert.equal(p.steps[1].from, C);
  assert.deepEqual(p.marks, ["grilling", "setup-pstack", "tdd"]);
});

test("an Update removes what the Catalog dropped and unmarks what the maintainer removed by hand", () => {
  const lock = lockOf({ grilling: `mattpocock/skills#${A}`, retired: `mattpocock/skills#${A}` });
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["gone", "grilling", "retired", "triage"], lock, selection: null, folders: "ignored" });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["grilling", "unchanged"], ["triage", "unmark"], ["gone", "unmark"], ["retired", "remove"]]);
  assert.deepEqual(p.commands, [["remove", "retired", "-y"]]);
  assert.deepEqual(p.marks, ["grilling"]);
});

test("a new selection removes a marked skill the maintainer dropped, and reinstalls one chosen again", () => {
  const lock = lockOf({ grilling: `mattpocock/skills#${A}` });
  const p = plan({ catalog: validateCatalog(catalog()), marked: ["grilling", "triage"], lock, selection: ["triage"], folders: "ignored" });
  assert.deepEqual(p.steps.map((s) => [s.name, s.action]), [["triage", "install"], ["grilling", "remove"]]);
  assert.deepEqual(p.commands, [["remove", "grilling", "-y"], ["add", `mattpocock/skills#${A}`, "-y", "--skill", "triage"]]);
  assert.deepEqual(p.marks, ["triage"]);
});

// --- Apply -----------------------------------------------------------------

/**
 * A stand-in for `npx -y skills@... add|remove`: records each call and edits
 * skills-lock.json the way the real CLI does.
 * @param {string} repo @param {{ failAt?: number, skipLock?: boolean }} [opts]
 */
function fakeCli(repo, { failAt = -1, skipLock = false } = {}) {
  /** @type {{ cmd: string, args: string[], cwd: string }[]} */
  const calls = [];
  const file = path.join(repo, "skills-lock.json");
  /** @param {string} cmd @param {string[]} args @param {{ cwd: string }} opts */
  const run = (cmd, args, { cwd }) => {
    calls.push({ cmd, args, cwd });
    if (calls.length - 1 === failAt) return { status: 1, output: "boom from the skills CLI" };
    if (skipLock) return { status: 0, output: "" };
    const lock = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { version: 2, skills: {} };
    const [, , verb, ...rest] = args;
    if (verb === "add") {
      const [source, rev] = rest[0].split("#");
      for (const name of rest.slice(rest.indexOf("--skill") + 1)) lock.skills[name] = { source, ref: rev, commit: rev, sourceType: "github" };
    } else {
      for (const name of rest.filter((a) => a !== "-y")) delete lock.skills[name];
    }
    fs.writeFileSync(file, JSON.stringify(lock, null, 2) + "\n");
    return { status: 0, output: "" };
  };
  return { run, calls };
}

/** A bootstrapped sandbox with an empty v2 lock. */
function bootstrapped(/** @type {import("node:test").TestContext} */ t) {
  const sb = sandbox(t);
  sb.write("skills-lock.json", '{ "version": 2, "skills": {} }\n');
  const r = sb.bootstrap(answers());
  assert.equal(r.status, 0, r.output);
  return sb;
}

const withSkills = (/** @type {object} */ skills, folders = "committed") => ({ ...answers(), skills, skillFolders: folders });

test("apply refuses a repository the Installer hasn't bootstrapped", (t) => {
  const sb = sandbox(t);
  const { run, calls } = fakeCli(sb.repo);
  assert.throws(() => apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({}), run }), (/** @type {any} */ e) => e.code === 1 && /Installer/.test(e.message));
  assert.equal(calls.length, 0);
});

test("apply refuses a Manifest at another metastack revision", (t) => {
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
  assert.deepEqual(calls.map((c) => [c.cmd, ...c.args.slice(0, 4)]), [
    ["npx", "-y", "skills@1.10.1", "add", `mattpocock/skills#${A}`],
    ["npx", "-y", "skills@1.10.1", "add", `michael-denyer/pstack-claude#${B}`],
  ]);
  assert.ok(calls.every((c) => c.cwd === sb.repo && c.args.includes("--copy") && !c.args.includes("-a")));
  const m = sb.manifest();
  assert.deepEqual(Object.keys(m), [...Object.keys(before), "skills"]);
  assert.deepEqual(m.skills, {
    folders: "committed",
    choice: { packs: [], add: [], drop: ["frontend-polish", "shadcn-ui", "observability"] },
    installed: ["grilling", "poteto-mode", "setup-matt", "setup-pstack", "tdd", "triage"],
  });
  assert.equal(sb.read(MANIFEST).toString(), JSON.stringify(m, null, 2) + "\n");
  const out = lines.join("\n");
  assert.match(out, new RegExp(`grilling: installed at ${A.slice(0, 7)}`));
  assert.match(out, /Run these setup skills now: setup-matt, setup-pstack/);
});

test("an Update without answers moves pins, removes dropped skills and leaves the maintainer's alone", (t) => {
  const sb = bootstrapped(t);
  const first = fakeCli(sb.repo);
  apply({ repo: sb.repo, pkg: PACKAGE, catalog: catalog(), answers: withSkills({ drop: ["frontend-polish", "shadcn-ui", "observability", "tdd", "setup-pstack", "poteto-mode"] }, "ignored"), run: first.run });
  first.run("npx", ["-y", "skills@1.10.1", "add", `someone/else#${C}`, "--skill", "mine"], { cwd: sb.repo });

  const next = catalog();
  next.sources[0].revision = F;
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [["remove", "triage", "-y"], ["add", `mattpocock/skills#${F}`, "-y", "--skill", "setup-matt", "grilling"]]);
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
  assert.deepEqual(sb.manifest().skills, { folders: "ignored", choice, installed: ["grilling", "loop-me", "setup-matt", "triage"] });

  const next = catalog();
  next.sources[0].skills = next.sources[0].skills.filter((s) => s.name !== "triage");
  next.sources[0].excluded.push(left("triage", "replaced upstream"));
  const { run, calls } = fakeCli(sb.repo);
  const lines = apply({ repo: sb.repo, pkg: PACKAGE, catalog: next, answers: null, run });
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [["remove", "triage", "-y"]]);
  assert.deepEqual(sb.manifest().skills, { folders: "ignored", choice, installed: ["grilling", "loop-me", "setup-matt"] });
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
  assert.deepEqual(calls.map((c) => c.args.slice(2)), [["add", `mattpocock/skills#${A}`, "-y", "--skill", "diagnosing-bugs"]]);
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
  assert.ok(!sb.manifest().skills.installed.includes("loop-me"));
  assert.match(lines.join("\n"), /loop-me.*no longer in the Catalog/);
  assert.match(lines.join("\n"), /bro.*no longer in the Catalog/);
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
  assert.match(r.stderr, /^metastack: .*Installer/);
});

// --- Check -----------------------------------------------------------------

/**
 * A stand-in GitHub where each Catalog entry is fine unless `over` says otherwise.
 * @param {{ repos?: Record<string, { fullName: string, defaultBranch: string } | null>, commits?: string[], names?: Record<string, string | null>, ahead?: number }} over
 */
function fakeGitHub(over = {}) {
  return {
    repo: (/** @type {string} */ s) => (over.repos && s in over.repos ? over.repos[s] : { fullName: s, defaultBranch: "main" }),
    hasCommit: (/** @type {string} */ _s, /** @type {string} */ rev) => !over.commits?.includes(rev),
    skillName: (/** @type {string} */ _s, /** @type {string} */ _rev, /** @type {string} */ p) => (over.names && p in over.names ? over.names[p] : p.split("/").at(-1) ?? null),
    aheadBy: async () => over.ahead ?? 0,
  };
}

test("check passes a Catalog whose pins all resolve, reporting how far each branch moved", async () => {
  const r = await check(validateCatalog(catalog()), fakeGitHub({ ahead: 3 }));
  assert.equal(r.failed, false, r.lines.join("\n"));
  assert.match(r.lines.join("\n"), /^ok\s+matt: moved ahead by 3 commits on main$/m);
});

for (const [label, gh, message] of /** @type {const} */ ([
  ["a removed repository", { repos: { "acme/ops": null } }, /^FAIL ops: removed/m],
  ["a renamed repository", { repos: { "acme/ops": { fullName: "acme/operations", defaultBranch: "main" } } }, /^FAIL ops: renamed to acme\/operations/m],
  ["a pin that does not resolve", { commits: [C] }, /^FAIL ops: pin c{40} does not resolve/m],
  ["a missing skill", { names: { "skills/triage": null } }, /^FAIL matt: skill triage missing at skills\/triage/m],
  ["a misnamed skill", { names: { "skills/triage": "triage-issues" } }, /^FAIL matt: skill triage misnamed.*triage-issues/m],
])) {
  test(`check fails on ${label}`, async () => {
    const r = await check(validateCatalog(catalog()), fakeGitHub(/** @type {any} */ (gh)));
    assert.equal(r.failed, true);
    assert.match(r.lines.join("\n"), message);
  });
}

test("a repository renamed only in case still passes", async () => {
  const r = await check(validateCatalog(catalog()), fakeGitHub({ repos: { "acme/ops": { fullName: "Acme/Ops", defaultBranch: "main" } } }));
  assert.equal(r.failed, false, r.lines.join("\n"));
});

for (const [text, name] of /** @type {const} */ ([
  ["---\nname: grilling\ndescription: x\n---\n# body", "grilling"],
  ['---\r\ndescription: "y"\r\nname: "triage"\r\n---\r\n', "triage"],
  ["# no frontmatter\nname: nope\n", null],
])) {
  test(`frontmatterName reads ${JSON.stringify(name)}`, () => assert.equal(frontmatterName(text), name));
}
