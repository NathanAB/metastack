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
  assert.match(files, /lands in exactly one place\. A rule an existing `AGENTS\.md` states stays in `AGENTS\.md`/);
  assert.match(files, /Any other rule goes to a row in the table in `AGENTS\.md` when a tool checks it, in whole or in part, otherwise to the coding standards/);
  for (const line of files.split("\n").filter((l) => l.includes("Nothing yet"))) {
    assert.match(line, /only[^.]*install\.mjs --rules[^.]*never[^.]*repository's own rule/, `a "Nothing yet" line allows it for a repository rule: ${line}`);
  }
  assert.doesNotMatch(files, /even when nothing enforces it yet/);
});

test("ui.components is the component library in the package's dependencies, null only when there is none", () => {
  const traits = read("references/bootstrap.md").split("## 2.")[0];
  assert.match(traits, /`ui\.components` is the component library found in the package's dependencies \(`shadcn`, `mui` and the like\), and `null` only when there is none/);
});

test("on an empty repository the first message proposes the stack, lists the plan and asks only its name and purpose", () => {
  // An eval run asked three numbered questions, guessed the name, and said which stack Metastack is tested on.
  const bootstrap = read("references/bootstrap.md");
  const empty = bootstrap.slice(bootstrap.indexOf("**An empty repository.**"), bootstrap.indexOf("## 3."));
  const plan = empty.slice(empty.indexOf("```\n") + 4, empty.lastIndexOf("\n```"));
  assert.match(plan, /^This repository is empty, so I'd start it on TypeScript on Bun with React, Vite and shadcn, and no database\.\n\nI'll set up:\n- /);
  assert.ok(plan.endsWith("\n\nWhat should it be called, and what is it for?"));
  assert.doesNotMatch(plan, /tested|^\d\. /im);
  assert.match(empty, /only the language, runtime, package manager, UI and database\. CI, an update bot and the other repository traits stay "none found" until the repository has them\./);
  assert.match(empty, /with no numbered choices and no other question: not which stack, not whether it needs a database, not a guess at the name\./);
});

test("the interview is one message saying what will be set up, confirmed once", () => {
  const bootstrap = read("references/bootstrap.md");
  const interview = bootstrap.slice(bootstrap.indexOf("## 2."), bootstrap.indexOf("## 3."));
  assert.match(interview, /^## 2\. Say what you will set up, and ask once$/m);
  // A maintainer answered question after question with the recommended choice: installing Metastack was already the choice.
  assert.match(interview, /A maintainer who installs Metastack has already chosen what it does: the skills, the guardrails and the way of working\. Don't ask them to choose each again\./);
  const opens = interview.indexOf("```\n") + 4;
  const plan = interview.slice(opens, interview.indexOf("\n```", opens));
  assert.deepEqual(plan.split("\n").map((l) => l.replace(/^(- )?(\d+ )?/, "$1").split(/[ :,.]/).slice(0, 2).join(" ")), [
    "TypeScript on", "", "I'll set", "- skills", "- guardrails", "- oxlint", "- Agents", "", "Go ahead?", "1 ", "2 ",
  ]);
  assert.ok(plan.endsWith("Go ahead?\n1. Yes\n2. Let me change something"));
  assert.ok(plan.split("\n").every((l) => l.split(" ").length <= 17), "each line of the plan is short enough to scan");
  assert.match(interview, /Each line is at most fifteen words[^\n]*The message names no file, folder, command or setting, holds no parentheses and no line beyond these, and gives no evidence and no account of what you ran\. The two choices are these words, with neither marked as recommended\./);
  assert.deepEqual(interview.match(/^- \*\*[^*]+\*\*/gm), [
    "- **The stack sentence**", "- **The skills line**", "- **The guardrails line**", "- **The tools line**", "- **The last line**",
    "- **The skill folders.**", "- **Each choice a module leaves open**", "- **Everything a module's `guide.md` leaves open**", "- **A check that can't be proven as the repository stands**",
  ]);
  assert.match(interview, /"Yes", `y` or any plain agreement: carry on, with no further message until the work needs one\. A reply that changes something, in the maintainer's own words, settles it/);
  assert.deepEqual(interview.match(/^\d\. \*\*[^*]+\*\*/gm), ["1. **A large reformat.**", "2. **Something these instructions didn't expect,**"]);
  assert.match(interview, /neither choice is recommended\. Nothing can measure it until the formatter is installed and fitted, so ask it in step 5/);
});

test("skill folders are committed once, with links, unless the repository ignores them", () => {
  // A run committed 75 skills twice, as copies under two folders: 1,468 files.
  const bootstrap = read("references/bootstrap.md");
  assert.match(bootstrap, /\*\*The skill folders\.\*\* Commit them, so teammates and cloud agents get the same skills with no extra step: each skill's files once under `\.agents\/skills\/`, and a link to them in every other skill folder\. Keep them out of git only when an ignore line already covers the skill folders/);
  const skill = read("SKILL.md");
  assert.match(skill, /Never replace a link with a copy\./);
  assert.doesNotMatch(skill, /--copy/);
  assert.match(skill, /a fresh clone gets the skills with `npx skills install`/);
});

test("the report names as proven only what a recorded proof covers, and nothing is created or asked about on a shared service", () => {
  // The same run reported five guardrails "each proven to block" with four proofs, and asked about a label and a check it couldn't prove.
  const skill = read("SKILL.md");
  assert.match(skill, /A guardrail is on the proven line only when `install\.mjs --proof` recorded its proof in this run and `\.metastack\/manifest\.json` still holds it: count and name those and no others\./);
  assert.match(skill, /The worktree option has scripts and no proof, so it is never on that line/);
  assert.doesNotMatch(skill.slice(skill.indexOf("Set up:"), skill.indexOf("Do next:")), /proven to block:.*worktrees/);
  assert.match(read("references/upstream-skills.md"), /Create nothing on a service other people see, such as labels on the issue tracker, and don't ask to\./);
  assert.match(read("references/upstream-skills.md"), /Decline the offer during bootstrap\. When the repository has an app or service to run and no verification skill of its own, add one line under "Do next:"/);
  assert.match(read("references/bootstrap.md"), /Leave the repository's script as it is and that check unproven, and name it on the report's not-enforced line\./);
});

test("a repository with no install step that wires the checks gets one setup command, not a list of manual steps", () => {
  // A bootstrap on a Foundry repository told each teammate to install two tools and run git config by hand.
  const guide = read("modules/commit-gate/guide.md");
  assert.match(guide, /copy `repo-owned\/setup\.sh` to `scripts\/setup\.sh`, executable\. Fill its two settings and nothing else: `TOOLS`/);
  assert.match(guide, /make it the first step of the README's setup section and of the setup lines in `AGENTS\.md`/);
  assert.match(guide, /Never leave the setup as a list of manual steps/);
  assert.match(read("modules/secret-safety/guide.md"), /A scanner the package manager doesn't install goes in `scripts\/setup\.sh`/);
});

test("in a sandbox the agent runs the blocked commands outside it without a message asking leave", () => {
  // Three eval runs followed a yes to the plan with a second question, "May I run those commands outside the sandbox?".
  const skill = read("SKILL.md");
  assert.match(skill, /Run each of these outside the sandbox from the start\. Don't ask the maintainer's leave in a message of your own: your coding agent asks them itself, in its own prompt/);
  assert.match(read("references/bootstrap.md"), /The plan carries no other question, and no message follows a yes to ask leave to run commands outside a sandbox/);
  assert.match(skill, /The skills step is the one exception: outside the sandbox it prints a line as it starts each download and is then quiet for a minute or more\. Never stop it there/);
});

test("a bootstrap on the default branch moves to its own branch first, and never pushes it", () => {
  // A real run committed the whole setup, a 13,000-line reformat included, straight onto the maintainer's local main.
  const skill = read("SKILL.md");
  assert.match(skill, /\*\*Work on a branch\.\*\* Once the maintainer has agreed to the plan, and before the first command that changes a file, look at the current branch\. On the repository's default branch, switch to a new one, `chore\/metastack-<revision>`/);
  assert.match(skill, /On any other branch stay where you are, since the maintainer chose it, and in a repository with no commits yet stay too\. Never push the branch or open a pull request unless the maintainer asks\./);
  assert.match(skill, /When you made a branch, its first line is to review the branch and merge it\./);
});

test("each guardrail has a fixed one-line summary to give when the maintainer asks about it", () => {
  const bootstrap = read("references/bootstrap.md");
  assert.match(bootstrap, /each guardrail's `summary` from `module\.json` word for word/);
  for (const m of fs.readdirSync(path.join(PACKAGE, "modules"))) {
    const file = path.join(PACKAGE, "modules", m, "module.json");
    if (!fs.existsSync(file)) continue;
    const { summary } = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(typeof summary, "string", `${m} has a summary`);
    assert.ok(summary.length <= 90 && !/[.\n]/.test(summary) && /^[a-z]/.test(summary), `${m}: one lowercase line of at most 90 characters with no full stop, got ${JSON.stringify(summary)}`);
  }
});

test("the skill folder is named relative to the repository root, never as an absolute path", () => {
  for (const [rel, text] of [["SKILL.md", read("SKILL.md")], ["references/upstream-skills.md", read("references/upstream-skills.md")]]) {
    assert.match(text, /`<skill folder>` is this skill's folder relative to the repository root[^\n]*?, never an absolute path/, rel);
  }
});

test("from a copy outside the repository, step 1 installs the repository's own copy and hands over to it", () => {
  const first = step(read("SKILL.md"), /\n1\. Check that this skill's folder/);
  assert.match(first, /If it is, go to step 2\./);
  assert.match(first, /```sh\n\s*DO_NOT_TRACK=1 npx -y skills add NathanAB\/metastack -y\n/, "the install is one exact command, without -g");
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
  assert.match(bootstrap, /skills\.mjs offer --answers \.metastack\/answers\.json`, after writing `\{ "traits": <the traits you found> \}` to `\.metastack\/answers\.json` with your file tool/);
  assert.doesNotMatch(bootstrap, /offer --answers -/);
  assert.match(read("SKILL.md"), /Remove any scratch file you wrote before you run the Installer/);
});

test("an existing style doc takes rules only from a file that moves into it, never from one that stays", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  const doc = files.split("\n").find((l) => l.includes("An existing standards or style doc")) ?? "";
  assert.match(doc, /only the rules no tool checks from an instruction file whose content moves into it, such as a root `CLAUDE\.md`; never from a file that stays as it is/);
});

test("an existing AGENTS.md keeps every line, its rules included: none moves to the coding standards", () => {
  // A bootstrap moved what a contract pull request must meet out of AGENTS.md, behind a pointer agents may not follow.
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  const agents = files.split("\n").find((l) => l.includes("An existing `AGENTS.md`")) ?? "";
  assert.match(agents, /stays where it is, with every line of it, its rules included\. Never move a rule out of it, into the coding standards or anywhere else, and never shorten one to a pointer/);
  assert.match(agents, /For a rule of its that a tool checks, add a table row that names the tool and leave the rule where it is/);
  assert.doesNotMatch(files, /move each rule to the one place/);
});

test("step 5 sets up each Guardrail with no Proof on a later run, and an unproven one keeps only the Installer's files", () => {
  const five = read("references/bootstrap.md").split("## 5.")[1];
  assert.match(five.split("\n").find((l) => l.startsWith("Run this after")) ?? "", /the newly enabled ones and each Guardrail `install\.mjs --rules` names with no Guardrail Proof recorded on a later run/);
  assert.match(five, /A Guardrail that is not enforced keeps the files the Installer wrote/);
});

test("a setup skill's open question takes the recommendation when there is a clear one, and is asked alone otherwise", () => {
  const setup = read("references/upstream-skills.md");
  assert.match(setup, /take your recommendation when you have a clear one, [^.]*and list what you took in your closing report\. Ask the maintainer only when you have none, one question per message, in the form the interview uses\./);
});

test("the skill speaks to the maintainer in plain words, never Metastack's own terms", () => {
  const skill = read("SKILL.md");
  assert.match(skill, /Metastack's own terms are for these instructions, never for the maintainer\. Everything you say to the maintainer, and every file you write for the repository, uses plain words/);
  assert.match(skill, /Never say "Engineering System", "Tested Environment" or "Adapted"\. Whether the stack is the one Metastack is tested on goes in `AGENTS\.md`/);
  const first = read("references/bootstrap.md").split("- **The skills line**")[0];
  assert.match(first, /Say nothing about whether Metastack is tested on this stack/);
});

test("the skill says what to do when a repository isn't what its instructions expect", () => {
  const skill = read("SKILL.md");
  const at = skill.indexOf("## When the repository isn't what these instructions expect");
  assert.ok(at > 0 && at < skill.indexOf("## Steps"), "the section comes before the steps");
  const section = skill.slice(at, skill.indexOf("## Steps"));
  assert.match(section, /Find the nearest way that keeps the Principle\./);
  assert.match(section, /Ask one plain question, in the interview's form, when it adds or replaces a tool, leaves a check out/);
  assert.match(section, /A guardrail reached by another route still has to refuse a planted violation before it counts\./);
  assert.match(section, /Don't weaken a check so its proof passes, don't report a proof that didn't run/);
  for (const m of ["commit-gate", "quality-gate", "design-system", "secret-safety", "supply-chain", "worktree"])
    assert.match(read(`modules/${m}/guide.md`), /^\*\*Principle\.\*\* /m, `${m}'s guide opens with its Principle`);
});
