# The Bootstrap Skill decides; the Installer writes the identical files

Bootstrapping is split in two. The **Bootstrap Skill** does everything that needs judgment: it inspects the repository, interviews the maintainer and writes the **Repo-owned Files**. The **Installer**, a small script with no judgment, writes and later replaces the **metastack Managed Files**. An agent copying the same script into fifty repositories will get it slightly wrong somewhere, and a script that must fit every toolchain can't be written ahead of time, so each does the half it is good at.

## Considered Options

- **Pure agent skill (the earlier design):** Dropped. With an agent writing every file, no two repositories hold the same bytes, so an **Update** has nothing to replace and can't be tested without running an agent.
- **Static CLI wizard with fixed templates:** Rejected. Fixed templates lock the **Engineering System** to the stacks they were written for.

## What others do

- Project generators such as [create-next-app](https://nextjs.org/docs/app/api-reference/cli/create-next-app) are scripts with fixed templates. `metastack` keeps that model for the files that can be fixed.
- The agent half departs from it on purpose: fitting a principle to an unknown toolchain is the work no template does. ADR 0015 says how that half stays honest.
