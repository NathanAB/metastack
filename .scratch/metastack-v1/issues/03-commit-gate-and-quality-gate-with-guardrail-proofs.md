# 03: Commit gate and quality gate, each with a Guardrail Proof

**What to build:** The first two **Guardrails**, and with them the way every **Guardrail** is proven. A maintainer who turns them on gets a fast commit-time check on staged files (format and lint, with an optional type check) and one quality-gate command that runs the same locally and in CI: types, lint and format, tests, and dead code. Before bootstrap finishes, the agent plants violations, shows each one blocked with a message naming the fix, and records that **Guardrail Proof** in the **Manifest**. On a repository with existing violations, a baseline lets old code pass while new violations fail.

**Blocked by:** 02: Inspect the repository, interview once, and write the root map

**Status:** draft, awaiting approval

- [ ] Each **Guardrail** can be declined, and a declined one leaves nothing behind.
- [ ] On a repository with no hook runner, a commit with a badly formatted or lint-failing staged file is refused whoever runs the commit; a commit touching only other files is not slowed by it.
- [ ] On a repository that already has a hook runner, that runner is still in charge afterwards and its existing checks still run.
- [ ] One command runs all four checks, and CI runs that same command.
- [ ] Each enabled **Guardrail** has a **Guardrail Proof** in the **Manifest** listing the violations planted and the message each produced; the planted violations are gone from the tree afterwards.
- [ ] A **Guardrail** whose **Guardrail Proof** fails is not listed as enforced in the root map, and bootstrap says so.
- [ ] With a baseline, existing violations pass and a new violation of the same kind fails.
- [ ] On the **Tested Environment**, all of the above runs in `metastack`'s release checks; on any other stack, the gate uses the repository's own tools and still carries **Guardrail Proofs**.
- [ ] Every enabled **Guardrail** appears in the root map's "Rules and what enforces them" table.
