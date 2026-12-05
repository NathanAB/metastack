# Spec: `metastack` v1

**Status:** draft, awaiting maintainer approval
**Domain docs:** [GLOSSARY.md](../../GLOSSARY.md) · ADRs in [docs/adr/](../../docs/adr/)

## Problem Statement

Agent-driven engineering changes every month: new skills, new workflows, new ways for secrets to leak or a bad package to run. A maintainer who wants each repository to keep up has to track dozens of skill packs and hand-copy hooks, scripts and rules from one repository to the next. The copies differ a little each time, so nothing can be updated in one move, and nobody knows which repository has which version.

Advice doesn't hold either. An agent that skipped a rule in a doc produces the same commit as one that never had the rule.

## Solution

`metastack` is a public **Engineering System** a maintainer installs into one repository with one skill command and keeps current by re-running it.

The **Bootstrap Skill** inspects the repository, asks the maintainer one round of questions, and sets up three things: a curated set of **Upstream Skills**, a workflow guide that joins them into one flow, and optional **Guardrails**. Every **Guardrail** the maintainer turns on is shown to block before bootstrap finishes.

Each file `metastack` leaves behind is either a **metastack Managed File**, which an **Update** replaces, or a **Repo-owned File**, which belongs to the maintainer and is never changed again. That split is what makes an **Update** safe: it lands as one reviewable change and can't overwrite the maintainer's work.

`metastack` works on any stack. TypeScript + Bun + Vite + shadcn is a **Tested Environment**: `metastack`'s own release checks run it end to end. Every other stack gets an **Adapted Engineering System**, labelled as such.

## User Stories

### Installing

1. As a maintainer, I want to install `metastack` with one skill command and run one bootstrap, so that I get a working **Engineering System** without copying files from older projects.
2. As a maintainer deciding whether to adopt, I want the front page to say which packs the workflow is built on and what each **Guardrail** does, so that I know the opinions before I install.
3. As a maintainer, I want bootstrap to detect everything it can see (language, package manager, UI, database, CI, existing hooks and docs, monorepo layout) before asking me anything, so that I only answer what it can't find out.
4. As a maintainer, I want one consolidated confirmation with recommended defaults, so that bootstrap takes one round and not twenty questions.
5. As a maintainer, I want my own preferences (such as who approves a commit or a merge) asked and recorded, so that the workflow fits how I work and not how the author works.
6. As a maintainer, I want bootstrap to refuse a dirty working tree or move onto a fresh branch, so that the whole setup lands as one change I can review and revert.
7. As a developer, I want nothing outside my repository read or changed, so that adopting `metastack` can't disturb my personal agent setup.
8. As a maintainer of an existing repository, I want my current instructions, hook runner and skills kept, so that adopting `metastack` adds to my setup and breaks nothing.
9. As a maintainer on a stack with no **Tested Environment**, I want the setup fitted to my real toolchain and clearly labelled an **Adapted Engineering System**, so that I know what `metastack` has verified and what it hasn't.
10. As a maintainer of a monorepo, I want each package treated by its own traits, so that a UI package gets UI **Guardrails** and a library package doesn't.

### Skills and workflow

11. As a maintainer, I want only the **Upstream Skills** that fit my repository's traits, summarized by pack with the full list on request, so that agents don't spend context on skills they'll never use.
12. As a maintainer, I want each pack's own setup run for me, so that I don't configure the same things twice.
13. As an agent entering the repository cold, I want a short root map with a "Rules and what enforces them" table, so that I know how the repository works and which rules are checked by a tool.
14. As a maintainer, I want one workflow guide that says where planning hands off to building and which pack wins when two disagree, so that agents aren't pulled between conflicting habits.
15. As a maintainer, I want ceremony sized to risk (a typo fixed inline, a change touching money, secrets or access control never skipping a check), so that small work is fast and dangerous work is careful.
16. As a maintainer, I want the agent to tell me the exact command when a skill only I can run fits the moment, so that I don't have to memorize the system.
17. As a reviewer of a UI pull request, I want the agent to look at rendered screenshots and put them in the pull request description, so that visual breaks are caught before I review.

