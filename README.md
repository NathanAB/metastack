# Metastack

Metastack sets up a repository for working with coding agents: a workflow for planning and building, skills pinned to reviewed commits, and optional guardrails that are each proven to block. It is built for one person running two or three agents and staying close to the work.

Status: 0.1.0. One maintainer, and one stack tested end to end. Every eval and setup run so far used Claude Code. The skills install into `.agents/skills/`, which other agents that read `AGENTS.md` and skills should pick up, but I haven't run them.

## Is it for you?

- **A new project.** The best fit.
- **An existing project with little or no agent setup.** It works. Metastack keeps your instruction files, hook runner and existing lint violations as they are.
- **An existing project with a lot of its own agent rules and skills.** Probably not. You would be running two systems.

Metastack is not a software factory. It is for one person running two or three agents at a time and staying close to the work. You answer the planning questions and approve the spec and tickets, and by default each commit and merge. If you want to hand a task off and come back when it's done, look elsewhere.

Metastack is opinionated, and the workflow is mine. I test one stack end to end, the tested environment: TypeScript, Bun, Vite and shadcn. On any other stack, Metastack fits its checks to the tools the repository already uses and labels the result adapted.

On a small Rust command-line tool, the setup read the stack correctly, kept all five of its rules and labelled it adapted, but my test sandbox blocked the skills install, so that part hasn't run on Rust yet.

## How it works

- **Instructions explain, guardrails enforce.** A rule an agent must never break is a check that refuses the action and names the fix. Everything else is a short instruction file. One table in the root map, `AGENTS.md`, lists each rule beside what enforces it.
- **Every guardrail is optional and proven.** You choose each one at setup. The installer then plants a violation, runs the check and confirms it refuses. Every update runs that proof again. A guardrail without a proof isn't listed as enforced. The guardrails are a commit gate, a quality gate, secret safety, supply-chain defaults and, when a package has a UI, a closed design system. Worktree scripts, one checkout per agent, are an optional module too.
- **Skills come from the people who maintain them.** Metastack installs them with the skills CLI, each pinned to a reviewed commit. Planning comes from [`mattpocock/skills`](https://github.com/mattpocock/skills) and building from [`michael-denyer/pstack-claude`](https://github.com/michael-denyer/pstack-claude), pstack's poteto mode. UI, security, infrastructure and research packs are added when the repository calls for them. A workflow guide, `docs/agents/WORKFLOW.md`, says which skill to use when, and which one wins where two overlap.
- **Your files stay yours.** Metastack records what it wrote. An update replaces only those files, stops when you have edited one, and never removes a skill you added.
- **Everything lives in the repository.** Metastack never reads or writes your global agent folders. A bootstrap or an update lands as one commit you can review and revert.

Work moves the way the workflow guide says:

1. **Plan.** You start a grill. The agent writes the spec and tickets, then stops once for you to approve both.
2. **Build.** The agent builds each ticket in poteto mode, through opening the pull request.
3. **Review.** The agent reviews the whole change before asking you to.
4. **Merge.** The change merges once it has the approval you chose at setup: yours by default.

A bootstrap leaves `AGENTS.md`, `docs/agents/WORKFLOW.md`, `docs/agents/CODING-STANDARDS.md`, `.metastack/manifest.json` and `skills-lock.json` in the repository, plus the files of each module you turn on.

Here is the commit gate refusing a badly formatted file on the tested environment, from a real run:

```text
$ lint-staged --no-stash --quiet --continue-on-error
✖ prettier --check --ignore-unknown
Checking formatting...
[warn] src/planted-format.ts
[warn] Code style issues found in the above file. Run Prettier with --write to fix.
error: script "check:staged" exited with code 1
Commit gate: the staged files named above fail. `bun run format` fixes formatting; fix each lint error where it points, then stage the fixes and commit again. If a tool is missing, run `bun install`.
metastack: commit refused by the commit-gate check. Fix what it names above, stage the fix, and commit again.
```

## Install

You need macOS, Linux, or Windows through WSL, with Git and Node.js 22.20 or later. A native Windows shell isn't supported.

From the root of your repository, run:

```sh
npx skills add NathanAB/metastack
```

Don't add `-g`: Metastack installs into the repository only. Then ask your agent to set up Metastack. It inspects the repository, asks you one round of questions, writes the files, and shows you one commit to approve. To install a fixed release, add its tag: `npx skills add NathanAB/metastack#v0.1.0`.

## Update

Update the skill, then ask your agent to update Metastack:

```sh
npx skills update metastack
```

The agent shows what changed since the revision your repository records, from [the changelog](skills/metastack/CHANGELOG.md).

## What it's made of

| Part | What it uses | Why |
|---|---|---|
| Planning | [`mattpocock/skills`](https://github.com/mattpocock/skills): grill, spec, tickets, triage | Settles what to build before an agent writes code |
| Building | [`michael-denyer/pstack-claude`](https://github.com/michael-denyer/pstack-claude), a port of [`cursor/plugins`](https://github.com/cursor/plugins): pstack's poteto mode and its playbooks | One way to build, prove and open a pull request |
| Commit gate | A git pre-commit hook that checks format and lint on the staged files | Failing code stops at the commit |
| Quality gate | One command for types, lint and format, tests, and dead code, the same locally and in CI | One answer to "is it done?" |
| Secret safety | An environment schema read through varlock, and secretlint and varlock on the staged files | Agents get the variable names, not the values, and a commit holding a secret is refused. Nothing stops an agent that opens an env file anyway |
| Supply-chain defaults | The package manager's own settings, a cooldown on dependency update pull requests, and CI actions pinned to full commits | A package published in the last 3 days, or an install script you haven't approved, doesn't run unnoticed |
| Closed design system | ESLint rules over Tailwind classes, color literals and inline styles, run by the quality gate | The UI is built only from the theme's tokens and shared components |
| Worktrees | Two scripts that create and tear down a worktree | Each agent works in its own checkout, and teardown never deletes work that isn't merged |
| Optional packs | UI, security, infrastructure and research skills, listed in [`catalog.json`](skills/metastack/catalog.json) with each pin and the reason for each skill | Offered only when the repository calls for them; research only on request |
| Evals | Real agent runs before each release | Measure whether the bootstrap works on sample repositories and whether an agent follows the guide |

## Turning it off

To turn off one module or guardrail, ask your agent to change your Metastack preferences. The installer removes that module's files you haven't edited and its entries in the manifest, and lists every leftover, such as an edited file or a hook runner line, for the agent to clear. Existing worktrees stay when you turn worktrees off.

Metastack has no command that removes it from a repository yet.

## Why this exists

I spent about a year building and rebuilding my setup for coding agents, across several projects at once. Metastack is where that work ended up, in one repository instead of scattered across many.

Most of it is other people's work. My part is choosing the pieces, making them work together, and adding checks for the problems I kept hitting. If you haven't put that time in, you can start from where I ended up.

I built Metastack to run my own projects on, so it changes when my process does. Models and tools keep changing, and Metastack will change with them. You get those changes through an update.

## Contributing and releases

Issues and pull requests are welcome. I decide what goes in by what works in my own projects, so open an issue before a large change. [RELEASING.md](RELEASING.md) lists the checks a release must pass. [docs/adr/](docs/adr) records the design decisions. [GLOSSARY.md](GLOSSARY.md) defines the terms.

## License

[MIT](LICENSE)
