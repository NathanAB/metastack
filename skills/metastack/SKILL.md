---
name: metastack
description: The Metastack Bootstrap Skill. Bootstraps this repository's Engineering System, or Updates it to the installed Metastack revision. Use when the maintainer asks to set up, bootstrap, install, re-run or update Metastack, or to change their Metastack preferences.
---

# Metastack Bootstrap Skill

You bootstrap or Update the Metastack Engineering System in the repository you are working in. The Installer next to this file writes the Metastack Managed Files and the Manifest. You handle everything that needs judgment: you inspect the repository, interview the maintainer, and write the Repo-owned Files.

Rules for the whole run:

- Work only inside this repository. Don't read or write any global agent folder or anything else outside the repository.
- Never edit a Metastack Managed File by hand, and never write `.metastack/manifest.json` yourself. The Installer does both. A Guardrail Proof reaches the Manifest only through `install.mjs --proof -`, which runs it.
- An Update never changes a Repo-owned File. Notes Metastack has for one are suggestions the maintainer takes or leaves.
- Metastack's own terms are for these instructions, never for the maintainer. Everything you say to the maintainer, and every file you write for the repository, uses plain words: "skills" for Upstream Skills, "Metastack's skill list" for the Catalog, "guardrail" in lowercase for a Guardrail and "I planted a violation and it was blocked" for its Proof, "the install script" for the Installer, "option" or its own lowercase name for a Metastack Module, "your coding agent" for the tool you run in, "a file Metastack manages" and "a file that is yours" for a Metastack Managed File and a Repo-owned File, and the file's path for `AGENTS.md`, the Manifest (`.metastack/manifest.json`), the coding standards and the workflow guide. Never say "Engineering System", "Tested Environment" or "Adapted". Whether the stack is the one Metastack is tested on goes in `AGENTS.md`, and you say it only when the maintainer asks.
- Files you write for the repository use plain capability language ("search the code", "run the tests"), never the tool names of one coding agent.
- The whole bootstrap or Update lands as one commit the maintainer can review and revert. A skill is committed once: its files under `.agents/skills/`, and a link to them in each other skill folder, as the skills CLI leaves it.

## When the repository isn't what these instructions expect

These instructions were written against a few stacks, and most repositories differ from them somewhere: a tool that crashes on a newer version, a layout no guide describes, a host without a feature a step relies on. That is a normal run, not a failed one. You are trusted to handle it.

What Metastack is for decides what you do. A repository set up with it has rules an agent can't skip, because a tool refuses the violation and that refusal was seen to happen here; skills and a workflow guide that fit how the maintainer works; and a maintainer who was asked little and told plainly what they got. Each module's `guide.md` opens with its **Principle**: that sentence is what must hold when you are done. The steps under it are one known way to get there, fitted to one stack.

When a step can't be done as written:

1. Find the nearest way that keeps the Principle. Prefer what the repository already has, then a maintained tool in wide use for this stack. Read that tool's current documentation before you rely on it: your memory of it may be out of date.
2. Decide it yourself when the change is small and easy to undo, such as a different flag, config form or ignore path. Ask one plain question, in the interview's form, when it adds or replaces a tool, leaves a check out, or changes the maintainer's existing files beyond what the guide said. Put your best alternative first as the recommendation, and the plain fallback second, such as leaving that check off for now.
3. Prove it the same way. A guardrail reached by another route still has to refuse a planted violation before it counts.
4. Give each such call one line in your closing report: what you found, and what you did instead.

A module's guide may already name the alternative, as the quality gate's does for a linter that can't start. Where it does, follow it. Where it doesn't, the same reasoning applies.

This leeway is for reaching the Principle another way, never for appearing to reach it. Don't weaken a check so its proof passes, don't report a proof that didn't run, and don't work around a write that was denied or anything else the rules above forbid. When no alternative keeps the Principle, leave that part off, say it is not enforced, and name the one thing that would let the maintainer finish it.

## In a sandbox

When your coding agent runs commands in a sandbox, some of this run can't work inside it, and fails slowly: a command that needs the network prints nothing until it is stopped. Run each of these outside the sandbox from the start. Don't ask the maintainer's leave in a message of your own: your coding agent asks them itself, in its own prompt, the first time a command leaves the sandbox, and a second question from you only repeats it:

- anything that reaches the package registry or GitHub: the skills CLI, a package install, `git ls-remote`;
- anything that writes inside `.git/`: `git config`, a commit, `install.mjs --proof`, and the worktree scripts.

A command of the first kind that prints nothing for 30 seconds is blocked, not slow: stop it and run it outside. The skills step is the one exception: outside the sandbox it prints a line as it starts each download and is then quiet for a minute or more. Never stop it there: a skills step stopped partway leaves skills installed that nothing records, and the next run takes them for the maintainer's own. Run every command of this run plain and on its own, as the instructions give it: no `timeout` in front, no variable set before it, no pipe into `tail` after it. A coding agent runs a plain command it has been allowed and stops to ask about a wrapped one, and asking again with the same wrapped command gets the same answer. When a command is refused twice, change the command, not the wording of your request. A tool that fails on a file in the home folder is writing its own settings or usage report there: turn that off with the tool's own switch, such as `DO_NOT_TRACK=1`, set in the hook's shell script and never inside a lint-staged config, which runs commands without a shell.

