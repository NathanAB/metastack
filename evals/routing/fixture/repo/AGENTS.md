# pricing

Price helpers for the shop's checkout, in plain Node with no dependencies.

## Metastack setup

Metastack's setup here is fitted to plain Node with `node --test`. Each guardrail turned on was proven in this repository.

The skills, the workflow guide and the commit checks come from Metastack on your machine. On a machine without it, run `npx skills add NathanAB/metastack -g`, then `node ~/.agents/skills/metastack/scripts/metastack.mjs setup`.

## Where things are

- [Coding standards](docs/agents/coding-standards.md): the judgment calls a reviewer checks on every change.
- `src/`: the price helpers. `test/`: their tests, run with `npm test`.

## Rules and what enforces them

A rule a tool enforces names that tool. A rule nothing enforces yet says so.

| Rule | What enforces it |
| --- | --- |
| Commits and merges wait for the approval Metastack's workflow guide names | Nothing yet: the workflow guide, which Metastack keeps on each machine it is set up on, states it |
