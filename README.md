# Metastack

An opinionated engineering system for coding agents composed of curated skills, tools, and best practices.

## Install

Once per machine, with Node 22.20 or newer:

```sh
npx skills add NathanAB/metastack -g
node ~/.agents/skills/metastack/scripts/metastack.mjs setup
```

That installs the skills, the workflow guide and the git hooks for every repository on the machine, and puts a `metastack` command on your PATH. Open a new shell afterwards.

Then, in each repository you want fitted with guardrails, ask your coding agent to set up Metastack. That step is short: it writes a small settings file, your `AGENTS.md` and the checks fitted to that repository.

## Why I built it

For about a year I've been working out the best engineering system I can for coding agents, through a lot of trial and error. I work on several projects at once, and my setup was a mess. I'd improve a hook in one repository and never carry it to the others. Metastack is the one place I improve it now, and each repository picks up the change with an update.

The first version copied everything into each repository. Coding agents make their own worktrees, from whatever branch is at hand, so half my worktrees ended up with no skills and no commit checks, and every fix was a pull request per repository. Now Metastack is installed once per machine, and a repository holds only what is unique to it.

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

The worktree option makes every new worktree ready to work in, whichever tool created it: started from the up-to-date default branch, with your local env files linked and dependencies installed. `metastack worktree clean` removes the finished ones safely, wherever they are.

## What lives where

| On your machine, once | In each repository |
| --- | --- |
| The skills, linked into each coding agent's own skill folder | `.metastack/manifest.json`: the options turned on and the checks a commit runs |
| The workflow guide, written into each coding agent's instruction file | `AGENTS.md` and your coding standards |
| The git hooks, for every repository, branch and worktree | The fitted checks, tool settings and CI workflow |

Nothing Metastack needs is a file on a branch, so an old branch or a worktree someone else's tool made works like any other. A teammate, a cloud agent or CI has none of it until Metastack is installed there too: the CI quality gate still runs, and `AGENTS.md` says how to set a machine up.

## Updates

```sh
metastack update
```

It fetches the newest Metastack and applies it to the machine: skills at their new pins, the workflow guide, the hooks. Every repository gets it at once, with no pull request. A repository's own files never change in an update.

`metastack check` says whether each part of the machine's setup is in place. `metastack doctor ~/code` looks through every repository and worktree under a folder for what is wrong. `metastack remove` takes Metastack off the machine: it changes only what it added, between its own markers where a file is shared.

## Where it runs

TypeScript with Bun, Vite and shadcn is the tested environment, which Metastack's release checks run end to end. Every other stack gets an adapted engineering system, fitted to your own tools and labelled as adapted. I work mostly on the web. I've made one test run on a Rust repository, and no guardrail has been fitted or proven there.

The guardrails aren't tied to one coding agent, since they run in git hooks, CI and package-manager settings. Setup installs the skills for Claude Code, Codex, Antigravity, Gemini CLI, Cursor, GitHub Copilot, opencode and Zed, whichever it finds, and writes the workflow guide for each of them but Cursor, which keeps its rules in its settings. I use it daily with Claude Code and Antigravity. Metastack runs on macOS, Linux and WSL.