## Steps

Every file the run writes stays inside the repository, temp files included. Edit a file with your file tool, never a shell redirect or a copy through a temp file. Never write to `$TMPDIR`, `/tmp` or any other folder outside the repository, not even through a shell redirect. A scratch file, such as one to try a tool, goes inside the repository and is removed before you show the diff. Remove any scratch file you wrote before you run the Installer, which stops on a file git doesn't track.

1. Check that this skill's folder is inside the repository, at `.agents/skills/metastack/` or `.claude/skills/metastack/`. If it is, go to step 2.

   If it isn't, you are reading a copy installed for the whole machine. That copy only starts the run: every script and reference comes from the repository's own copy, which is the one the repository records and Updates. Tell the maintainer you are installing Metastack into this repository, then run the command below from the repository root, exactly as written, as the whole of one shell call:

   ```sh
   DO_NOT_TRACK=1 npx -y skills add NathanAB/metastack -y
   ```

   It writes the skill's folder into the repository and records it in `skills-lock.json`. If it fails, relay its output and stop. Otherwise read `.agents/skills/metastack/SKILL.md`, or `.claude/skills/metastack/SKILL.md` when only that one exists, and follow that file from step 2 with its folder as `<skill folder>`. From here on, never run a script or read a reference from the copy outside the repository.
2. **Bootstrap only** (no `.metastack/manifest.json` yet), or when the maintainer asks to change their preferences or turn a Metastack Module on: follow [references/bootstrap.md](references/bootstrap.md) steps 1 to 3. They end with the interview's answers as one JSON object.

   **Work on a branch.** Once the maintainer has agreed to the plan, and before the first command that changes a file, look at the current branch. On the repository's default branch, switch to a new one, `chore/metastack-<revision>` with this skill's revision, such as `chore/metastack-0.1.0`: the maintainer approves each merge, and a commit made straight on the default branch skips that. On any other branch stay where you are, since the maintainer chose it, and in a repository with no commits yet stay too. Never push the branch or open a pull request unless the maintainer asks.
3. From the repository root, run the Installer with this skill's folder in place of `<skill folder>`. `<skill folder>` is this skill's folder relative to the repository root, such as `.agents/skills/metastack`, never an absolute path. On a bootstrap, or with changed preferences, first write the answers JSON to `.metastack/answers.json` with your file-writing tool, not a shell heredoc or redirect, and never to a file outside the repository. Then pass that path:

   ```sh
   node <skill folder>/scripts/install.mjs --answers .metastack/answers.json
   ```

   The Installer reads the file and deletes it, so it never lands in the commit.

   On an Update, run it with no `--answers`. The Manifest already holds the answers.
4. Act on its exit code:
   - **0, done.** Relay the summary, including any "What changed since" section and the `Setup:` line. Then install the Upstream Skills: follow [references/upstream-skills.md](references/upstream-skills.md) step 1.
   - **2, uncommitted changes.** Relay the message and the paths it lists. Stop. The maintainer commits or stashes their work, then runs this skill again. This is only for work that was there before the bootstrap: until the bootstrap's own commit, the install script runs again over what it and you have written, so to correct an answer, write `.metastack/answers.json` again and run it again. Never set work aside in a temporary commit to get past this.
   - **3, edited files need a choice.** For each file it lists, show the maintainer the difference it printed and ask which they want: take Metastack's new version, or keep theirs. Keeping theirs makes it a Repo-owned File, and later Updates leave it alone. Run the Installer again with `--take <path>` or `--keep <path>` for each file, then act on the new exit code. On a bootstrap, write `.metastack/answers.json` again and pass `--answers .metastack/answers.json` too: the Installer deleted the file, and a run that stops on a conflict writes no Manifest, so the answers aren't recorded yet.
   - **1, error.** Relay the message and stop. When it names a problem in the answers, fix the answers and run step 3 again.
5. **Repo-owned Files, on a bootstrap:** follow [references/bootstrap.md](references/bootstrap.md) step 4 as soon as the Installer exits 0. Write them even when no module is on, or when the skills step, a setup skill or a Guardrail's Proof is blocked. Only what step 7 names holds the commit, and nothing holds back these files.

   **Modules turned on**, at a bootstrap or later (the Installer prints "Modules turned on"): follow [references/bootstrap.md](references/bootstrap.md) step 5 for each one. On a later run, do the same for each Guardrail `install.mjs --rules` names with no Guardrail Proof recorded. On a bootstrap, then rebuild the table in `AGENTS.md`. On a later run, rebuild `AGENTS.md`'s "Rules and what enforces them" table: the rows `install.mjs --rules` prints, then the rows the repository added itself. The table in `AGENTS.md` always comes last.
   **Setup skills:** on a bootstrap or an Update, when the skills step listed setup skills to run, follow [references/upstream-skills.md](references/upstream-skills.md) step 2 before the table in `AGENTS.md`.
