// The skill text's contracts an agent reads and the bootstrap evals check: what
// holds a bootstrap's commit, and where a repository's own rule lands.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const PACKAGE = path.resolve(import.meta.dirname, "..", "skills", "metastack");
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(PACKAGE, rel), "utf8");
/** The text of one numbered step, up to the next numbered step or heading. */
function step(/** @type {string} */ text, /** @type {RegExp} */ start) {
  const from = text.search(start);
  assert.notEqual(from, -1, `no step matching ${start}`);
  const rest = text.slice(from + 1);
  const end = rest.search(/\n(?:\d+\. |#)/);
  return end === -1 ? rest : rest.slice(0, end);
}

const HOLDS =
  "Four things hold the commit: the Installer hasn't exited 0, the skills step hasn't exited 0, `AGENTS.md` or the coding standards is missing, or a Guardrail's Proof ran and the Guardrail didn't block the planted violation.";
const UNPROVEN =
  "A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit";
const BLOCKED = "A setup skill that is blocked doesn't hold the commit";

test("only four things hold a bootstrap's commit, and a blocked setup skill isn't one of them", () => {
  const skill = read("SKILL.md");
  const commit = step(skill, /\n7\. /);
  assert.ok(commit.includes(HOLDS), "SKILL.md step 7 names the four holds");
  assert.ok(commit.includes(BLOCKED), "SKILL.md step 7 says a blocked setup skill doesn't hold the commit");
  assert.match(commit, /closing report/, "SKILL.md step 7 has blocked setups listed in the closing report");
  assert.doesNotMatch(skill, /blocked step holds back the commit|a module's setup is blocked/, "SKILL.md step 5 agrees with step 7");
  assert.ok(commit.includes(UNPROVEN), "SKILL.md step 7 lets an unproven Guardrail through");
  assert.ok(step(read("references/bootstrap.md"), /\n## 5\. /).includes(UNPROVEN), "bootstrap.md step 5 agrees with SKILL.md step 7");

  const setup = read("references/upstream-skills.md").split("## 2.")[1];
  assert.ok(setup.includes(BLOCKED), "upstream-skills.md step 2 says a blocked setup skill doesn't hold the commit");
  assert.match(setup, /closing report/, "upstream-skills.md step 2 has blocked setups listed in the closing report");
});

test("each rule from the repository's own files lands in exactly one place, and never as a Nothing yet row", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  assert.match(files, /lands in exactly one place: a row in the table in `AGENTS.md` when a tool checks it, in whole or in part, otherwise the coding standards/);
  for (const line of files.split("\n").filter((l) => l.includes("Nothing yet"))) {
    assert.match(line, /only[^.]*install\.mjs --rules[^.]*never[^.]*repository's own rule/, `a "Nothing yet" line allows it for a repository rule: ${line}`);
  }
  assert.doesNotMatch(files, /even when nothing enforces it yet/);
});

test("ui.components is the component library in the package's dependencies, null only when there is none", () => {
  const traits = read("references/bootstrap.md").split("## 2.")[0];
  assert.match(traits, /`ui\.components` is the component library found in the package's dependencies \(`shadcn`, `mui` and the like\), and `null` only when there is none/);
});

test("on an empty repository round 1 proposes the stack, and the later rounds offer for the stack confirmed", () => {
  const bootstrap = read("references/bootstrap.md");
  const empty = bootstrap.slice(bootstrap.indexOf("On an empty repository nothing is detected"));
  assert.match(empty.split("\n")[0], /propose the intended stack instead, with the Tested Environment as the recommended default, and make rounds 2 and 3 for the stack the maintainer confirms\. Propose only the language, runtime, package manager, UI and database: CI, an update bot and the other repository traits stay "none found" until the repository has them\./);
});

test("the interview is three short rounds, and `all` takes every recommendation left", () => {
  const bootstrap = read("references/bootstrap.md");
  const interview = bootstrap.slice(bootstrap.indexOf("## 2."), bootstrap.indexOf("## 3."));
  assert.deepEqual(interview.match(/^\*\*Round \d: [^*]+\*\*$/gm), ["**Round 1: what you found.**", "**Round 2: skills and approvals.**", "**Round 3: the opt-in modules.**"]);
  assert.match(interview, /Start it with the round itself: no account of what you ran or will run\. Keep a round to about fifteen lines of plain text, in the plain words SKILL\.md asks for: no table, no evidence, no tool lists/);
  assert.match(interview, /Leave the existing instruction files to round 3\. Ask whether that is right: `y`, or what to change\. Say that replying `all` confirms it and takes every recommendation, with no further rounds\./);
  assert.match(interview, /Any plain yes confirms a round: `y`, `yes`, `ok`\. `all`, in any round, takes every recommendation still unasked, the open choices included: [^.]*carry on without waiting for a reply\./);
  assert.match(interview, /A reply that already answers a later round's question settles it/);
});

test("the skill folder is named relative to the repository root, never as an absolute path", () => {
  for (const [rel, text] of [["SKILL.md", read("SKILL.md")], ["references/upstream-skills.md", read("references/upstream-skills.md")]]) {
    assert.match(text, /`<skill folder>` is this skill's folder relative to the repository root[^\n]*?, never an absolute path/, rel);
  }
});

test("from a copy outside the repository, step 1 installs the repository's own copy and hands over to it", () => {
  const first = step(read("SKILL.md"), /\n1\. Check that this skill's folder/);
  assert.match(first, /If it is, go to step 2\./);
  assert.match(first, /```sh\n\s*DO_NOT_TRACK=1 npx -y skills add NathanAB\/metastack -y --copy\n/, "the install is one exact command, without -g");
  assert.match(first, /If it fails, relay its output and stop\./);
  assert.match(first, /follow that file from step 2 with its folder as `<skill folder>`/);
  assert.match(first, /never run a script or read a reference from the copy outside the repository/);
  assert.doesNotMatch(first, /stop and tell the maintainer to install/);
});

test("every file the run writes stays inside the repository, temp files included, and edits use the file tool", () => {
  assert.match(read("SKILL.md"), /Every file the run writes stays inside the repository, temp files included\. Edit a file with your file tool, never a shell redirect/);
});

test("an existing style doc takes only the rules no tool checks", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  const doc = files.split("\n").find((l) => l.includes("An existing standards or style doc")) ?? "";
  assert.match(doc, /the rest go to the table in `AGENTS.md`/);
});

test("a Guardrail that can't be proven yet leaves the repository's own files as they were, and a later run proves it", () => {
  const five = step(read("references/bootstrap.md"), /\n## 5\. /);
  assert.match(five, /undo the edits its guide made to the repository's existing files \(`package\.json`, CI, tool configs\)[^.]*\. Keep the Installer's own files/);
  assert.match(five, /A commit never wires in a check that can't run/);
});

test("scratch files go inside the repository, never through a redirect to $TMPDIR or /tmp", () => {
  const rule = /Never write to `\$TMPDIR`, `\/tmp` or any other folder outside the repository, not even through a shell redirect\. A scratch file, such as one to try a tool, goes inside the repository and is removed before you show the diff/;
  assert.match(read("SKILL.md"), rule);
  assert.match(read("references/guardrail-proof.md"), rule);
});

test("`AGENTS.md`'s pointers say where a thing is and when to read it, and never restate a rule", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  assert.match(files, /Every pointer or description in `AGENTS.md` says where a thing is and when to read it, and never restates a rule/);
});

test("offer reads its traits from .metastack/answers.json, and a scratch file is gone before the Installer runs", () => {
  const bootstrap = read("references/bootstrap.md");
  assert.match(bootstrap, /skills\.mjs offer --answers \.metastack\/answers\.json`, after writing `\{ "traits": <the traits the maintainer confirmed> \}` to `\.metastack\/answers\.json` with your file tool/);
  assert.doesNotMatch(bootstrap, /offer --answers -/);
  assert.match(read("SKILL.md"), /Remove any scratch file you wrote before you run the Installer/);
});

test("an existing style doc takes rules only from a file that moves into it, never from one that stays", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  const doc = files.split("\n").find((l) => l.includes("An existing standards or style doc")) ?? "";
  assert.match(doc, /only the rules no tool checks from an instruction file whose content moves into it, such as a root `CLAUDE\.md`; never from a file that stays as it is/);
});

test("an existing AGENTS.md keeps every line but its rules, which go where the one-place rule sends them", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  const agents = files.split("\n").find((l) => l.includes("An existing `AGENTS.md`")) ?? "";
  assert.match(agents, /Keep every line of it that isn't one of its rules; move each rule to the one place the paragraph above sends it/);
});

test("step 5 sets up each Guardrail with no Proof on a later run, and an unproven one keeps only the Installer's files", () => {
  const five = read("references/bootstrap.md").split("## 5.")[1];
  assert.match(five.split("\n").find((l) => l.startsWith("Run this after")) ?? "", /the newly enabled ones and each Guardrail `install\.mjs --rules` names with no Guardrail Proof recorded on a later run/);
  assert.match(five, /A Guardrail that is not enforced keeps the files the Installer wrote/);
});

test("after `all`, a setup skill's open questions take the recommendation and aren't asked", () => {
  const setup = read("references/upstream-skills.md");
  assert.match(setup, /When the maintainer replied `all` in the interview, don't ask: take your recommendation for each such question, and list what you took in your closing report\./);
});

test("the skill speaks to the maintainer in plain words, never Metastack's own terms", () => {
  const skill = read("SKILL.md");
  assert.match(skill, /Metastack's own terms are for these instructions, never for the maintainer\. Everything you say to the maintainer, and every file you write for the repository, uses plain words/);
  assert.match(skill, /Never say "Engineering System", "Tested Environment" or "Adapted": say whether the stack is the one Metastack is tested on\./);
  const round1 = read("references/bootstrap.md").split("**Round 2:")[0];
  assert.match(round1, /say Metastack isn't tested on this stack, so the setup is fitted to it and each guardrail turned on is proven here\./);
});
