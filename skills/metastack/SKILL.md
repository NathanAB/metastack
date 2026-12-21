---
name: metastack
description: Sets this machine up with Metastack (skills, a workflow guide and git hooks, installed once for every repository) and fits the repository you are in with guardrails that are each proven to block. Use when the maintainer asks to set up, bootstrap, install, re-run or update Metastack, or to change their Metastack preferences.
---

# Metastack Bootstrap Skill

Metastack is installed once per machine. The Machine Setup holds what every repository shares: the Upstream Skills, the workflow guide and the Hook Folder. A repository holds only what is unique to it: its Manifest (`.metastack/manifest.json`), `AGENTS.md`, the coding standards, its fitted checks and CI. You check the machine, then fit the repository you are in. The scripts beside this file do the mechanical part; you inspect the repository, interview the maintainer, and write the Repo-owned Files.

**The commands.** Run each as `metastack <command>` when `metastack` is on PATH, else as `node <skill folder>/scripts/metastack.mjs <command>`. `<skill folder>` is the folder this file is in, normally `~/.agents/skills/metastack`, so it may be an absolute path outside the repository. `metastack repo` is the Installer.

Rules for the whole run:

- Outside this repository, change nothing except through `metastack setup`, `metastack update` and `metastack remove`. Never edit a machine file by hand: a coding agent's instruction file or skill folder, git's machine-wide config, the shell's startup file, or anything under `~/.metastack`.
- Never write `.metastack/manifest.json` yourself: the Installer does. A Guardrail Proof reaches the Manifest only through `metastack repo --proof`, which runs it.
- Every file Metastack leaves in a repository is a Repo-owned File. Notes Metastack has for one are suggestions the maintainer takes or leaves.
- Metastack's own terms are for these instructions, never for the maintainer. Everything you say to the maintainer, and every file you write for the repository, uses plain words: "skills" for Upstream Skills, "Metastack's skill list" for the Catalog, "Metastack on this machine" for the Machine Setup, "Metastack's git hooks" for the Hook Folder and the Hook Dispatcher, "guardrail" in lowercase for a Guardrail and "I planted a violation and it was blocked" for its Proof, "the install script" for the Installer, "option" or its own lowercase name for a Metastack Module, "your coding agent" for a Harness, "a file that is yours" for a Repo-owned File, and the file's path for `AGENTS.md`, the Manifest and the coding standards. Never mention the Skill Store or the Machine Record. Never say "Engineering System", "Tested Environment" or "Adapted". Whether the stack is the one Metastack is tested on goes in `AGENTS.md`, and you say it only when the maintainer asks.
- Files you write for the repository use plain capability language ("search the code", "run the tests"), never the tool names of one coding agent.
- Everything a run changes in the repository lands as one commit the maintainer can review and revert.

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

- `metastack setup`, `metastack update` and `metastack remove`, which write to the home folder and reach the network;
- anything else that reaches the package registry or GitHub: a package install, `git ls-remote`;
- anything that writes inside `.git/`: `git config`, a commit, `metastack repo --proof`, and every `metastack worktree` command.

A command of the second kind that prints nothing for 30 seconds is blocked, not slow: stop it and run it outside. `metastack setup` and `metastack update` are the one exception: outside the sandbox they say the skills CLI is running and are then quiet for a minute or more. Never stop one there: a setup stopped partway leaves the machine half set up. Run every command of this run plain and on its own, as the instructions give it: no `timeout` in front, no variable set before it, no pipe into `tail` after it. A coding agent runs a plain command it has been allowed and stops to ask about a wrapped one. When a command is refused twice, change the command, not the wording of your request.

## Steps

Asked to update Metastack or to change a machine-wide choice, skip these and follow "Updates and the machine's choices". Every file you write stays inside the repository, temp files included. Edit a file with your file tool, never a shell redirect or a copy through a temp file. Never write to `$TMPDIR`, `/tmp` or any other folder outside the repository, not even through a shell redirect. A scratch file, such as one to try a tool, goes inside the repository and is removed before you show the diff. Remove any scratch file you wrote before you run the Installer, which stops on a file git doesn't track.

