# Curated composition over standalone reinvention

`metastack` composes cherry-picked **Upstream Skills** and off-the-shelf tools and adds only what they lack: the **Catalog** that chooses among them, the workflow guide that joins them, and the **Guardrails**. It leaves out skills that conflict or repeat each other instead of installing whole packs.

Every **Catalog** source is a third party's repository that agents will take instructions from, so each entry is pinned to a revision a `metastack` release reviewed. Bootstrap and **Update** install that revision, and only a release moves it. Keeping current means taking a new `metastack` release, not tracking each source's newest commit.

## Considered Options

- **Standalone pack that reimplements the skills:** Rejected. Rewriting strong upstream skills is maintenance with no gain, and the copies fall behind as soon as upstream improves.
- **Always install each source's newest commit:** Rejected. One bad or careless push to any source would reach every repository on its next **Update**, with nobody having read it.
- **Install whole packs:** Rejected. Large packs carry overlapping skills, and every installed skill costs the agent context.

## What others do

- [LazyVim](https://www.lazyvim.org) is a curated distribution: it composes upstream plugins with its own defaults and glue, and rewrites none of them.
- The [skills CLI](https://github.com/vercel-labs/skills) installs a chosen subset of a pack, so cherry-picking is a stock operation.
- Lockfiles pin what was reviewed: the skills CLI records each skill's content hash, and GitHub advises [pinning third-party actions to a full commit](https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions#using-third-party-actions).
