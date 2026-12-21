# Project-scoped only (never touch global agent config)

Superseded by [ADR 0016](0016-installed-once-per-machine.md). Kept for the reasoning it records.

Metastack puts everything inside the target repository and never reads or changes a user's global agent settings. Teammates, cloud agents and CI see only what is committed, and a tool that edits someone's personal agent config won't be adopted.

## Considered Options

- **Machine + project bootstrapper:** Rejected. Changing a developer's global agent config is invasive, and nothing global reaches a teammate or a cloud agent.
- **One command that updates all of a maintainer's repositories:** Left out of v1. Each repository gets its own **Update**. The cost is known: a maintainer with many repositories opens one pull request per repository for each fix.

## What others do

- The [AGENTS.md convention](https://agents.md) is a file committed in the repository.
- The [skills CLI](https://github.com/vercel-labs/skills) installs into the project by default and commits a lockfile; global install is a flag.
- Machine-level setup has its own standard tools, such as [chezmoi](https://www.chezmoi.io). Metastack leaves that job to them.
