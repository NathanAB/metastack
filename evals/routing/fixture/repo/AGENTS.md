# pricing

Price helpers for the shop's checkout, in plain Node with no dependencies.

## Engineering System

This repository has an Adapted Engineering System, fitted to plain Node with `node --test`. metastack has not run this stack end to end, so each enabled Guardrail is proven in this repository instead.

## Where things are

- [Workflow guide](docs/agents/WORKFLOW.md): read it before you start any change. Building starts in poteto mode; the guide says how much ceremony a change gets, which skill wins where two overlap, when to suggest a skill only the maintainer can start, and who approves what. metastack replaces it on each Update, so change this file or the coding standards instead.
- [Coding standards](docs/agents/CODING-STANDARDS.md): the judgment calls a reviewer checks on every change.
- `src/`: the price helpers. `test/`: their tests, run with `npm test`.

## Rules and what enforces them

A rule a tool enforces names that tool. A rule nothing enforces yet says so.

| Rule | What enforces it |
| --- | --- |
| A metastack Managed File changes only through an Update | The Installer stops an Update on any Managed File edited since it was recorded, and shows the difference |
| Commits and merges wait for the approval the workflow guide names | Nothing yet: the workflow guide states it |
