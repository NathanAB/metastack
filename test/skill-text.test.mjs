// The skill text's contracts an agent reads and the bootstrap evals check: that
// the machine is checked first and changed only through its own command, what
// holds a repository's commit, and where a repository's own rule lands.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const PACKAGE = path.resolve(import.meta.dirname, "..", "skills", "metastack");
const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(PACKAGE, rel), "utf8");
const GUIDES = fs.readdirSync(path.join(PACKAGE, "modules")).filter((m) => fs.existsSync(path.join(PACKAGE, "modules", m, "guide.md"))).map((m) => `modules/${m}/guide.md`);
/** Every file of instructions the agent running the skill reads. */
const INSTRUCTIONS = ["SKILL.md", ...fs.readdirSync(path.join(PACKAGE, "references")).map((f) => `references/${f}`), ...GUIDES];
/** The text of one numbered step, up to the next numbered step or heading. */
function step(/** @type {string} */ text, /** @type {RegExp} */ start) {
  const from = text.search(start);
  assert.notEqual(from, -1, `no step matching ${start}`);
  const rest = text.slice(from + 1);
  const end = rest.search(/\n(?:\d+\. |#)/);
  return end === -1 ? rest : rest.slice(0, end);
}

/** The answers example in bootstrap.md step 3, parsed: what an agent copies its own answers from. */
const ANSWERS = JSON.parse(read("references/bootstrap.md").split("## 3.")[1].split("```json\n")[1].split("\n```")[0]);

const HOLDS =
  "Three things hold the commit: the Installer hasn't exited 0, `AGENTS.md` or the coding standards is missing, or a Guardrail's Proof ran and the Guardrail didn't block the planted violation.";
const UNPROVEN =
  "A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit";
const BLOCKED = "A setup skill that is blocked doesn't hold the commit";

test("only three things hold a repository's commit, and neither skills nor a blocked setup skill is one of them", () => {
  const skill = read("SKILL.md");
  const commit = step(skill, /\n6\. Commit only a whole result/);
  assert.ok(commit.includes(HOLDS), "SKILL.md step 6 names the three holds");
  assert.ok(commit.includes(BLOCKED), "SKILL.md step 6 says a blocked setup skill doesn't hold the commit");
  assert.match(commit, /closing report/, "SKILL.md step 6 has blocked setups listed in the closing report");
  assert.doesNotMatch(skill, /blocked step holds back the commit|a module's setup is blocked|skills step/, "no other step adds a hold");
  assert.ok(commit.includes(UNPROVEN), "SKILL.md step 6 lets an unproven Guardrail through");
  assert.ok(step(read("references/bootstrap.md"), /\n## 5\. /).includes(UNPROVEN), "bootstrap.md step 5 agrees with SKILL.md step 6");

  const setup = read("references/setup-skills.md").split("## 2.")[1];
  assert.ok(setup.includes(BLOCKED), "setup-skills.md step 2 says a blocked setup skill doesn't hold the commit");
  assert.match(setup, /closing report/, "setup-skills.md step 2 has blocked setups listed in the closing report");
});

test("the machine is checked before anything, and set up only through its own command after saying what that changes", () => {
  // 0.1.0 copied itself into each repository; a branch or worktree without the copy had no skills, guide or hooks.
  const skill = read("SKILL.md");
  const first = step(skill, /\n1\. \*\*The machine\.\*\*/);
  assert.match(first, /Run `metastack check` before you inspect or change anything\. On exit 0, go to step 2\./);
  for (const part of [/skills linked into each coding agent's skill folder/, /the workflow guide written into each coding agent's instruction file between two marker lines/, /git's machine-wide hooks folder/, /a few lines in the shell's startup file/, /all of it removed again by `metastack remove`/]) {
    assert.match(first, part, "step 1 tells the maintainer what setup changes on their machine");
  }
  assert.match(first, /then run `metastack setup`\. This is the one place a run writes outside the repository, and only through that command\./);
  assert.match(first, /never pass `--take-hooks-path`, `--take` or `--keep` without their answer/);
  assert.match(skill, /Outside this repository, change nothing except through `metastack setup`, `metastack update` and `metastack remove`\. Never edit a machine file by hand: a coding agent's instruction file or skill folder, git's machine-wide config, the shell's startup file, or anything under `~\/\.metastack`\./);
  assert.match(skill, /- `metastack setup`, `metastack update` and `metastack remove`, which write to the home folder and reach the network;/, "in a sandbox it runs outside from the start");
});

test("a copy of the skill inside the repository hands over to the machine's copy, or stops with the one install command", () => {
  const first = step(read("SKILL.md"), /\n1\. \*\*The machine\.\*\*/);
  assert.match(first, /\*\*When this file is inside the repository\*\* \(`\.agents\/skills\/metastack` or `\.claude\/skills\/metastack`, where 0\.1\.0 kept a copy\), it is not the copy to run\./);
  assert.match(first, /the machine's copy is the one in use from now on, and follow that folder's `SKILL\.md` with it as `<skill folder>`; step 2 removes the old copy/);
  assert.match(first, /give the maintainer the one command that installs it, `npx skills add NathanAB\/metastack -g`, and stop\./);
  assert.doesNotMatch(first, /npx -y skills add NathanAB\/metastack -y/, "nothing installs Metastack into the repository");
});

test("the commands run from the machine's copy, by name or through node, and the skill folder may be outside the repository", () => {
  const skill = read("SKILL.md");
  assert.match(skill, /Run each as `metastack <command>` when `metastack` is on PATH, else as `node <skill folder>\/scripts\/metastack\.mjs <command>`\./);
  assert.match(skill, /`<skill folder>` is the folder this file is in, normally `~\/\.agents\/skills\/metastack`, so it may be an absolute path outside the repository/);
  assert.match(skill, /^description: Sets this machine up with Metastack [^\n]* and fits the repository you are in [^\n]*Use when the maintainer asks to set up, bootstrap, install, re-run or update Metastack, or to change their Metastack preferences\.$/m);
  for (const rel of INSTRUCTIONS) {
    assert.doesNotMatch(read(rel), /scripts\/install\.mjs|install\.mjs --|skills\.mjs (?:apply|offer)|upstream-skills/, `${rel} names a script by its old call`);
  }
});

test("a repository set up by 0.1.0 is moved by the install script with no answers, then cleared without deleting what the maintainer edited", () => {
  const skill = read("SKILL.md");
  const repo = step(skill, /\n2\. \*\*The repository,\*\*/);
  assert.match(repo, /\*\*None, a first setup\.\*\* Follow \[references\/bootstrap\.md\]\(references\/bootstrap\.md\) steps 1 to 3/);
  assert.match(repo, /\*\*`"schema": 1`, a repository set up by 0\.1\.0\.\*\* There is no interview and there are no answers\./);
  assert.match(repo, /\*\*`"schema": 2`, already set up\.\*\* Do only what the maintainer asked\./);
  const run = step(skill, /\n3\. \*\*Run the install script\*\*/);
  assert.match(run, /```sh\n\s*metastack repo --answers \.metastack\/answers\.json\n/);
  assert.match(run, /With no answers, as in a repository set up by 0\.1\.0, run `metastack repo`\./);
  assert.deepEqual(run.match(/^ {3}- \*\*\d, [^*]+\*\*/gm), ["   - **0, done.**", "   - **2, uncommitted changes.**", "   - **1, error.**"], "the install script exits 0, 2 or 1");
  assert.doesNotMatch(skill, /--take <path>|--keep <path>/, "no repository file is taken or kept any more");
  const fit = step(skill, /\n4\. \*\*Fit the repository\*\*/);
  assert.match(fit, /clear what the install script lists under "Left to clear in this repository" and bring `AGENTS\.md` up to date, as bootstrap\.md's "A repository moved off 0\.1\.0" says\./);
  assert.match(fit, /A file it kept because it was changed since Metastack wrote it is the maintainer's: never delete one without asking\./);
  const moved = read("references/bootstrap.md").split("**A repository moved off 0.1.0**")[1].split("## 5.")[0];
  assert.match(moved, /skips steps 1 to 3 and keeps its `AGENTS\.md` and coding standards/);
  assert.match(moved, /Take out each line that points git at `\.githooks`[^\n]*then run `metastack doctor --fix` when it says this clone's own setting names that folder: git runs Metastack's hooks only once that setting is out of the way, and doctor keeps the folder's other hooks running\./);
  assert.match(moved, /`\.githooks\/pre-commit` stays, as a file that hands a commit to Metastack on the machine[^\n]*leave it alone\./);
  assert.match(moved, /In `AGENTS\.md`, change only what the move made untrue\./);
});

test("leftovers of a module turned off are cleared, and a suggestion is applied only when the maintainer picks it", () => {
  assert.match(step(read("SKILL.md"), /\n5\. \*\*Leftovers and suggestions\.\*\*/), /follow bootstrap\.md step 6 before committing/);
  const six = read("references/bootstrap.md").split("## 6.")[1];
  assert.match(six, /remove the scripts and dependencies the module added, and keep any the repository had before/);
  assert.match(six, /show each one to the maintainer and apply only those they pick/);
});

test("an update changes the machine and no repository, and the machine-wide choices go through `metastack setup`", () => {
  const skill = read("SKILL.md");
  const updates = skill.slice(skill.indexOf("## Updates and the machine's choices"));
  assert.match(updates, /These change the machine and no repository, so there is nothing to commit\./);
  assert.match(updates, /^- \*\*Update Metastack:\*\* `metastack update`, /m);
  assert.match(updates, /`metastack setup --choice commit-approval=<agent\|maintainer>` or `--choice merge-approval=<maintainer\|agent>`\. A rule for one repository only is a line in its `AGENTS\.md` instead\./);
  assert.match(updates, /`metastack setup` with `--packs <a,b>`, `--add <skill>` and `--drop <skill>`\. Together they replace the recorded choice, so pass everything the maintainer still wants\./);
  assert.match(updates, /^- \*\*Take Metastack off the machine,\*\* only when the maintainer asks: `metastack remove`\./m);
  assert.match(skill, /Asked to update Metastack or to change a machine-wide choice, skip these and follow "Updates and the machine's choices"\./);
});

test("each rule from the repository's own files lands in exactly one place, and never as a Nothing yet row", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  assert.match(files, /lands in exactly one place\. A rule an existing `AGENTS\.md` states stays in `AGENTS\.md`/);
  assert.match(files, /Any other rule goes to a row in the table in `AGENTS\.md` when a tool checks it, in whole or in part, otherwise to the coding standards/);
  const nothingYet = files.split("\n").filter((l) => l.includes("Nothing yet"));
  assert.equal(nothingYet.length, 1);
  for (const line of nothingYet) {
    assert.match(line, /only[^.]*`metastack repo --rules`[^.]*never[^.]*repository's own rule/, `a "Nothing yet" line allows it for a repository rule: ${line}`);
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
    "TypeScript on", "", "I'll set", "- guardrails", "- oxlint", "- Agents", "", "Go ahead?", "1 ", "2 ",
  ]);
  // Skills belong to the machine, so the plan for a repository has no line for them.
  assert.doesNotMatch(plan, /skills/);
  assert.match(interview, /The plan has no line for skills: they belong to the machine/);
  assert.ok(plan.endsWith("Go ahead?\n1. Yes\n2. Let me change something"));
  assert.ok(plan.split("\n").every((l) => l.split(" ").length <= 17), "each line of the plan is short enough to scan");
  assert.match(interview, /Each line is at most fifteen words[^\n]*The message names no file, folder, command or setting, holds no parentheses and no line beyond these, and gives no evidence and no account of what you ran\. The two choices are these words, with neither marked as recommended\./);
  assert.deepEqual(interview.match(/^- \*\*[^*]+\*\*/gm), [
    "- **The stack sentence**", "- **The guardrails line**", "- **The tools line**", "- **The last line**",
    "- **Each choice a module leaves open**", "- **Everything a module's `guide.md` leaves open**", "- **A check that can't be proven as the repository stands**",
  ]);
  assert.match(interview, /\*\*The last line\*\* is who approves commits and merges on this machine, as the workflow guide's "Who approves what" has it/);
  assert.match(interview, /when the maintainer doesn't say which, ask "In every repository on this machine, or only this one\?"/);
  assert.match(interview, /"Yes", `y` or any plain agreement: carry on, with no further message until the work needs one\. A reply that changes something, in the maintainer's own words, settles it/);
  assert.deepEqual(interview.match(/^\d\. \*\*[^*]+\*\*/gm), ["1. **A large reformat.**", "2. **Something these instructions didn't expect,**"]);
  assert.match(interview, /neither choice is recommended\. Nothing can measure it until the formatter is installed and fitted, so ask it in step 5/);
});

test("skills belong to the machine: no step installs one into a repository, and a repository's own skills stay the maintainer's", () => {
  // A run committed 75 skills twice, as copies under two folders: 1,468 files. Now a repository holds none of Metastack's.
  const skill = read("SKILL.md");
  assert.match(skill, /no skill folder and no `skills-lock\.json` is added/);
  assert.doesNotMatch(skill, /npx skills install|Never replace a link with a copy|mode 120000/);
  const bootstrap = read("references/bootstrap.md");
  assert.match(bootstrap, /\| Skills inside the repository \|[^\n]*They stay the maintainer's: change none\. `metastack doctor` names each copy of a skill this machine already has[^\n]*as folders the maintainer may delete \|/);
  assert.doesNotMatch(bootstrap, /Skill folder habit|skillFolders|"skills":|Commit them, so teammates/);
  const setup = read("references/setup-skills.md");
  assert.match(setup, /no step here installs, moves or removes one: never run `npx skills add` or `npx skills remove` in the repository/);
  assert.match(setup, /Each of its `sources` may name a `setup` skill\. Take each one, in the Catalog's order, whose folder is installed on this machine/);
  const catalog = JSON.parse(read("catalog.json"));
  assert.ok(catalog.sources.some((/** @type {any} */ e) => typeof e.setup === "string"), "the Catalog names setup skills by `setup` on a source");
});

test("the report names as proven only what a recorded proof covers, and nothing is created or asked about on a shared service", () => {
  // The same run reported five guardrails "each proven to block" with four proofs, and asked about a label and a check it couldn't prove.
  const skill = read("SKILL.md");
  assert.match(skill, /A guardrail is on the proven line only when `metastack repo` recorded or replayed its proof in this run and `\.metastack\/manifest\.json` still holds it: count and name those and no others\./);
  assert.match(skill, /The worktree option has no proof, so it is never on that line: its own line says new worktrees are set up automatically and that you tried one/);
  const layout = skill.slice(skill.indexOf("\n   Set up:\n"), skill.indexOf("\n   Do next:\n"));
  assert.ok(layout.length > 0);
  assert.doesNotMatch(layout, /proven to block:.*worktrees/);
  assert.deepEqual(layout.match(/^ {3}- [^\n]*skills[^\n]*$/gm), ["   - This machine: 90 skills, the workflow guide and git hooks"], "skills are named only on the machine's line");
  assert.match(skill, /the machine's line, only when this run set the machine up/);
  assert.match(read("references/setup-skills.md"), /Create nothing on a service other people see, such as labels on the issue tracker, and don't ask to\./);
  assert.match(read("references/setup-skills.md"), /Decline the offer during bootstrap\. When the repository has an app or service to run and no verification skill of its own, add one line under "Do next:"/);
  assert.match(read("references/bootstrap.md"), /Leave the repository's script as it is and that check unproven, and name it on the report's not-enforced line\./);
});

test("a teammate installs Metastack once on their machine, and nothing in a repository wires a commit check", () => {
  // A bootstrap on a Foundry repository told each teammate to install two tools and run git config by hand.
  const skill = read("SKILL.md");
  assert.match(skill, /Have each teammate install Metastack once: `npx skills add NathanAB\/metastack -g`, then `node ~\/\.agents\/skills\/metastack\/scripts\/metastack\.mjs setup`\./);
  assert.match(skill, /the last line is the one for teammates, with those two commands: each installs Metastack once on their own machine, and nothing is run per clone/);
  const guide = read("modules/commit-gate/guide.md");
  assert.match(guide, /Nothing in the repository wires it: write no hook file, no `prepare` script, no `core\.hooksPath` setting and no setup script, and add no line to a hook runner\./);
  assert.match(guide, /Write no setup script and no list of manual steps: the check itself tells a contributor what is missing\./);
  assert.match(guide, /`node <skill folder>\/scripts\/fit\.mjs hook commit-gate` prints it as the answers' `checks` entry/);
  for (const rel of ["modules/commit-gate/guide.md", "modules/secret-safety/guide.md"]) {
    assert.doesNotMatch(read(rel), /\.githooks|setup\.sh|chmod|pre-commit\.d/, `${rel} still describes the hook files 0.1.0 kept in the repository`);
  }
});

test("a tool the repository's own hook already runs on staged files runs once: moved into the check or left out of it, never both", () => {
  // One repository ran gitleaks and lint-staged twice on every commit, once from its own hook and once from Metastack's.
  const guide = read("modules/commit-gate/guide.md");
  const own = guide.slice(guide.indexOf("## With a hook of the repository's own"), guide.indexOf("## On any other stack"));
  assert.match(own, /stays as it is and keeps running: the Hook Folder runs it after the Manifest's checks/);
  // Git runs one hooks folder per checkout, so a repository that names its own never reaches Metastack's checks.
  assert.match(own, /\*\*One prints a folder\*\*[^\n]*Git runs that folder here and never the Hook Folder[^\n]*Put git back on the Hook Folder:/);
  assert.match(own, /^1\. Take out what sets the folder, or the next install sets it again: husky's `prepare` script and its package/m);
  // Unsetting by hand once switched off a folder's other hooks without a word.
  assert.match(own, /^2\. Run `metastack doctor --fix`\. It moves the setting to `metastack\.hooksPath`[^\n]*Never unset `core\.hooksPath` by hand: the folder's other hooks would stop without a word\.$/m);
  assert.match(own, /When the maintainer said to keep a runner that sets the folder on every install, leave the commit gate off and say why/);
  assert.match(own, /For each tool a hook of the repository's own already runs on staged files and the check would run too[^\n]*do one of two things and never both:/);
  assert.match(own, /^- \*\*Move it\.\*\* Take that step out of the repository's hook and run it in the check\./m);
  assert.match(own, /^- \*\*Leave it\.\*\* Keep the step where it is and leave that tool out of the check, which then covers only what the hook doesn't\./m);
  assert.match(read("modules/secret-safety/guide.md"), /\*\*A scanner the repository's own hook already runs\*\* on staged files[^\n]*runs once: move that step into the check, or leave it there and keep that scanner out of the check, never both\./);
});

test("a public value is marked not sensitive in the schema, and the secret check's fix says so", () => {
  // Two real commits were refused because a public RPC URL and a public contract address were left sensitive.
  const guide = read("modules/secret-safety/guide.md");
  assert.match(guide, /\*\*Mark every public value `@sensitive=false`\.\*\* A value anyone may read, such as a public RPC URL, a public contract address/);
  assert.match(guide, /Left sensitive, `varlock scan --staged` refuses every commit of a file that quotes it/);
  const fix = "When the value it names is public, such as a public RPC URL or contract address, mark it `@sensitive=false` in `.env.schema` and commit again.";
  assert.ok(guide.includes(`Add a \`fix\` to it, since a public value is the refusal a committer can't work out alone: "${fix}"`), "the guide gives the fix sentence");
  const check = ANSWERS.checks["pre-commit"].find((/** @type {any} */ c) => c.name === "secret-safety");
  assert.equal(check.fix, fix.replaceAll("`", ""), "bootstrap.md's example carries it");
});

test("the answers example gives each commit guardrail's check from its module's starter, and nothing the machine owns", () => {
  assert.deepEqual(Object.keys(ANSWERS), ["traits", "modules", "commands", "checks", "choices", "repoOwned"]);
  assert.deepEqual(Object.keys(ANSWERS.choices), ["visual-restraint"], "who approves is the machine's choice, never a repository's answer");
  assert.deepEqual(Object.keys(ANSWERS.checks), ["pre-commit"]);
  assert.deepEqual(ANSWERS.checks["pre-commit"].map((/** @type {any} */ c) => c.name), ["commit-gate", "secret-safety"]);
  for (const c of ANSWERS.checks["pre-commit"]) {
    const starter = JSON.parse(read(`modules/${c.name}/module.json`)).check;
    assert.equal(starter.hook, "pre-commit");
    assert.equal(c.run, starter.run, `${c.name}'s run is its module's starter`);
    if (starter.fix) assert.equal(c.fix, starter.fix);
    assert.ok(ANSWERS.modules.includes(c.name));
  }
  assert.ok(ANSWERS.repoOwned.every((/** @type {string} */ p) => !p.startsWith(".githooks") && !p.includes("skills")));
  const three = read("references/bootstrap.md").split("## 3.")[1].split("## 4.")[0];
  assert.match(three, /A commit Guardrail with no entry is not enforced\./);
  assert.match(three, /When step 5 changes a check's `run`, write the answers again and run the Installer again before the Proof/);
  assert.match(three, /Who approves commits and merges is the machine's choice and never goes here\./);
});

test("in a sandbox the agent runs the blocked commands outside it without a message asking leave", () => {
  // Three eval runs followed a yes to the plan with a second question, "May I run those commands outside the sandbox?".
  const skill = read("SKILL.md");
  assert.match(skill, /Run each of these outside the sandbox from the start\. Don't ask the maintainer's leave in a message of your own: your coding agent asks them itself, in its own prompt/);
  assert.match(read("references/bootstrap.md"), /The plan carries no other question, and no message follows a yes to ask leave to run commands outside a sandbox/);
  assert.match(skill, /`metastack setup` and `metastack update` are the one exception: outside the sandbox they say the skills CLI is running and are then quiet for a minute or more\. Never stop one there/);
});

test("a bootstrap on the default branch moves to its own branch first, and never pushes it", () => {
  // A real run committed the whole setup, a 13,000-line reformat included, straight onto the maintainer's local main.
  const skill = read("SKILL.md");
  assert.match(skill, /\*\*Work on a branch\.\*\* Once the maintainer has agreed to the plan, or at once when there is none to agree to, and before the first command that changes a file in the repository, look at the current branch\. On the repository's default branch, switch to a new one, `chore\/metastack-<revision>` with the revision `metastack version` prints/);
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

test("every file the agent writes stays inside the repository, temp files included, and edits use the file tool", () => {
  assert.match(read("SKILL.md"), /Every file you write stays inside the repository, temp files included\. Edit a file with your file tool, never a shell redirect/);
});

test("an existing style doc takes only the rules no tool checks", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  const doc = files.split("\n").find((l) => l.includes("An existing standards or style doc")) ?? "";
  assert.match(doc, /the rest go to the table in `AGENTS.md`/);
});

test("a Guardrail that can't be proven yet leaves the repository's own files as they were, and a later run proves it", () => {
  const five = step(read("references/bootstrap.md"), /\n## 5\. /);
  assert.match(five, /undo the edits its guide made to the repository's existing files \(`package\.json`, CI, tool configs\)[^.]*\. Keep it in the Manifest's modules/);
  assert.match(five, /For a commit Guardrail, also write the answers again without its entry in `checks` and run the Installer again, so no commit runs it\./);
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

test("the skill list is asked of the machine, and a scratch file is gone before the Installer runs", () => {
  const bootstrap = read("references/bootstrap.md");
  assert.match(bootstrap, /Asked about skills, give what `metastack skills offer --full` prints: they are one choice for the machine/);
  assert.doesNotMatch(bootstrap, /offer --answers/);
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

test("step 5 sets up each Guardrail with no Proof on a later run, an unproven one stays turned on, and tools skip only `.metastack/`", () => {
  const five = read("references/bootstrap.md").split("## 5.")[1];
  assert.match(five.split("\n").find((l) => l.startsWith("Run this after")) ?? "", /the newly enabled ones and each Guardrail `metastack repo --rules` names with no Guardrail Proof recorded on a later run/);
  assert.match(five, /A Guardrail that is not enforced stays turned on in the Manifest/);
  assert.match(five, /Every tool a gate runs skips `\.metastack\/`, and nothing else of Metastack's/);
  for (const rel of ["modules/quality-gate/guide.md", "modules/design-system/guide.md", "modules/commit-gate/guide.md"]) {
    assert.doesNotMatch(read(rel), /each skill folder|commits its skill folders|the skill folders|Managed File/, `${rel} still fits tools around files Metastack no longer puts in a repository`);
  }
});

test("`AGENTS.md` points to no workflow guide file, and carries what the machine's guide can only point to", () => {
  const files = read("references/bootstrap.md").split("## 4.")[1].split("## 5.")[0];
  assert.match(files, /The workflow guide is no file in the repository, so `AGENTS\.md` has no pointer to one\./);
  assert.match(files, /When the `visual-restraint` choice is `on`, copy the rule text from `values\.on` in `modules\/design-system\/choices\.json`; when it is off, say so in one short line\./);
  assert.match(files, /When the maintainer set who approves commits or merges for this repository only, one line that states it/);
  assert.match(read("modules/design-system/guide.md"), /A section of the machine's workflow guide, which the Machine Setup writes and no repository holds\./);
  assert.doesNotMatch(read("modules/core/repo-owned/AGENTS.md"), /workflow\.md/);
});

test("a setup skill's open question takes the recommendation when there is a clear one, and is asked alone otherwise", () => {
  const setup = read("references/setup-skills.md");
  assert.match(setup, /take your recommendation when you have a clear one, [^.]*and list what you took in your closing report\. Ask the maintainer only when you have none, one question per message, in the form the interview uses\./);
});

test("the skill speaks to the maintainer in plain words, never Metastack's own terms", () => {
  const skill = read("SKILL.md");
  assert.match(skill, /Metastack's own terms are for these instructions, never for the maintainer\. Everything you say to the maintainer, and every file you write for the repository, uses plain words/);
  assert.match(skill, /"Metastack on this machine" for the Machine Setup, "Metastack's git hooks" for the Hook Folder and the Hook Dispatcher/);
  assert.match(skill, /Never mention the Skill Store or the Machine Record\. Never say "Engineering System", "Tested Environment" or "Adapted"\. Whether the stack is the one Metastack is tested on goes in `AGENTS\.md`/);
  const first = read("references/bootstrap.md").split("- **The guardrails line**")[0];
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

test("every link between the instruction files leads to a file, and none names one coding agent", () => {
  for (const rel of INSTRUCTIONS) {
    const text = read(rel);
    for (const [, target] of text.matchAll(/\]\((?!https?:)([^)#\s]+)(?:#[^)]*)?\)/g)) {
      assert.ok(fs.existsSync(path.join(PACKAGE, path.dirname(rel), target)), `${rel} links to ${target}, which doesn't exist`);
    }
    assert.doesNotMatch(text, /\b(?:Claude Code|Codex|Cursor|Copilot|Antigravity|Gemini CLI)\b/, `${rel} names one coding agent`);
  }
});
