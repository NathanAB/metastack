# 07: Workflow guide and measured routing

**What to build:** The guide that turns the installed packs into one flow, and a number that says whether agents follow it. The workflow guide, a **metastack Managed File** assembled from the enabled **metastack Modules** and the maintainer's recorded preferences, states where planning hands off to building, which pack wins where two disagree, how much ceremony each size of change gets, and which user-only skills are installed and when to suggest each. For repositories with a UI it adds the screenshot rules for pull requests. `metastack`'s release checks then run a fixed set of tasks on fixture repositories and publish how often an agent did what the guide says.

**Blocked by:** 06: Catalog and Upstream Skills

**Status:** draft, awaiting approval

- [ ] The guide states the handoff from planning to building, that building starts in poteto mode, and one rule for each known conflict between the packs (one approval stop at the ticket breakdown; outcome-only specs and tickets; one pull request format; the **Closed Design System** over a design skill's own taste).
- [ ] The guide sizes ceremony to risk: a small bounded change is made inline with its checks, and a change touching money, secrets, access control or anything irreversible in production skips nothing.
- [ ] The guide states the design rules (off-the-shelf first, each fact written once, a "What others do" part in every ADR) and that focused checks run during the work with the full quality gate once at the end.
- [ ] The guide lists exactly the user-only skills installed in this repository, each with when to suggest it, and lists no skill that isn't installed.
- [ ] The guide does not restate the description of any skill the agent can invoke itself.
- [ ] For a repository with a UI, the guide requires the agent to look at rendered screenshots and put them in the pull request description; for one without, those rules are absent.
- [ ] Two repositories with the same **Manifest** choices get byte-identical guides, and the maintainer's recorded preferences appear in the guide.
- [ ] Where the **Harness** supports `pstack`'s session hook, `setup-pstack` is what installs it; `metastack` writes no hook of its own.
- [ ] A fixed task set covers at least: an implementation task starting in poteto mode, a moment where a user-only skill should be suggested with its exact command, and a small fix taking the inline path. Each release publishes the pass rate, and a stated minimum blocks the release when missed.
