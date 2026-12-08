# Every Guardrail is optional, and an enabled one is proven

The maintainer can decline any **Guardrail**. Defaults follow the repository's traits: a repository with a user interface gets the **Closed Design System** switched on unless the maintainer says no. Once a **Guardrail** is on, it must have a **Guardrail Proof**: planted violations, each shown to fail with a message naming the fix. The **Guardrail Proof** is recorded in the **Manifest**, and the root map lists a **Guardrail** as enforced only when it has one.

On a repository with existing violations, a **Guardrail** can start from a recorded baseline: what is already there passes, and anything new is blocked.

The promise Metastack makes is therefore: each **Guardrail** is optional, and one you turn on is proven to block, or reported as not enforced. A **Guardrail** that can't be proven yet, such as one whose tool isn't installed, doesn't stop the bootstrap: the closing report names it and what the maintainer does to finish it, and the root map leaves it out until a later run proves it. That holds on any stack.

## Considered Options

- **Mandatory Closed Design System for UI repositories (the earlier design):** Dropped. It contradicted **Metastack Modules** being opt-in, and a maintainer can't be made to keep it.
- **Encourage good practice without enforcing it:** Rejected. Agents ignore a design doc and drift into one-off components and inline styles, which is why the **Guardrail** exists. Advice is what the skills already give.
- **Enforce without a Guardrail Proof:** Rejected. A check that misses violations looks the same as one that catches them, until it matters.

## What others do

- Every ESLint rule ships with cases that must fail, run through [RuleTester](https://eslint.org/docs/latest/integrate/nodejs-api#ruletester). A **Guardrail Proof** asks the same of every **Guardrail**.
- Mutation testing, as in [Stryker](https://stryker-mutator.io), plants breaks to learn whether the checks notice.
- ESLint's [bulk suppressions](https://eslint.org/docs/latest/use/suppressions) are the stock form of a baseline: old violations recorded, new ones blocked.
