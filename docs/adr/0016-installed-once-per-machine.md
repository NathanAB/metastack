# Metastack is installed once per machine, and a repository holds only what is unique to it

Supersedes ADR 0001. Changes ADR 0007 and ADR 0011 where noted below.

Whatever has to work in every branch and every worktree lives on the machine, in one **Machine Setup**: the **Upstream Skills**, the workflow guide and the git hooks. A repository holds only what differs from one repository to the next: its **Manifest**, its root map and coding standards, its fitted checks and tool settings, and its CI. Nothing Metastack needs is a file on a branch, and nothing needs a step run in each checkout.

## Why

Version 0.1.0 put everything in the repository (ADR 0001). On the maintainer's own machine that failed the same way in every repository:

- **Coding agents make their own worktrees.** Of 158 worktrees across three repositories, two were made by Metastack's create script. The rest came from a **Harness**, cut from whatever the local default branch held, with tracked files only and no install step.
- **A file on a branch is missing from every older branch.** In one repository, 55 of 92 worktrees ran no commit checks: git was pointed at `.githooks`, and their branches predate it. Git skips a missing hook folder without a word. Skills and the workflow guide were missing the same way.
- **The fix for a stale worktree was itself a file on a branch,** so a stale worktree lacked the fix.
- **A copy per repository becomes many versions.** Four different contents were installed under the name 0.1.0, and a machine-wide copy could not bootstrap a repository at all.
- **Copies are large.** A bootstrap was a commit of 800 to 1,400 files, conflicted with open branches, and tripped the repository's own formatter, linter and CI scanner on Metastack's files. Each fix to Metastack was then one pull request per repository.

## What lives where

**On the machine**, set up by one command and moved by one **Update**:

- **Metastack itself**, one copy, where `npx skills add NathanAB/metastack -g` puts it. Every script, hook and skill instruction runs from that copy.
- **The Upstream Skills**, installed at their **Catalog** pins into the **Skill Store**, a folder of Metastack's own that the skills CLI treats as a project. Each one is then linked into the machine-wide skill folder of each **Harness** found on the machine, or copied there for a Harness that refuses to read a skill through a link. A folder of the same name that Metastack did not link or copy, or a copy changed since, is the maintainer's, and is left alone.
- **The workflow guide**, rendered once and written between two markers into each Harness's machine-wide instruction file, so it is in context in every repository with no file to find.
- **The Hook Folder**, which git's machine-wide `core.hooksPath` names. Each hook in it starts the **Hook Dispatcher**.
- **The Machine Record**, which says what the Machine Setup installed and wired, so a later run can change or remove exactly that.

**In a repository**, written once by a bootstrap and owned by the maintainer:

- **The Manifest**: the traits, the **Metastack Modules** turned on, each check a commit runs, each **Guardrail**'s command, and every **Guardrail Proof**.
- The root map, the coding standards, the fitted checks and tool settings, and the CI workflow.

## How the hooks hold

The Hook Dispatcher runs for every commit in every repository and worktree on the machine. It runs the checks named by the Manifest of the checkout it is in, then the repository's own hook of the same name, so a hook runner the repository already has keeps working. A repository with no Manifest gets only its own hooks.

A branch cut before the repository was bootstrapped has no Manifest and none of the tool settings its checks need, so the default branch's checks can't run on it. The dispatcher says so in one line and lets the commit through. The settings a checkout needs before any check runs, such as the default branch and the install command, are read from the default branch when the checkout has no Manifest.

A repository's own `core.hooksPath` wins over the machine-wide one, and husky sets it on every install. In such a checkout git runs the repository's folder and never the Hook Folder. Metastack doesn't fight that. A bootstrap takes out what sets the folder, `doctor` names a set-up checkout whose own setting keeps git off the Hook Folder, and `doctor --fix` moves the setting to `metastack.hooksPath` in the same scope. Git then runs the Hook Folder, and the Hook Dispatcher treats the folder that key names as the repository's own hooks folder, so no hook in it stops running. Plainly unsetting it would switch off every other hook the folder holds, in every checkout that shares the setting. A repository that later removes Metastack from the machine puts the setting back with `git config core.hooksPath "$(git config metastack.hooksPath)"`.

Git's configuration environment variables would win over a repository's setting, and an earlier draft exported `core.hooksPath` through them from the shell's startup file. It was dropped for two reasons. It reached only a git started from a shell that had read the file: a non-interactive bash reads none of bash's files, and an app that starts git itself has no shell. And it broke other tools: simple-git, the git library the skills CLI clones with, refuses to run at all when `core.hooksPath` is set through the environment, so every skill install failed on a machine that had it.

