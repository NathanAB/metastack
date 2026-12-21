# Metastack writes nothing that only one Harness reads

Changed by [ADR 0016](0016-installed-once-per-machine.md): Metastack now writes the workflow guide and skill links into each **Harness**'s machine-wide folders, from one table. The rule for **Guardrails** below stands.

Metastack creates no **Harness**-specific file of its own: no lifecycle hooks, no adapters, and no links into a **Harness**'s private folders. Its **Guardrails** run in places every **Harness** and every human passes through: git hooks, one quality-gate command, and package-manager and CI settings. Its docs describe actions in plain capability language ("show the human the file") and never use one **Harness**'s tool names.

Two jobs that are **Harness**-specific belong to others. Putting each skill where each **Harness** looks for it is the skills CLI's job. Any **Harness**-specific setup an **Upstream Skill** wants is done by that pack's own setup.

## Considered Options

- **Generate lifecycle-hook adapters per Harness:** Rejected. Per-edit and per-tool hooks differ by **Harness** and proved noisy across worktrees. A git hook stops a bad commit whoever made it.
- **Have Metastack create its own links into `.claude/skills` (the earlier design):** Dropped. It broke this rule, and the skills CLI already places skills per **Harness**.

## What others do

- [Git hooks](https://git-scm.com/docs/githooks) run for every committer, whatever tool made the commit.
- Claude Code discovers project skills only under `.claude/skills`: [Claude Code skills docs](https://code.claude.com/docs/en/skills). The [skills CLI](https://github.com/vercel-labs/skills) handles that per **Harness**, with a copy mode for systems without symlinks.
