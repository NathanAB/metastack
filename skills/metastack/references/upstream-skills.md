# Upstream Skills: install, set up, Update

Run this after the Installer exits 0. `catalog.json` in this skill's folder is the Catalog: each source Metastack composes, the revision a Metastack release reviewed, the skills chosen from it, the traits that call for it, and why the rest are left out. `scripts/skills.mjs` turns the Catalog and the Manifest into skills CLI commands; you never run `npx skills add` or `npx skills remove` for a Catalog skill yourself.

## 1. Apply

From the repository root:

- **Bootstrap, or changed preferences:** pass the same answers JSON the Installer got. The Installer deleted its copy, so write it to `.metastack/answers.json` again with your file-writing tool. Then run the command below exactly as written, as the whole of one shell call. Add nothing before or after it: no `cd`, pipe, redirect, `; echo $?` or `2>&1`. A sandbox rule that lets it reach the network matches only this exact command, and anything added keeps it sandboxed. Read its output as printed. `<skill folder>` is this skill's folder relative to the repository root, such as `.agents/skills/metastack`, never an absolute path:

  ```sh
  node <skill folder>/scripts/skills.mjs apply --answers .metastack/answers.json
  ```

  It reads the file and deletes it. It ends with `Done: the skills step finished.` when it succeeds. When the repository ignores skill folders, it adds their `.gitignore` lines itself.

- **Update:** run it with no `--answers`. The Manifest holds the traits, the maintainer's changes to the recommended skills, and which skills Metastack installed; the new Catalog turns those into this revision's selection.

It installs each chosen skill into this repository at its pinned revision, moves a skill whose pin a newer release changed, removes one the Catalog dropped, installs one the Catalog newly chose for a pack in use, and leaves every skill the maintainer installed on their own as it is. It checks each installed skill against the content hash the Catalog recorded, and records the choice and the skills Metastack installed in the Manifest. When anything fails, it puts the skill folders and `skills-lock.json` back as they were.

Act on its exit code:

- **0, done.** Its last line is `Done: the skills step finished.` Relay its summary: one line per skill, saying installed, moved, removed, unchanged, or left as the maintainer's, and any `.gitignore` lines it added.
- **1, error.** Relay the message. When it names a problem in the answers (an unknown pack or skill), fix the answers and run it again. When a sandbox refused it (the npm registry or GitHub denied, or `EPERM` on a skill folder), ask the maintainer to let that one command run outside the sandbox, or to run it themselves. Otherwise relay the message. Either way, go on with the rest of the run. Write the Repo-owned Files now if they aren't written (SKILL.md step 5), then stop before committing. The commit waits until this step exits 0 (SKILL.md step 7).
- **3, edited skills.** Nothing was changed. Show the maintainer each skill it lists and ask, for each, whether to take Metastack's version (their edits are lost) or keep theirs (it becomes their skill, and later Updates leave it alone). Run it again with `--take <skill>` or `--keep <skill>` for each.

The step is done when it exits 0.

## 2. Run each pack's own setup

When the summary ends with setup skills to run, run each one now, in the order given. Each pack's setup is run, never copied: read the installed skill's `SKILL.md` and follow it, even when it is marked for the maintainer to start, because the maintainer started it by confirming the bootstrap.

- Answer each question it asks from what the maintainer already confirmed: the git remote, the traits, the preferences. For a question the interview didn't settle, take your recommendation when you have a clear one, such as the repository's own remote for the issue tracker or a setup skill's defaults, and list what you took in your closing report. Ask the maintainer only when you have none, one question per message, in the form the interview uses. When every answer came from the interview, skip the setup skill's own draft-and-confirm step.
- When a setup skill has you run the skills CLI yourself, put `DO_NOT_TRACK=1` before the command. Without it the CLI reports the source and skill names to skills.sh.
- Create nothing on a service other people see, such as labels on the issue tracker, and don't ask to. Skip that part and give the maintainer the one command under "Do next:" in your closing report, such as "Run `gh label create needs-info` to add the triage label the tracker lacks."
- Keep every write inside this repository. When a setup skill offers to write to a global agent folder or anything else outside the repository, take its in-repository option, or skip that part and tell the maintainer.
- **A verification skill** is the maintainer's to start, since writing one means running the app. Decline the offer during bootstrap. When the repository has an app or service to run and no verification skill of its own, add one line under "Do next:": "Run `create-verification-skill` so agents can check their own changes in the running app."
- **On an empty repository**, decline every offer to create a verification or formal-verification skill: there is nothing to run yet. Tell the maintainer to run the building pack's setup again once the app runs.
- **A root instruction file a setup skill creates or edits** for a coding agent that reads only its own file keeps `@AGENTS.md` as its first line, so `AGENTS.md` still loads there.

A setup skill that is blocked doesn't hold the commit, such as a write that is denied or a CLI that isn't signed in. Don't work around it. Finish the rest of the run, and list it in your closing report with the one thing the maintainer does to finish it (SKILL.md step 7).

Files a setup skill writes belong to that pack's setup, not to the rule inventory of [bootstrap.md](bootstrap.md) step 4, which covers the instruction files the repository had before.

The step is done when every setup skill listed has finished or is reported as blocked, and the files the setup skills wrote are part of the change.