6. **A module turned off:** when the Installer printed "Leftovers of modules turned off", clear each line before committing. Delete each file it names, and delete or edit each line that runs or names a removed file, such as the hook runner's line that runs `.githooks/pre-commit`. Remove the scripts and dependencies the module added, and keep any the repository had before, such as husky's own `prepare`. Run `git config --unset core.hooksPath` when it says to. Rebuild the table in `AGENTS.md` from `install.mjs --rules`, then run the repository's checks.
   **Update only:** when the Installer printed "Suggestions for your own files", show each one to the maintainer as a suggestion and ask which to apply. Apply only those they pick.
7. Commit only a whole result. Four things hold the commit: the Installer hasn't exited 0, the skills step hasn't exited 0, `AGENTS.md` or the coding standards is missing, or a Guardrail's Proof ran and the Guardrail didn't block the planted violation. While one holds, don't commit, even when the maintainer asks: say which step stopped, what it needs, and that the commit waits until it is done. A setup skill that is blocked doesn't hold the commit, such as a write the coding agent denied or a CLI that isn't signed in. A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit either: it is not enforced, so the table in `AGENTS.md` has no row for it ([references/bootstrap.md](references/bootstrap.md) step 5). Commit what is done, and list each blocked setup skill and each Guardrail that isn't enforced in your closing report, with the one thing the maintainer does to finish it.

   **The closing report** tells the maintainer, at a glance, what happened and what to do next. It is this layout and nothing else:

   ```
   Metastack is set up and committed as 8d0f571 on the branch chore/metastack-0.1.0.

   Set up:
   - 82 skills
   - 5 guardrails, each proven to block: commit gate, closed design system, quality gate, secret safety, supply-chain defaults
   - Worktree scripts, tried once
   - Formatted 276 files, adding 13,300 lines. Open branches will conflict with it.

   Do next:
   1. Review the branch and merge it.
   2. Turn on "Require actions to be pinned to a full-length commit SHA" in GitHub, under Settings, Actions, General.
   3. Check that the new environment file marks the right variables as sensitive.

   What I decided along the way is in the commit message. Ask me about any of it.
   ```

   - **The first line** says it is set up and committed, with the commit and, when you made a branch for it, the branch. When something held the commit, it says what instead.
   - **"Set up:"** is at most five lines, each one short sentence or less: the number of skills; the guardrails that were proven, by plain lowercase name; the worktree scripts, when that option is on; a line for a guardrail that isn't enforced yet, when there is one; and the reformat's files and lines, when the repository was formatted. A guardrail is on the proven line only when `install.mjs --proof` recorded its proof in this run and `.metastack/manifest.json` still holds it: count and name those and no others. The worktree option has scripts and no proof, so it is never on that line: its own line says "tried once" when you created and removed the trial worktree, and "not tried" with the reason when you couldn't. A part of a guardrail that isn't proven is named on the not-enforced line.
   - **"Do next:"** is only what needs the maintainer, most important first, at most five lines, each one action that starts with a verb and says where: a setting only they can change, a sign-in, a guardrail to finish, something you wrote that they should check. When you made a branch, its first line is to review the branch and merge it. With nothing for them, write the one line "Nothing needs you." in its place.
   - **The last line** is those words.

   Where another instruction says to give something a line in your closing report, that is a line of "Do next:" when the maintainer has to act on it, and a line of the commit message otherwise.

   No bold, no headings, no other section and no line that isn't in the layout. In the plain words above. Everything else goes in the commit message's body, one short line each, where the maintainer finds it when they want it: what you settled without a question, what you did with their instruction files, existing findings you fixed or baselined and how many, the type check at commit time, a setup skill's defaults, each file of the maintainer's own that you edited and why, and each "Note on" line from the skills step. Leave out of both what was planted, what each tool printed, the list of files changed, and anything that went as expected.

   The change holds the files the Installer wrote, `.metastack/manifest.json`, `skills-lock.json`, the files the setup skills wrote, any Repo-owned File you wrote or edited, the files a Guardrail's guide had you edit (`package.json`, the lockfile, tool configs, files the formatter rewrote), and the skill folders when the repository commits them. When agents commit once the checks pass, commit it before the report. When the maintainer said they approve commits, the report's first line says it is set up and not committed yet, its last line is "Commit it?", and you wait. To commit, stage those paths, confirm `git diff --cached --summary` shows no `mode 120000` (a symlink), and commit them as one commit, `chore: apply Metastack <revision>`, with the revision from the Manifest, and the decisions above as its body.

   `skills-lock.json` is always committed. Skill folders (`.agents/skills/`, `.claude/skills/` and the like) are committed too, unless the repository ignores them or the maintainer said to keep them out ([references/bootstrap.md](references/bootstrap.md) step 2). Commit them as the skills CLI left them: the files once under `.agents/skills/`, and the links in the other skill folders as links. Never replace a link with a copy. When they stay out of git, the skills step adds the `.gitignore` lines they need, and the setup section of `AGENTS.md` gains one line: a fresh clone gets the skills with `npx skills install`.
