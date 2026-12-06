# The workflow guide routes only what skills can't say for themselves, and routing is measured

A skill the agent can invoke already announces when it applies, through its own description. The workflow guide does not repeat those. It carries three things no skill can know:

- **The joins between packs:** where planning hands off to building, and which pack wins where two disagree.
- **The user-only skills installed in this repository,** each with when to suggest it. A **Harness** hides these from the agent, so without this list the agent can't tell the maintainer which command to type.
- **That building starts in poteto mode.** The guide states it, for every **Harness**. `pstack`'s session hook, which injects the same instruction at session start, ships only with `pstack`'s plugin install for a **Harness**: a machine-level setup outside `metastack` (ADR 0001). The skills CLI installs `pstack`'s skills into the repository and no hook. Where the maintainer has the plugin, `setup-pstack` turns its hook on or off. `metastack` writes no hook of its own (ADR 0007).

Whether agents follow the guide is measured, not assumed: a fixed set of tasks on fixture repositories, with the pass rate published for each release.

## Considered Options

- **Passive skill library:** Rejected. A maintainer can't remember dozens of skill names, and the user-only ones are invisible to the agent.
- **Rely on `pstack`'s session hook to start poteto mode (the earlier design):** Dropped. The hook comes with `pstack`'s plugin install, not with the skills CLI, so a repository bootstrapped by `metastack` has no hook unless the maintainer installed the plugin on their machine.
- **A routing table covering every installed skill (the earlier design):** Dropped. It repeated each skill's description in a second place, and the copy goes stale the day a pack changes.

## What others do

- Claude Code keeps the description of a skill marked user-only out of the agent's context: [Claude Code skills docs](https://code.claude.com/docs/en/skills).
- `pstack-claude` routes to poteto mode with a plugin `SessionStart` hook and says skills-only installs have no routing hook: [pstack-claude routing reference](https://github.com/michael-denyer/pstack-claude/blob/main/docs/reference.md#automatic-routing).
- No standard measure exists for whether agents follow a repository's guide. A pass rate over fixed tasks is how model behavior is usually measured, and `metastack` borrows it.