1. **The machine.** Run `metastack check` before you inspect or change anything. On exit 0, go to step 2. Otherwise tell the maintainer in one or two plain lines what setting it up changes on their machine (skills linked into each coding agent's skill folder, the workflow guide written into each coding agent's instruction file between two marker lines, git's machine-wide hooks folder, and a few lines in the shell's startup file, all of it removed again by `metastack remove`), then run `metastack setup`. This is the one place a run writes outside the repository, and only through that command.

   When it exits 0, run `metastack check` again: a line still `wrong` goes under "Do next:" in your closing report, with the fix it names. When it stops for a choice (a hooks folder git already runs for every repository, or skills edited since Metastack installed them), ask the maintainer that one question and run it again with the flag its message names: never pass `--take-hooks-path`, `--take` or `--keep` without their answer. On any other failure, relay the message and stop. Outside a git repository, this step is the whole run.

   **When this file is inside the repository** (`.agents/skills/metastack` or `.claude/skills/metastack`, where 0.1.0 kept a copy), it is not the copy to run. When `~/.agents/skills/metastack` exists, tell the maintainer in one line that the machine's copy is the one in use from now on, and follow that folder's `SKILL.md` with it as `<skill folder>`; step 2 removes the old copy. When it doesn't, give the maintainer the one command that installs it, `npx skills add NathanAB/metastack -g`, and stop.
2. **The repository,** by its `.metastack/manifest.json`:
   - **None, a first setup.** Follow [references/bootstrap.md](references/bootstrap.md) steps 1 to 3. They end with the interview's answers as one JSON object.
   - **`"schema": 1`, a repository set up by 0.1.0.** There is no interview and there are no answers. Tell the maintainer in one line that you are moving it to Metastack on this machine: its own copies of the skills, the workflow guide and the hook go, and its settings and checks stay. The move itself takes none. Once it has run, the repository is set up like any other: to change a check or a setting while fitting it, build the answers as the next case says.
   - **`"schema": 2`, already set up.** Do only what the maintainer asked. To change a preference or turn an option on or off, build the answers again (bootstrap.md step 3) from the Manifest's values and the change. To prove a guardrail again, go to step 4. Asked only to set it up, say it already is, run `metastack doctor` and relay each line it marks `wrong`.

   **Work on a branch.** Once the maintainer has agreed to the plan, or at once when there is none to agree to, and before the first command that changes a file in the repository, look at the current branch. On the repository's default branch, switch to a new one, `chore/metastack-<revision>` with the revision `metastack version` prints, such as `chore/metastack-0.2.0`: the maintainer approves each merge, and a commit made straight on the default branch skips that. On any other branch stay where you are, since the maintainer chose it, and in a repository with no commits yet stay too. Never push the branch or open a pull request unless the maintainer asks.
3. **Run the install script** from the repository root. With answers, first write them to `.metastack/answers.json` with your file-writing tool, not a shell heredoc or redirect. The script reads the file and deletes it, so it never lands in the commit:

   ```sh
   metastack repo --answers .metastack/answers.json
   ```

   With no answers, as in a repository set up by 0.1.0, run `metastack repo`. Act on its exit code:
   - **0, done.** Relay its summary, including any "What changed since" section and what it moved off 0.1.0.
   - **2, uncommitted changes.** Relay the message and the paths it lists. Stop. The maintainer commits or stashes their work, then runs this skill again. This is only for work that was there before this run: until a first setup's own commit, the install script runs again over what it and you have written, so to correct an answer, write `.metastack/answers.json` again and run it again. Never set work aside in a temporary commit to get past this.
   - **1, error.** Relay the message and stop. When it names a problem in the answers, fix the answers and run it again.
4. **Fit the repository** as soon as the install script exits 0, in this order:
   - **A first setup:** write the Repo-owned Files, [references/bootstrap.md](references/bootstrap.md) step 4. Write them even when no module is on, or when a setup skill or a Guardrail's Proof is blocked. Only what step 6 names holds the commit, and nothing holds back these files.
   - **A repository moved off 0.1.0:** clear what the install script lists under "Left to clear in this repository" and bring `AGENTS.md` up to date, as bootstrap.md's "A repository moved off 0.1.0" says. A file it kept because it was changed since Metastack wrote it is the maintainer's: never delete one without asking.
   - **Modules turned on** (the install script prints "Modules turned on"), and on a later run each Guardrail `metastack repo --rules` names with no proof or no commit check: follow bootstrap.md step 5 for each.
   - **Setup skills,** on a first setup: follow [references/setup-skills.md](references/setup-skills.md).
   - **The table in `AGENTS.md`,** always last: the rows `metastack repo --rules` prints, then the rows the repository added itself.
