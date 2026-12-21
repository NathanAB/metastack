# Metastack

Metastack sets a machine up once so coding agents can work safely in every repository on it: reviewed agent skills, a workflow guide and git hooks for the machine, and in each repository optional Guardrails that are each proven to block. This repository holds the Bootstrap Skill, the Machine Setup, the Hook Dispatcher, the Installer, the Catalog and the Metastack Modules. [ADR 0016](docs/adr/0016-installed-once-per-machine.md) says what lives on the machine and what in a repository.

## Metastack setup

The skills, the workflow guide and the git hooks come from Metastack on your machine, and the guide is already in your instructions. On a machine without it, run `npx skills add NathanAB/metastack -g`, then `node ~/.agents/skills/metastack/scripts/metastack.mjs setup`.

Metastack's setup here is fitted to JavaScript modules on Node with npm and no dependencies. No optional guardrail is turned on.

## Who approves what

This repository sets its own rule, which wins over the workflow guide's:

- **Commits.** An agent commits only after the maintainer says to, for example "commit" or "ship it". One approval covers the work in front of it, not later commits.
- **Merges.** A change merges only after the maintainer approves the merge.

## Where things are

- [Coding standards](docs/agents/coding-standards.md): the judgment calls a reviewer checks on every change.
- [Glossary](GLOSSARY.md): read it before you name anything in code, tests, issues or decision records. Its terms are internal: nothing a user of Metastack reads uses them.
- [Decision records](docs/adr/): read the ones that touch the area you change.
- [The shipped skill](skills/metastack/): the Bootstrap Skill, the Installer, the Catalog and the modules. Read its `SKILL.md` before changing how a bootstrap or an Update runs. `scripts/hook.mjs` runs on every commit in every repository on a machine: a fault in it must never stop git, and each git process it starts is paid on every commit.
- [Releasing](RELEASING.md): read it before cutting a release or adding a release check.
- [Evals](evals/): read the README of the eval you change. They cost tokens, so run them only when the change touches what they check.

## Rules and what enforces them

A rule a tool enforces names that tool. A rule nothing enforces yet says so.

| Rule | What enforces it |
| --- | --- |
| What the Machine Setup writes on a machine changes only through the Machine Setup or an Update, and a shared file only between Metastack's markers | `npm test` (`test/machine.test.mjs`) for the scripts. On a machine, `metastack check` names a part that was changed by hand; nothing stops the edit |
| Nothing a repository needs from Metastack is a file on a branch or a step taken in a checkout, apart from the Manifest | Nothing yet: [ADR 0016](docs/adr/0016-installed-once-per-machine.md) states it |
| Commits and merges wait for the approval "Who approves what" names | Nothing yet: this file states it |
| Every change passes the test suite before it merges | CI runs every test file on every pull request, on Ubuntu and macOS, split across four jobs. Nothing runs it before a commit |
| A release carries a passing line from every release check, and every risk the spec names has a check | `npm test` (`test/release.test.mjs`, `test/routing-release.test.mjs`) |
| No glossary term reaches a user: not in what the scripts print, a file written into a repository, the changelog or the README | `npm test` (`test/plain-words.test.mjs`). The bootstrap eval's `plain-words` check covers what the agent says. Nothing checks the skill's other messages |
| Write the product name as "Metastack" in prose; paths, `name: metastack` and the `metastack:` error prefix stay lowercase | Nothing yet |

## Agent skills

### Issue tracker

Issues and specs live in this repository's GitHub Issues. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels, each named as its role. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repository root. See `docs/agents/domain.md`.