### Guardrails

18. As a maintainer, I want every **Guardrail** to be optional with a sensible default for my repository, so that I'm never forced into one.
19. As a maintainer, I want each **Guardrail** I turn on shown to block planted violations, with messages naming the fix, so that I know it works and isn't decoration.
20. As a maintainer, I want commits checked by git hooks that leave my existing hook runner in place, so that a bad commit is stopped whichever **Harness** or person made it.
21. As a maintainer, I want one quality-gate command that runs the same locally and in CI (types, lint and format, tests, dead code), so that "passes on my machine" and "passes in CI" mean the same thing.
22. As a maintainer, I want secrets kept out of commits and out of agent context, so that a key can't leak through either.
23. As a maintainer, I want protective package and CI defaults for my ecosystem (a waiting period on new releases, no install scripts, pinned CI actions), so that a freshly compromised package can't run on my machine or my agents'.
24. As a maintainer running agents in parallel, I want worktrees created reliably and removed safely, so that agents never dirty the main checkout and nothing is deleted that still holds work.
25. As a maintainer of a UI repository, I want a **Closed Design System** on by default, so that agents can't drift into one-off components and inline styles.
26. As a maintainer of an existing repository with old violations, I want a **Guardrail** to start from a baseline, so that new code is checked from day one without a rewrite first.

### Updating

27. As a maintainer, I want to re-run `metastack` and see what changed since my revision, so that I can decide what to take.
28. As a maintainer, I want an **Update** to replace **metastack Managed Files** and never change a **Repo-owned File**, so that keeping current can't cost me my own work.
29. As a maintainer who edited a **metastack Managed File**, I want the **Update** to stop on that file and show me the difference, so that my edit is never silently lost.
30. As a maintainer, I want an **Update** to refresh the skills `metastack` installed and remove ones it has dropped, leaving skills I added alone, so that my skill set stays current and stays mine.
31. As a maintainer, I want improvements meant for **Repo-owned Files** offered as notes I can accept or ignore, so that I still hear about them.

## Implementation Decisions

