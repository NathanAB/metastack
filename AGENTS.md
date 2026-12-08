# Metastack

Metastack sets up one repository so coding agents can work on it safely: reviewed agent skills, a workflow guide, and optional Guardrails that are each proven to block. This repository holds the Bootstrap Skill, the Installer, the Catalog and the Metastack Modules.

## Metastack setup

Metastack's setup here is fitted to JavaScript modules on Node with npm and no dependencies. Metastack has not run this stack end to end, so each guardrail turned on is proven in this repository instead.

## Where things are

- [Workflow guide](docs/agents/WORKFLOW.md): read it before you start any change. Building starts in poteto mode; the guide says how much ceremony a change gets, which skill wins where two overlap, when to suggest a skill only the maintainer can start, and who approves what. Metastack replaces it on each Update, so change this file or the coding standards instead.
- [Coding standards](docs/agents/CODING-STANDARDS.md): the judgment calls a reviewer checks on every change.
- [Glossary](GLOSSARY.md): read it before you name anything in code, tests, issues or decision records. Its terms are internal: nothing a user of Metastack reads uses them.
- [Decision records](docs/adr/): read the ones that touch the area you change.
- [The shipped skill](skills/metastack/): the Bootstrap Skill, the Installer, the Catalog and the modules. Read its `SKILL.md` before changing how a bootstrap or an Update runs.
- [Releasing](RELEASING.md): read it before cutting a release or adding a release check.
- [Evals](evals/): read the README of the eval you change. They cost tokens, so run them only when the change touches what they check.

## Rules and what enforces them

A rule a tool enforces names that tool. A rule nothing enforces yet says so.

| Rule | What enforces it |
| --- | --- |
| A Metastack Managed File changes only through an Update | The Installer stops an Update on any Managed File edited since it was recorded, and shows the difference |
| Commits and merges wait for the approval the workflow guide names | Nothing yet: the workflow guide states it |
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
