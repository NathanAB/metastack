# Metastack

Metastack sets up a repository for working with coding agents. You get a workflow for planning and building, skills pinned to reviewed commits, and guardrails that are each proven to block before they count.

It is built for one person running two or three agents and staying close to the work.

**Status: 0.1.0.** One maintainer. Tested end to end on one stack and with one agent, Claude Code. The skills also install to `.agents/skills`, the folder other agents read, and I haven't run those agents.

## A rule that matters is a check

Instructions get skipped. So in Metastack, a rule an agent must never break is a check that refuses the action and names the fix:

```console
$ git commit -m "Add service config"
…
…/config.txt
  1:6  error  [BasicAuth] found basic auth credential: ****************************************************  @secretlint/secretlint-rule-preset-recommend > @secretlint/secretlint-rule-basicauth

✖ 1 problem (1 error, 0 warnings, 0 infos)
Secret safety: a staged file named above holds a secret. Unstage it, move the value into .env.local (git ignores it) and declare its name in .env.schema with @sensitive, then read it from the environment. If the value is a real key, rotate it: it may already be in a local commit.
metastack: commit refused by the secret-safety check. Fix what it names above, stage the fix, and commit again.
```

That is real output, trimmed. At setup, Metastack plants a violation like this one for each guardrail you turn on and confirms the check refuses it. Every guardrail is optional and proven: you choose each one, and a guardrail without a proof isn't listed as enforced. Each update runs the proofs again.

## Is it for you?

- **A new project.** The best fit.
- **An existing project with little or no agent setup.** It works. Metastack keeps your instruction files, hook runner and existing lint violations as they are.
- **An existing project with a lot of its own agent rules and skills.** Probably not. You would be running two systems.

Metastack is not a software factory. You answer the planning questions, approve the spec and tickets, and by default approve each commit and merge. If you want to hand a task off and come back when it's done, look elsewhere.

It is opinionated, and the workflow is mine. I test one stack end to end, the tested environment: TypeScript, Bun, Vite and shadcn. On any other stack, Metastack fits its checks to the tools the repository already uses and labels the result adapted. In the one run I've made on a Rust repository, setup read the stack correctly and kept the repository's own rules, and no guardrail was fitted or proven there. Treat other stacks as untested.

## How work moves

1. **Plan.** For anything bigger than one session, you start a grill. The agent questions the plan against your glossary and decision records, then writes a spec and tickets. You approve both in one stop.
2. **Build.** The agent builds each ticket in pstack's poteto mode, which takes it from the first change, through proof that it works, to an open pull request.
3. **Review.** The agent reviews the whole change before it asks you to.
4. **Merge.** Nothing merges until you approve it.

A typo or a fix of a few lines skips the planning. A change that touches money, secrets or access control skips nothing.

The workflow guide Metastack writes, `docs/agents/WORKFLOW.md`, tells the agent all of this, and which skill wins where two overlap.

## What's in it

Skills come from the people who maintain them. Metastack installs them with the [skills CLI](https://www.npmjs.com/package/skills), each pinned to a reviewed commit. You see the list before anything is installed and can add or drop any skill. [`catalog.json`](skills/metastack/catalog.json) holds each pin and the reason the skill was chosen.

| Skill pack | From | What it's for |
|---|---|---|
| Planning | [`mattpocock/skills`](https://github.com/mattpocock/skills) | Grill a plan, write the spec and tickets, triage issues |
| Building | [`michael-denyer/pstack-claude`](https://github.com/michael-denyer/pstack-claude), a port of [`cursor/plugins`](https://github.com/cursor/plugins) | pstack's playbooks for features, bugs and reviews, through opening a pull request |
| UI, security, infrastructure, research | Listed in the catalog | Offered when the repository calls for them. Research only on request |

Each module is offered at setup. Decline one and nothing of it is written.

| Module | What it does | Built on |
|---|---|---|
| Commit gate | Refuses a commit when a staged file fails format or lint | A git hook and lint-staged. Your own hook runner stays in charge if you have one |
| Quality gate | One command for types, lint and format, tests, and dead code, the same locally and in CI | On the tested environment: `tsc`, ESLint, Prettier, `bun test` and knip |
| Secret safety | Agents read your environment through a tool that redacts secret values, and a commit holding a credential is refused | varlock and secretlint |
| Supply-chain defaults | A release younger than 3 days doesn't install, install scripts run only for packages you approved, and CI actions are pinned to a full commit | The package manager's own settings, and a 7-day cooldown on your update bot |
| Closed design system | Refuses a hardcoded color, an inline style or an arbitrary value, and names the token to use. Offered only when a package has a UI | ESLint rules over Tailwind classes, run by the quality gate |
| Worktrees | One command makes a ready worktree for each change. Teardown removes the finished ones and never deletes work that isn't merged | Git worktrees and two scripts |

## What it leaves alone

- **Your files stay yours.** Metastack records what it wrote. An update replaces only those files, stops when you have edited one, and never removes a skill you added.
- **Everything lives in the repository.** Metastack never reads or writes your global agent folders. A bootstrap or an update lands as one commit you can review and revert.

## Install

You need macOS, Linux, or Windows through WSL, with Git and Node.js 22.20 or later. A native Windows shell isn't supported.

From the root of your repository, without `-g`:

```sh
npx skills add NathanAB/metastack
```

Then ask your agent to set up Metastack. It inspects the repository, asks you one round of questions, writes the files, proves each guardrail, and shows you one commit to approve. That commit adds:

- `AGENTS.md`, the root map: where things are, and each rule beside what enforces it. If you already have one, the agent adds to it.
- `docs/agents/WORKFLOW.md` and `docs/agents/CODING-STANDARDS.md`.
- The skills, in `.agents/skills` and `.claude/skills`, with their pins in `skills-lock.json`. You choose whether the skill folders are committed or git-ignored.
- `.metastack/manifest.json`: what Metastack wrote and which guardrails are proven.
- The files for each module you turned on, such as `.githooks/pre-commit`.

To install a fixed release, add its tag: `npx skills add NathanAB/metastack#v0.1.0`.

## Update

Update the skill, then ask your agent to update Metastack:

```sh
npx skills update metastack
```

The agent shows what changed since the revision your repository records, from [the changelog](skills/metastack/CHANGELOG.md).

## Turning it off

To turn off a module, ask your agent to change your Metastack preferences. The installer removes the files it wrote for that module and lists what is left for the agent to clear, such as a script line in `package.json`.

There is no single command that removes Metastack yet. It writes only inside the repository, so you can remove it by reverting the bootstrap commit or deleting what that commit added.

## Why this exists

I spent about a year building and rebuilding my setup for coding agents, across several projects at once. Metastack is where that work ended up, in one repository instead of scattered across many.

Most of it is other people's work. My part is choosing the pieces, making them work together, and adding checks for the problems I kept hitting. If you haven't put that time in, you can start from where I ended up.

I built Metastack to run my own projects on, so it changes when my process does. Models and tools keep changing, and Metastack will change with them. You get those changes through an update.

## Contributing

Issues and pull requests are welcome. I decide what goes in by what works in my own projects, so open an issue before a large change. [RELEASING.md](RELEASING.md) lists the checks a release must pass, [docs/adr/](docs/adr) records the design decisions, and [GLOSSARY.md](GLOSSARY.md) defines the terms.

## License

[MIT](LICENSE)
