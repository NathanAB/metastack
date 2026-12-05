# Root `AGENTS.md` map plus a separate workflow guide, no rules directory

Each bootstrapped repository has a short root `AGENTS.md` that the maintainer owns (a **Repo-owned File**). It points to the workflow guide in `docs/agents/WORKFLOW.md` (a **metastack Managed File**), the coding standards, the glossary and the ADRs, and holds a "Rules and what enforces them" table. Keeping the workflow guide apart from `AGENTS.md` is what lets an **Update** replace the guide without touching anything the maintainer wrote.

`metastack` adds no bridge file for Claude Code by default. Where a repository already has a `CLAUDE.md`, bootstrap offers to move its content into `AGENTS.md` and leave a one-line import behind.

## Considered Options

- **`.claude/rules/` or `.agents/rules/`:** Rejected. The first is read by Claude Code only, and the second is loaded by no **Harness** on its own.
- **A `CLAUDE.md` symlink to `AGENTS.md` (the earlier design):** Dropped. Claude Code now reads `AGENTS.md` itself, and symlinks don't survive a Windows checkout.

## What others do

- [AGENTS.md](https://agents.md) is the cross-**Harness** convention for a root instruction file.
- Claude Code reads a root `AGENTS.md` when no `CLAUDE.md` exists, and its docs give a `CLAUDE.md` that imports `AGENTS.md` as the fallback for older versions: [Claude Code memory docs](https://code.claude.com/docs/en/memory#agents-md).