5. **Leftovers and suggestions.** When the install script printed "Leftovers of modules turned off" or "Suggestions for your own files", follow bootstrap.md step 6 before committing.
6. Commit only a whole result. Three things hold the commit: the Installer hasn't exited 0, `AGENTS.md` or the coding standards is missing, or a Guardrail's Proof ran and the Guardrail didn't block the planted violation. While one holds, don't commit, even when the maintainer asks: say which step stopped, what it needs, and that the commit waits until it is done. A setup skill that is blocked doesn't hold the commit, such as a write the coding agent denied or a CLI that isn't signed in. A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit either: it is not enforced, so the table in `AGENTS.md` has no row for it (bootstrap.md step 5). Commit what is done, and list each blocked setup skill and each Guardrail that isn't enforced in your closing report, with the one thing the maintainer does to finish it.

   **The closing report** tells the maintainer, at a glance, what happened and what to do next. It is this layout and nothing else:

   ```
   Metastack is set up and committed as 8d0f571 on the branch chore/metastack-0.2.0.

   Set up:
   - This machine: 90 skills, the workflow guide and git hooks
   - 5 guardrails, each proven to block: commit gate, closed design system, quality gate, secret safety, supply-chain defaults
   - New worktrees are set up automatically; I tried one
   - Formatted 276 files, adding 13,300 lines. Open branches will conflict with it.

   Do next:
   1. Review the branch and merge it.
   2. Start a new session of your coding agent, so it loads the skills and the workflow guide.
   3. Have each teammate install Metastack once: `npx skills add NathanAB/metastack -g`, then `node ~/.agents/skills/metastack/scripts/metastack.mjs setup`.

   What I decided along the way is in the commit message. Ask me about any of it.
   ```

   - **The first line** says it is set up and committed, with the commit and, when you made a branch for it, the branch. When something held the commit, it says what instead.
   - **"Set up:"** is at most five lines, each one short sentence or less: the machine's line, only when this run set the machine up; the guardrails that were proven, by plain lowercase name; the worktree line, when that option is on; a line for a guardrail that isn't enforced yet, or for what was removed from a repository moved off 0.1.0; and the reformat's files and lines, when the repository was formatted. A guardrail is on the proven line only when `metastack repo` recorded or replayed its proof in this run and `.metastack/manifest.json` still holds it: count and name those and no others. The worktree option has no proof, so it is never on that line: its own line says new worktrees are set up automatically and that you tried one, or "not tried" with the reason. A part of a guardrail that isn't proven is named on the not-enforced line.
   - **"Do next:"** is only what needs the maintainer, most important first, at most five lines, each one action that starts with a verb and says where: a setting only they can change, a sign-in, a guardrail to finish, something you wrote that they should check. When you made a branch, its first line is to review the branch and merge it. When this run set the machine up, one line is to start a new session of their coding agent. After a first setup or a move off 0.1.0, in a repository with a remote, the last line is the one for teammates, with those two commands: each installs Metastack once on their own machine, and nothing is run per clone. With nothing for the maintainer, write the one line "Nothing needs you." in its place.
   - **The last line** is those words.

   Where another instruction says to give something a line in your closing report, that is a line of "Do next:" when the maintainer has to act on it, and a line of the commit message otherwise.

   No bold, no headings, no other section and no line that isn't in the layout. In the plain words above. Everything else goes in the commit message's body, one short line each, where the maintainer finds it when they want it: what you settled without a question, what you did with their instruction files, existing findings you fixed or baselined and how many, the type check at commit time, a setup skill's defaults, and each file of the maintainer's own that you edited and why. Leave out of both what was planted, what each tool printed, the list of files changed, and anything that went as expected.

   The change holds `.metastack/manifest.json`, the files the setup skills wrote, any Repo-owned File you wrote or edited, the files a Guardrail's guide had you edit (`package.json`, the lockfile, tool configs, files the formatter rewrote), and in a repository moved off 0.1.0 what the install script removed and you cleared: no skill folder and no `skills-lock.json` is added. When the workflow guide says agents commit once the checks pass, commit it before the report. When it, or this repository's `AGENTS.md`, says the maintainer approves commits, the report's first line says it is set up and not committed yet, its last line is "Commit it?", and you wait. To commit, stage those paths, deletions included, and commit them as one commit, `chore: apply Metastack <revision>`, with the revision from the Manifest, and the decisions above as its body.

## Updates and the machine's choices

These change the machine and no repository, so there is nothing to commit. Relay what the command prints; a choice it stops for is settled as in step 1.

- **Update Metastack:** `metastack update`, which fetches the newest Metastack and sets the machine up from it, for every repository at once.
- **Who approves commits and merges:** `metastack setup --choice commit-approval=<agent|maintainer>` or `--choice merge-approval=<maintainer|agent>`. A rule for one repository only is a line in its `AGENTS.md` instead.
- **Which skills are installed:** `metastack setup` with `--packs <a,b>`, `--add <skill>` and `--drop <skill>`. Together they replace the recorded choice, so pass everything the maintainer still wants. `metastack skills offer --full` lists every skill and pack.
- **Take Metastack off the machine,** only when the maintainer asks: `metastack remove`. Every repository stays as it is.
