# <Repository name>

<What this repository is, in one or two sentences.>

## Metastack setup

<One of these two lines: the first when `.metastack/manifest.json` says Metastack is tested on this stack, the second otherwise.>
Metastack is tested end to end on this repository's stack: TypeScript + Bun + Vite + shadcn.
Metastack's setup here is fitted to <stack>. Metastack has not run this stack end to end, so each guardrail turned on is proven in this repository instead.

## Where things are

- [Workflow guide](docs/agents/WORKFLOW.md): read it before you start any change. Building starts in poteto mode; the guide says how much ceremony a change gets, which skill wins where two overlap, when to suggest a skill only the maintainer can start, and who approves what. Metastack replaces it on each Update, so change this file or the coding standards instead.
- [Coding standards](docs/agents/CODING-STANDARDS.md): the judgment calls a reviewer checks on every change.
<One line for each that exists: the glossary, the decision records, each package of a monorepo, the closed design system's token source and shared components, and each instruction file the repository keeps (not one reduced to an import line). Each line names the path and when to read it, never the rules it holds.>

## Rules and what enforces them

A rule a tool enforces names that tool. A rule nothing enforces yet says so.

| Rule | What enforces it |
| --- | --- |
<The rows of the rules.md of each option turned on, in the order Metastack lists them.>
