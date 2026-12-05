---
name: metastack
description: The metastack Bootstrap Skill. Bootstraps this repository's Engineering System, or Updates it to the installed metastack revision. Use when the maintainer asks to set up, bootstrap, install, re-run or update metastack.
---

# metastack Bootstrap Skill

You bootstrap or Update the metastack Engineering System in the repository you are working in. The Installer next to this file writes the metastack Managed Files and the Manifest. You handle everything that needs judgment and talk to the maintainer.

Rules for the whole run:

- Work only inside this repository. Don't read or write any global agent folder or anything else outside the repository.
- Never edit a metastack Managed File by hand, and never write `.metastack/manifest.json` yourself. The Installer does both.
- The whole bootstrap or Update lands as one commit the maintainer can review and revert.

## Steps

1. Check that this skill's folder is inside the repository, at `.agents/skills/metastack/` or `.claude/skills/metastack/`. If it isn't, stop and tell the maintainer to install metastack into this repository from its root with `npx skills add NathanAB/metastack` (without `-g`), then run this skill again.
2. From the repository root, run the Installer with this skill's folder in place of `<skill folder>`:

   ```sh
   node <skill folder>/scripts/install.mjs
   ```

3. Act on its exit code:
   - **0, done.** Relay the summary, including any "What changed since" section, then go to step 4.
   - **2, uncommitted changes.** Relay the message and the paths it lists. Stop. The maintainer commits or stashes their work, then runs this skill again.
   - **3, edited files need a choice.** For each file it lists, show the maintainer the difference it printed and ask which they want: take metastack's new version, or keep theirs. Keeping theirs makes it a Repo-owned File, and later Updates leave it alone. Run the Installer again with `--take <path>` or `--keep <path>` for each file, then act on the new exit code.
   - **1, error.** Relay the message and stop.
4. Show the maintainer the change (`git status` and `git diff`). It holds the files the Installer wrote, `.metastack/manifest.json`, and `skills-lock.json` from `npx skills add`. Ask whether to commit it. On yes, stage those paths and commit them as one commit, `chore: apply metastack <revision>`, with the revision from the Manifest.

   Whether skill folders (`.agents/skills/`, `.claude/skills/` and the like) are committed follows the repository's existing habit. If it has none, ask. Never commit a symlink: if skill folders are committed and `npx skills add` left a symlink, reinstall with `npx skills add NathanAB/metastack --copy` before committing.
