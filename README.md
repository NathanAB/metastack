# Metastack

Metastack sets up one repository so coding agents can work on it safely. It installs a set of reviewed agent skills, a workflow guide that tells an agent how work moves from plan to merged pull request, and optional checks that block bad commits. It works with any coding agent that reads `AGENTS.md` and skills, such as Claude Code, Codex or Cursor.

Metastack calls this setup the repository's engineering system. The one stack its release checks run end to end is the tested environment. [GLOSSARY.md](GLOSSARY.md) defines each term this page uses.

## Is it for you?

- **A new project.** The best fit.
- **An existing project with little or no agent setup.** It works. Metastack keeps your instruction files, your hook runner and your existing lint violations as they are.
- **An existing project with a lot of its own agent rules and skills.** Probably not. You would be running two systems.

Metastack is opinionated, and the workflow is mine. It fits you if you agree with the approach. Every [guardrail](GLOSSARY.md) is optional, and the setup asks about your stack and tools before it writes anything.

I mostly build for the web on Node and Bun, and Metastack leans that way. TypeScript, Bun, Vite and shadcn is the one stack I test end to end. On any other stack, Metastack fits its checks to the tools the repository already uses and labels the result adapted, so you know it is less tested.

[NEED: one sentence on how the Rust fixture run went]

## What Metastack believes

- **Everything lives in the repository.** Metastack never reads or writes your global agent folders. A teammate who clones the repository gets the same setup.
- **Compose good packs instead of writing new ones.** Metastack picks skills from existing packs, pins each one to a commit it reviewed, and adds only the rules that join them.
- **A check is listed only once it is proven.** Before Metastack lists one as enforced, it plants a real violation, runs the check, and records that the check refused it.
- **Your files stay yours.** An update replaces only the files Metastack owns. It never changes a file you own, never overwrites a file you edited, and never removes a skill you added.
- **One reviewable change.** A bootstrap or an update lands as one commit that you can read and revert.

## The packs the workflow is built on

| Pack | Source | When it is installed |
| --- | --- | --- |
| Planning: grill a plan, write the spec and tickets, triage issues | [`mattpocock/skills`](https://github.com/mattpocock/skills) | Always |
| Building: pstack's poteto mode, with playbooks for features, bugs, reviews and pull requests | [`michael-denyer/pstack-claude`](https://github.com/michael-denyer/pstack-claude), a port of [`cursor/plugins`](https://github.com/cursor/plugins) | Always |
| UI: visual design, interface copy, motion and shadcn's rules | `anthropics/skills`, `Leonxlnx/copy-taste`, `lottiefiles/motion-design-skill`, `shadcn-ui/ui` | When a package has a UI |
| Security: security audits and dependency risk | `cloudflare/security-audit-skill`, `trailofbits/skills` | When the repository runs a service |
| Infrastructure: Terraform and Docker | `hashicorp/agent-skills`, `docker/skills` | When the repository uses them |
| Research corpus: cited evidence kept in the repository | `nathanab/corpus-skill` | On request |

You see the list before anything is installed and can add or drop any skill. [`catalog.json`](skills/metastack/catalog.json) holds each pin and the reason for each skill.

## What Metastack installs

The core is always on:

- `AGENTS.md`, the root map. It points agents to the rest and lists each rule with what enforces it.
- `docs/agents/CODING-STANDARDS.md`, the judgment calls a reviewer checks.
- `docs/agents/WORKFLOW.md`, the workflow guide. It joins the packs into one flow, states who approves a commit and a merge, and sizes the process to the risk of the change.

You own `AGENTS.md` and the coding standards after bootstrap. Metastack owns the workflow guide and replaces it on each update.

Each module is optional, and the bootstrap interview asks about each one that fits the repository:

| Module | What it does | Guardrail |
| --- | --- | --- |
| Commit gate | Refuses a commit when a staged file fails format or lint. | Yes |
| Quality gate | Runs types, lint and format, tests, and dead-code checks as one command, the same locally and in CI. | Yes |
| Closed design system | Makes the UI take every color, spacing step and radius from one token source, and every control from the shared components. The quality gate refuses a hardcoded value and names the token to use. Offered only when a package has a UI. | Yes |
| Secret safety | Declares the environment in a schema, lets agents inspect it with secret values hidden, and refuses a commit that holds a credential or one of the repository's own secret values. | Yes |
| Supply-chain defaults | Refuses package releases from the last 3 days, blocks install scripts you haven't approved, delays dependency update pull requests by 7 days, and pins every CI action to a full commit. | Yes |
| Worktrees | One command makes a ready worktree for each change. One teardown command removes the finished ones and keeps any that hold work or are in use. | No |

## Every guardrail is optional and proven

You choose each guardrail in the interview. When you turn one on, the installer plants a violation of each kind the guardrail covers, runs it, and requires a refusal that names the file and the fix. It records that result as the guardrail's proof in `.metastack/manifest.json`. Every update runs each proof again and drops a guardrail that no longer blocks. The root map lists only proven guardrails.

## Requirements

- macOS, Linux, or Windows through WSL. A native Windows shell isn't supported.
- Git and Node.js 22.20 or later.
- A coding agent that can run skills.

## Install

From the root of your repository, run:

```sh
npx skills add NathanAB/metastack
```

Don't add `-g`: Metastack installs into the repository only. Then ask your agent to set up Metastack. It inspects the repository, asks you one round of questions, writes the files, and shows you one commit to approve.

To install a fixed release, add its tag: `npx skills add NathanAB/metastack#v0.1.0`.

## Update

Update the skill, then ask your agent to update Metastack:

```sh
npx skills update metastack
```

The agent shows what changed since the revision your repository records, from [the changelog](skills/metastack/CHANGELOG.md). It stops on any file Metastack owns that you edited and asks whether to keep yours.

## Why this exists

I've spent about a year building and rebuilding my own setup for working with coding agents. It was trial and error, and I redid much of it each time the models changed. Metastack is where that work ended up.

Most of it is other people's work. I'm not trying to reinvent the wheel. The planning skills come from [`mattpocock/skills`](https://github.com/mattpocock/skills), the building skills from [`michael-denyer/pstack-claude`](https://github.com/michael-denyer/pstack-claude), and the checks run on standard tools. My part is choosing the pieces and making them work together. I also added checks for the problems I kept hitting, such as a commit that fails lint or carries a secret.

I don't claim to know best. I have hit a lot of these problems already, and if you haven't put that time in, you can start from where I ended up.

I also built it for myself. I work on several projects at once, and my agent setup was scattered across repositories and my global config. Every change left something to clean up somewhere else. Now it lives in one repository, and I update each project from there.

## Where it's going

I built Metastack to run my own projects on, so it changes when my process does. Models and tools keep changing, and I'll keep changing Metastack with them for as long as I work in software. I decide what goes in by what works in my own projects. If you install it, you get those changes through an update.

## Contributing and releases

[RELEASING.md](RELEASING.md) lists the checks a release must pass. [docs/adr/](docs/adr) records the design decisions.

## License

[MIT](LICENSE)
