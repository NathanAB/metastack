# Metastack

An opinionated engineering system for coding agents composed of curated skills, tools, and best practices.

## Install

From the root of your repository, with a clean working tree and Node 22.20 or newer:

```sh
npx skills add NathanAB/metastack
```

Then invoke the `metastack` skill.

## Why I built it

For about a year I've been working out the best engineering system I can for coding agents, through a lot of trial and error. I work on several projects at once, and my setup was a mess. I'd improve a hook in one repository and never carry it to the others. Metastack is the one place I improve it now, and each repository picks up the change with an update.

I'm not trying to reinvent the wheel. Most of what Metastack installs was written by other people. I don't claim to know best, but I've hit enough problems to hold an opinion on what a good starting point looks like.

## Who it's for

Software engineers who run up to a handful of agents at a time and stay involved in what they build. It is not a software factory. If you want to run hundreds of hands-off agents, this is not for you.

A new repository is the best fit. An existing one works when it has little or no agent setup, since bootstrap keeps your instruction files, hook runner and skills. If you've already built a sophisticated agent setup of your own, skip it.

You also have to agree with my approach. Your preferences are interview answers and every guardrail is optional, but the overall flow is mine, and I'll keep updating it as I learn what does and doesn't work.

## What you get

**Skills.** Planning from [mattpocock/skills](https://github.com/mattpocock/skills) and building from pstack, through the port [michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude). UI, security and infrastructure packs are added when your repository calls for them. Each source is pinned to a commit that a Metastack release reviewed. The [catalog](skills/metastack/catalog.json) lists every skill and why it's there.

**A workflow guide.** It says where planning hands off to building, which pack wins when two disagree, and how much process a change needs.

**Guardrails.** Each is a check that blocks a bad change whether or not the agent read anything. Every one is optional, and each one you turn on is shown to block a planted violation before setup finishes, or reported as not enforced.

| Guardrail | What it does |
| --- | --- |
| Commit gate | Refuses a commit when a staged file fails format or lint |
| Quality gate | One command for types, lint and format, tests, and dead code, the same locally and in CI |
| Secret safety | Refuses a commit that holds a credential, and shows agents the environment with secrets redacted |
| Supply-chain defaults | For packages from the npm registry. A waiting period on new releases, no unapproved install scripts, CI actions pinned to a commit |
| Closed design system | For UI repositories. Refuses hardcoded colors, inline styles and raw elements where a shared component exists |

A worktree module adds one command to create a ready-to-use worktree and one to remove finished ones safely.

## Updates

From the repository root, with a clean working tree:

```sh
node .agents/skills/metastack/scripts/update.mjs
```

It fetches the newest Metastack, applies it and leaves the change for you to review. Add `--commit` to land it as one commit. No agent is needed, so a script or a scheduled job can run it. When something needs a decision, such as a managed file you edited, it stops without committing and says what to settle; asking your agent to update Metastack picks up from there.

An update lands as one commit you can review and revert. It replaces the files Metastack manages and never changes the ones fitted to your repository. If you edited a managed file, it stops and asks which version to keep. Everything lives inside the repository, and Metastack never touches your global agent configuration.

## Where it runs

TypeScript with Bun, Vite and shadcn is the tested environment, which Metastack's release checks run end to end. Every other stack gets an adapted engineering system, fitted to your own tools and labelled as adapted. I work mostly on the web. I've made one test run on a Rust repository, and no guardrail has been fitted or proven there.

The guardrails aren't tied to one coding agent, since they run in git hooks, CI and package-manager settings. I've only tested the skills and workflow with Claude Code. Metastack runs on macOS, Linux and WSL.