- **Project-scoped only (ADR 0001).** Everything lives in the target repository. There is no command that updates several repositories at once in v1.
- **Compose, don't reimplement (ADR 0002, 0005).** The **Catalog** names each **Upstream Skill**'s source, the chosen skills per pack, the traits that call for them and why the rest are left out. Each pack's own setup is run, not copied.
- **Catalog sources are pinned (ADR 0002).** Every **Catalog** entry points at a revision of its source that a `metastack` release reviewed. Bootstrap and **Update** install that revision, never whatever is newest, and only a `metastack` release moves it.
- **`pstack` comes from the port.** `pstack` is published by Cursor inside [cursor/plugins](https://github.com/cursor/plugins/tree/main/pstack), written for Cursor. The **Catalog** names [michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude), which rewrites the skills for each **Harness** ahead of time and adds the session hook ADR 0013 relies on, and records Cursor as the origin. [backnotprop/pstack](https://github.com/backnotprop/pstack), a daily mirror of Cursor's files, is the fallback if the port stops being maintained.
- **Skill for judgment, Installer for identical files (ADR 0010).** The **Bootstrap Skill** inspects, interviews and writes **Repo-owned Files**. The **Installer** writes and replaces **metastack Managed Files** and needs no agent to run or to test.
- **Two kinds of files (ADR 0011).** The workflow guide, the hook scripts and the worktree scripts are **metastack Managed Files**. The root map, the coding standards, the quality-gate definition, each fitted check, and package and CI settings are **Repo-owned Files**. Whatever differs per repository is read by the **metastack Managed Files** from the **Manifest** or a **Repo-owned File**. An **Update** never overwrites an edited **metastack Managed File**. Skills are tracked by the skills CLI's lockfile; the **Manifest** only marks which ones `metastack` installed.
- **Root map plus separate workflow guide (ADR 0006).** The maintainer owns the root map. The workflow guide is assembled from the sections of the enabled **metastack Modules**, so its content follows from the **Manifest** alone.
- **Nothing Harness-specific (ADR 0007).** No lifecycle hooks, adapters or links into a **Harness**'s folders. **Guardrails** run in git hooks, the quality gate, and package-manager and CI settings.
- **Guardrails optional and proven (ADR 0012).** Defaults follow traits. An enabled **Guardrail** has a **Guardrail Proof** recorded in the **Manifest**, and the root map lists it as enforced only then. Existing violations can be baselined.
- **Routing limited and measured (ADR 0013).** The workflow guide carries the joins between packs, the installed user-only skills with when to suggest each, and that building starts in poteto mode. It does not repeat what skill descriptions already say. A pass rate over fixed tasks is published per release.
- **Public from day one (ADR 0014).** Opinions stated on the front page. Personal preferences are interview answers. macOS, Linux and WSL; no committed symlinks. Versioned releases with an agent-readable changelog.
- **Tested Environments and Adapted Engineering Systems (ADR 0015).** One **Tested Environment** in v1: TypeScript + Bun + Vite + shadcn. The **Manifest** and the root map say which kind a repository has.
- **Skill folders committed or ignored:** follow the repository's existing habit, or ask. The skills lockfile and the **Manifest** are always committed.
- **Empty repositories:** creating a verification skill waits until there is something to run.

## Testing Decisions

A good test here checks what a maintainer can observe in the repository after a run: which files exist, what a commit attempt does, what a command prints. It does not check how the skill or the **Installer** got there.

Three kinds of check, by cost:

- **The Installer** is checked without an agent, on every change.
- **The Bootstrap Skill** is checked by a real agent run against fixture repositories: an empty repository on the **Tested Environment**, an existing repository with its own rules and hooks, a monorepo, and one stack that is not a **Tested Environment**. These runs cost tokens, so they run per release.
- **Routing** is checked as a pass rate over fixed tasks, per release.

Risks to cover, each written as what must never happen:

- A file outside the target repository is read from a global agent folder, or written anywhere.
- An **Update** changes a **Repo-owned File**, overwrites an edited **metastack Managed File**, or removes a skill the maintainer added.
- A bootstrap or **Update** mixes its changes with uncommitted work, or stops halfway leaving the repository in a state that isn't one revertible change.
- The same **Manifest** and revision produce different **metastack Managed Files** on two runs.
- A **Guardrail** is listed as enforced without a **Guardrail Proof**, or its **Guardrail Proof** passes while a planted violation gets through.
- An existing repository's custom instructions, hook runner or skills are lost.
- A repository without a UI gets UI **Guardrails** or screenshot rules; one without a database gets database guidance.
- A staged secret reaches a commit, or worktree creation copies or prints a secret.
- Worktree teardown removes a worktree that is dirty, unmerged or in use, or fails to recognize a squash-merged branch as merged.
- An **Adapted Engineering System** is presented as tested.
- A release ships a **Catalog** entry that no longer resolves.
- A bootstrap or **Update** installs a skill revision that no `metastack` release reviewed.

## Out of Scope

- Updating several repositories with one command.
- A second **Tested Environment** (Solidity/Foundry, Astro, Python).
- A native Windows shell.
- Machine-level setup and personal terminal hooks.
- **Harness** lifecycle hooks and per-**Harness** adapters.
- Sending a lesson learned in a repository back to `metastack` automatically; it goes through a normal issue or pull request.
- Smart pre-push hooks (skip on docs-only, changed-file test maps).
- Optional micro-checks (architecture boundaries, workflow linting, migration linting, container smoke builds).
- Custom adversarial security harnesses; `pstack` and `security-audit` cover these.

## Further Notes

- **Open: repo-authored skills.** Whether the skills CLI can place a skill written inside the repository (such as a verification skill) for each **Harness** is unconfirmed. If it can't, that placement stays with whatever creates the skill.
- **Tickets live in GitHub Issues** once the public repository exists and the breakdown is approved. Until then they are the files beside this spec.
