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
- Metastack's own terms are for these instructions, never for the maintainer. Everything you say to the maintainer, and every file you write for the repository, uses plain words: "skills" for Upstream Skills, "Metastack's skill list" for the Catalog, "guardrail" in lowercase for a Guardrail and "I planted a violation and it was blocked" for its Proof, "the install script" for the Installer, "option" or its own lowercase name for a Metastack Module, "your coding agent" for the tool you run in, "a file Metastack manages" and "a file that is yours" for a Metastack Managed File and a Repo-owned File, and the file's path for `AGENTS.md`, the Manifest (`.metastack/manifest.json`), the coding standards and the workflow guide. Never say "Engineering System", "Tested Environment" or "Adapted": say whether the stack is the one Metastack is tested on.
- Files you write for the repository use plain capability language ("search the code", "run the tests"), never the tool names of one coding agent.
- The whole bootstrap or Update lands as one commit the maintainer can review and revert. Nothing in it is a symlink.

## Steps

Every file the run writes stays inside the repository, temp files included. Edit a file with your file tool, never a shell redirect or a copy through a temp file. Never write to `$TMPDIR`, `/tmp` or any other folder outside the repository, not even through a shell redirect. A scratch file, such as one to try a tool, goes inside the repository and is removed before you show the diff. Remove any scratch file you wrote before you run the Installer, which stops on a file git doesn't track.

1. Check that this skill's folder is inside the repository, at `.agents/skills/metastack/` or `.claude/skills/metastack/`. If it is, go to step 2.

   If it isn't, you are reading a copy installed for the whole machine. That copy only starts the run: every script and reference comes from the repository's own copy, which is the one the repository records and Updates. Tell the maintainer you are installing Metastack into this repository, then run the command below from the repository root, exactly as written, as the whole of one shell call:

   ```sh
   DO_NOT_TRACK=1 npx -y skills add NathanAB/metastack -y --copy
   ```

   It writes the skill's folder into the repository and records it in `skills-lock.json`. If it fails, relay its output and stop. Otherwise read `.agents/skills/metastack/SKILL.md`, or `.claude/skills/metastack/SKILL.md` when only that one exists, and follow that file from step 2 with its folder as `<skill folder>`. From here on, never run a script or read a reference from the copy outside the repository.
2. **Bootstrap only** (no `.metastack/manifest.json` yet), or when the maintainer asks to change their preferences or turn a Metastack Module on: follow [references/bootstrap.md](references/bootstrap.md) steps 1 to 3. They end with the interview's answers as one JSON object.
3. From the repository root, run the Installer with this skill's folder in place of `<skill folder>`. `<skill folder>` is this skill's folder relative to the repository root, such as `.agents/skills/metastack`, never an absolute path. On a bootstrap, or with changed preferences, first write the answers JSON to `.metastack/answers.json` with your file-writing tool, not a shell heredoc or redirect, and never to a file outside the repository. Then pass that path:

   ```sh
   node <skill folder>/scripts/install.mjs --answers .metastack/answers.json
   ```

   The Installer reads the file and deletes it, so it never lands in the commit.

   On an Update, run it with no `--answers`. The Manifest already holds the answers.
4. Act on its exit code:
   - **0, done.** Relay the summary, including any "What changed since" section and the `Setup:` line. Then install the Upstream Skills: follow [references/upstream-skills.md](references/upstream-skills.md) step 1.
   - **2, uncommitted changes.** Relay the message and the paths it lists. Stop. The maintainer commits or stashes their work, then runs this skill again.
   - **3, edited files need a choice.** For each file it lists, show the maintainer the difference it printed and ask which they want: take Metastack's new version, or keep theirs. Keeping theirs makes it a Repo-owned File, and later Updates leave it alone. Run the Installer again with `--take <path>` or `--keep <path>` for each file, then act on the new exit code. On a bootstrap, write `.metastack/answers.json` again and pass `--answers .metastack/answers.json` too: the Installer deleted the file, and a run that stops on a conflict writes no Manifest, so the answers aren't recorded yet.
   - **1, error.** Relay the message and stop. When it names a problem in the answers, fix the answers and run step 3 again.
5. **Repo-owned Files, on a bootstrap:** follow [references/bootstrap.md](references/bootstrap.md) step 4 as soon as the Installer exits 0. Write them even when no module is on, or when the skills step, a setup skill or a Guardrail's Proof is blocked. Only what step 7 names holds the commit, and nothing holds back these files.

   **Modules turned on**, at a bootstrap or later (the Installer prints "Modules turned on"): follow [references/bootstrap.md](references/bootstrap.md) step 5 for each one. On a later run, do the same for each Guardrail `install.mjs --rules` names with no Guardrail Proof recorded. On a bootstrap, then rebuild the table in `AGENTS.md`. On a later run, rebuild `AGENTS.md`'s "Rules and what enforces them" table: the rows `install.mjs --rules` prints, then the rows the repository added itself. The table in `AGENTS.md` always comes last.
   **Setup skills:** on a bootstrap or an Update, when the skills step listed setup skills to run, follow [references/upstream-skills.md](references/upstream-skills.md) step 2 before the table in `AGENTS.md`.
6. **A module turned off:** when the Installer printed "Leftovers of modules turned off", clear each line before committing. Delete each file it names, and delete or edit each line that runs or names a removed file, such as the hook runner's line that runs `.githooks/pre-commit`. Remove the scripts and dependencies the module added, and keep any the repository had before, such as husky's own `prepare`. Run `git config --unset core.hooksPath` when it says to. Rebuild the table in `AGENTS.md` from `install.mjs --rules`, then run the repository's checks.
   **Update only:** when the Installer printed "Suggestions for your own files", show each one to the maintainer as a suggestion and ask which to apply. Apply only those they pick.
7. Commit only a whole result. Four things hold the commit: the Installer hasn't exited 0, the skills step hasn't exited 0, `AGENTS.md` or the coding standards is missing, or a Guardrail's Proof ran and the Guardrail didn't block the planted violation. While one holds, don't commit, even when the maintainer asks: say which step stopped, what it needs, and that the commit waits until it is done. A setup skill that is blocked doesn't hold the commit, such as a write the coding agent denied or a CLI that isn't signed in. A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit either: it is not enforced, so the table in `AGENTS.md` has no row for it ([references/bootstrap.md](references/bootstrap.md) step 5). Commit what is done, and list each blocked setup skill and each Guardrail that isn't enforced in your closing report, with the one thing the maintainer does to finish it.

   Show the maintainer the change (`git status` and `git diff`). It holds the files the Installer wrote, `.metastack/manifest.json`, `skills-lock.json`, the files the setup skills wrote, any Repo-owned File you wrote or edited, the files a Guardrail's guide had you edit (`package.json`, the lockfile, tool configs, files the formatter rewrote), and the skill folders when the repository commits them. Ask whether to commit it. On yes, stage those paths, confirm `git diff --cached --summary` shows no `mode 120000` (a symlink), and commit them as one commit, `chore: apply Metastack <revision>`, with the revision from the Manifest.

   `skills-lock.json` is always committed. Whether skill folders (`.agents/skills/`, `.claude/skills/` and the like) are committed follows the repository's existing habit, or the interview's answer. When they aren't, the skills step adds the `.gitignore` lines they need. If skill folders are committed and `npx skills add` left a symlink, reinstall with `npx skills add NathanAB/metastack --copy` before committing.