A repository moved off 0.1.0 has clones and worktrees whose settings still name `.githooks`. The move leaves one file there, which hands a commit to the Hook Folder, so those checkouts keep their checks until `doctor --fix` has moved the setting.

When a Harness creates a worktree, git runs the Hook Folder's `post-checkout`. In a repository with the worktree module on, that is where a stale base is fast-forwarded, local env files are linked and dependencies are installed, whichever tool made the worktree.

## What this costs

- **A teammate, a cloud agent or CI sees no Machine Setup until it is run there.** They get no skills, no workflow guide and no commit checks from a clone alone. CI's quality gate still runs, since it is a committed workflow, and the root map says in one line how to set a machine up. ADR 0001 chose per-repository files to avoid this; the failures above outweighed it.
- **Metastack changes files outside the repository:** the machine-wide git config, the shell's startup file, a link to its command in `~/.local/bin` where that folder exists, and each Harness's instruction file and skill folder. It changes only what the Machine Record lists, between markers where the file is shared, and one command removes it all.
- **An Upstream Skill fitted to one kind of repository is installed for all of them.** The packs are a machine-wide choice.

## What changes in earlier decisions

- **ADR 0007.** Metastack now writes the workflow guide into each Harness's instruction file and links skills into each Harness's skill folder. Both use one table of Harnesses and write the same content everywhere. The rest of ADR 0007 stands: Guardrails run in git hooks, commands and CI, never in a Harness's lifecycle hooks.
- **ADR 0011.** A repository holds no **Metastack Managed File** any more. Every file Metastack leaves in a repository is **Repo-owned**, and the Manifest has no fingerprints to compare. What Metastack owns and replaces is on the machine.

## Considered Options

- **Keep everything in the repository and repair worktrees as they are made:** Rejected. Each repair is a file on a branch, missing where it is needed, and only helps a Harness that calls it.
- **Keep the repository's settings on the machine too, with nothing committed:** Rejected. A teammate would share no settings, and a new machine would start empty.
- **Install the Upstream Skills with the skills CLI's own machine-wide mode:** Not chosen. Its machine-wide lockfile records no content hash, so an installed skill can't be checked against the content the Catalog reviewed, and it can't tell a skill Metastack installed from one the maintainer did. The Skill Store keeps the project lockfile and its hash, and makes ownership a matter of where a link points.
- **Point git at the Hook Folder with the machine-wide config alone:** Not enough. A repository's own `core.hooksPath` wins over it, and that is the setting a hook runner writes on every install.

## What others do

- Git reads `core.hooksPath` from the machine-wide config, and a repository's own config wins over it: [git-config](https://git-scm.com/docs/git-config#Documentation/git-config.txt-corehooksPath). simple-git refuses `core.hooksPath` passed through the environment unless its caller turns on `allowUnsafeHooksPath`: [simple-git](https://github.com/steveukx/git-js#readme).
- `git worktree add` runs `post-checkout`: [githooks](https://git-scm.com/docs/githooks#_post_checkout).
- Each Harness reads machine-wide skills and one machine-wide instruction file: [Claude Code skills](https://code.claude.com/docs/en/skills) and [memory](https://code.claude.com/docs/en/memory), [Codex's AGENTS.md](https://developers.openai.com/codex/guides/agents-md). [opencode](https://opencode.ai/docs/rules/) reads `~/.config/opencode/AGENTS.md`, [Zed](https://zed.dev/docs/ai/instructions) reads `~/.config/zed/AGENTS.md`, and [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/add-custom-instructions) reads `~/.copilot/copilot-instructions.md`. The [skills CLI](https://github.com/vercel-labs/skills) keeps a table of each one's machine-wide skill folder, which Metastack's table follows. Metastack departs from that table's links for Antigravity: Antigravity 2.42 answers "Permission denied" for a skill file reached through a link that leaves `~/.gemini/config/skills`, and its own rules guide cuts an instruction file at 24,000 bytes. So that one folder gets real copies, each marked with a hash so a copy the maintainer changed is theirs, and the Machine Check names an instruction file over the limit.
- Machine-level developer tools install once and act on whichever repository they are run in: [Homebrew](https://brew.sh), [pre-commit](https://pre-commit.com/#pre-commit-init-templatedir) with a machine-wide template, [chezmoi](https://www.chezmoi.io). Metastack departs from the skills CLI's default, which installs into the project, for the reasons under "Why".
