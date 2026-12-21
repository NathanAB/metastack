# <Repository name>

<What this repository is, in one or two sentences.>

## Metastack setup

<One of these two lines: the first when `.metastack/manifest.json` says Metastack is tested on this stack, the second otherwise.>
Metastack is tested end to end on this repository's stack: TypeScript + Bun + Vite + shadcn.
Metastack's setup here is fitted to <stack>. Each guardrail turned on was proven in this repository.

The skills, the workflow guide and the commit checks come from Metastack on your machine. On a machine without it, run `npx skills add NathanAB/metastack -g`, then `node ~/.agents/skills/metastack/scripts/metastack.mjs setup`.

## Where things are

- [Coding standards](docs/agents/coding-standards.md): the judgment calls a reviewer checks on every change.
<One line for each that exists: the glossary, the decision records, each package of a monorepo, the closed design system's token source and shared components, and each instruction file the repository keeps (not one reduced to an import line). Each line names the path and when to read it, never the rules it holds.>

## Rules and what enforces them

A rule a tool enforces names that tool. A rule nothing enforces yet says so.

| Rule | What enforces it |
| --- | --- |
<The rows of the rules.md of each option turned on, in the order Metastack lists them.>
