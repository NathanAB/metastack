# 02: Inspect the repository, interview once, and write the root map

**What to build:** Bootstrap that fits the repository in front of it. The **Bootstrap Skill** detects everything observable before asking anything, shows one consolidated confirmation with recommended defaults, asks for the maintainer's own preferences, and writes the **Repo-owned Files** every repository gets: a short root map with a "Rules and what enforces them" table, and a starter coding-standards file that holds judgment calls only. On an existing repository it keeps what is already there. The **Manifest** records the detected traits, the answers, and whether the repository is on the **Tested Environment** or has an **Adapted Engineering System**.

**Blocked by:** 01: Install one metastack Managed File and Update it

**Status:** draft, awaiting approval

- [ ] Before the first question, bootstrap reports the detected language and runtime, package manager, UI presence, database presence, CI provider, git remote, existing instruction files, existing hook runner and monorepo layout.
- [ ] The maintainer confirms or corrects everything in one round; nothing detectable is asked as a separate question.
- [ ] Preferences that are one maintainer's taste (at least: who approves a commit and who approves a merge) are asked, recorded in the **Manifest**, and reflected in the workflow guide.
- [ ] On an empty repository, bootstrap leaves a root map and a coding-standards file written in plain capability language, with no **Harness**'s tool names.
- [ ] On a repository with existing instruction files, every existing rule is still present afterwards, and no instruction is stated in two files.
- [ ] No symlink is committed.
- [ ] In a monorepo, traits are recorded per package.
- [ ] The **Manifest** and the root map both say "Tested Environment" on TypeScript + Bun + Vite + shadcn and "Adapted Engineering System" on anything else.
- [ ] An **Update** leaves the root map and coding standards byte-identical, and shows any changelog note meant for them as a suggestion.
