# Setup skills: each pack's own setup, once per repository

The Upstream Skills are installed for the whole machine by `metastack setup`, and no step here installs, moves or removes one: never run `npx skills add` or `npx skills remove` in the repository. What stays per repository is a pack's own setup skill, which records what is unique to this repository, such as its issue tracker and where its glossary and decision records are.

Run this on a first setup, after the Installer exits 0 and the Repo-owned Files are written, before the table in `AGENTS.md`.

## 1. Find the setup skills

`catalog.json` in this skill's folder is the Catalog. Each of its `sources` may name a `setup` skill. Take each one, in the Catalog's order, whose folder is installed on this machine: `<name>/SKILL.md` exists beside this skill's folder, as in `~/.agents/skills/<name>/SKILL.md`. One that isn't there was dropped by the maintainer: skip it and say nothing.

## 2. Run each one

Each pack's setup is run, never copied: read the installed skill's `SKILL.md` and follow it, even when it is marked for the maintainer to start, because the maintainer started it by confirming the plan.

- Answer each question it asks from what the maintainer already confirmed: the git remote, the traits, the preferences. For a question the interview didn't settle, take your recommendation when you have a clear one, such as the repository's own remote for the issue tracker or a setup skill's defaults, and list what you took in your closing report. Ask the maintainer only when you have none, one question per message, in the form the interview uses. When every answer came from the interview, skip the setup skill's own draft-and-confirm step.
- When a setup skill has you install a skill with the skills CLI, don't: a skill installed into the repository is what Metastack no longer does. Skip that part, and when the machine lacks that skill, name it under "Do next:" for the maintainer to install themselves.
- Create nothing on a service other people see, such as labels on the issue tracker, and don't ask to. Skip that part and give the maintainer the one command under "Do next:" in your closing report, such as "Run `gh label create needs-info` to add the triage label the tracker lacks."
- Keep every write inside this repository. When a setup skill offers to write to a machine-wide agent folder or anything else outside the repository, take its in-repository option, or skip that part and tell the maintainer.
- **A verification skill** is the maintainer's to start, since writing one means running the app. Decline the offer during bootstrap. When the repository has an app or service to run and no verification skill of its own, add one line under "Do next:": "Run `create-verification-skill` so agents can check their own changes in the running app."
- **On an empty repository**, decline every offer to create a verification or formal-verification skill: there is nothing to run yet. Tell the maintainer to run the building pack's setup again once the app runs.
- **A root instruction file a setup skill creates or edits** for a coding agent that reads only its own file keeps `@AGENTS.md` as its first line, so `AGENTS.md` still loads there.

A setup skill that is blocked doesn't hold the commit, such as a write that is denied or a CLI that isn't signed in. Don't work around it. Finish the rest of the run, and list it in your closing report with the one thing the maintainer does to finish it (SKILL.md step 6).

Files a setup skill writes belong to that pack's setup, not to the rule inventory of [bootstrap.md](bootstrap.md) step 4, which covers the instruction files the repository had before.

The step is done when every setup skill found has finished or is reported as blocked, and the files the setup skills wrote are part of the change.
