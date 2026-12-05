# Tested Environments for named stacks, Adapted Engineering Systems for the rest

Each **metastack Module** is written as a principle that applies to any stack. On top of that, `metastack` names **Tested Environments**: stacks on which its own release checks run a complete **Engineering System** end to end. v1 has one: TypeScript + Bun + Vite + shadcn. A repository on any other stack gets an **Adapted Engineering System**, worked out by the **Bootstrap Skill** from the principles.

The **Manifest** and the root map say which of the two a repository has. Either way, every enabled **Guardrail** carries a **Guardrail Proof** (ADR 0012), so an **Adapted Engineering System** is unverified ahead of time by `metastack` but proven in the repository.

## Considered Options

- **Tested Environments only, refuse other stacks:** Rejected. The principles carry across stacks, and an agent can fit them.
- **Principles only, no Tested Environment:** Rejected. Nothing would be verified before a maintainer runs it.
- **Claim every stack works, without the label:** Rejected. `metastack` can only vouch for what its release checks run.

## What others do

- Rust's [platform support tiers](https://doc.rust-lang.org/rustc/platform-support.html) draw the same line: some targets are tested on every change and guaranteed to work, others are expected to work and labelled as such.
