# 08: Closed Design System

**What to build:** The UI **Guardrail**. When a repository or a monorepo package has a user interface, bootstrap offers the **Closed Design System**, switched on unless the maintainer declines: one token source, reusable components with no arbitrary styling escape hatch, and a fast check wired into the quality gate whose failures name the token or component to use instead. On the **Tested Environment** it comes as a known-good setup. On any other UI stack the agent fits it from the principles. Either way the agent plants violations and shows each one blocked. On a repository with existing screens, a baseline gates new and changed UI code at once without a rewrite.

**Blocked by:** 03: Commit gate and quality gate, each with a Guardrail Proof; 06: Catalog and Upstream Skills

**Status:** draft, awaiting approval

- [ ] A repository or package without a UI is not offered this **Guardrail** and gets none of its files.
- [ ] With a UI, it is on by default and the maintainer can decline it; declining leaves nothing behind.
- [ ] With it on, a hardcoded color, an inline style and a one-off component that duplicates an existing one each fail the quality gate, and each message names the token or component to use.
- [ ] Those three planted violations, at least, are recorded as the **Guardrail Proof**, and none of them remains in the tree afterwards.
- [ ] On the **Tested Environment**, the setup and its **Guardrail Proof** run in `metastack`'s release checks.
- [ ] On another UI stack, the fitted check is a **Repo-owned File**, the setup is labelled an **Adapted Engineering System**, and it carries the same **Guardrail Proof**.
- [ ] With a baseline, existing screens pass and a new violation in a new or changed file fails.
- [ ] The workflow guide says the **Closed Design System** wins over any design skill's own taste, and the UI skills from the **Catalog** are installed alongside it.
- [ ] The optional visual-restraint rules (each fact shown once, no decorative chrome) are added only when the maintainer picks them.
