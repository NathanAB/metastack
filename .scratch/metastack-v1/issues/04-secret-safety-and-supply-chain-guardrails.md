# 04: Secret safety and supply-chain Guardrails

**What to build:** Two more **Guardrails**, offered when the repository's traits call for them. Secret safety, built on `varlock`: environment variables are declared in a schema, agents see redacted values only, and a staged secret stops the commit. Supply-chain defaults fitted to the repository's package manager and CI: a waiting period before a new release can be installed, install scripts blocked, a cooldown on dependency updates, and CI actions pinned to exact commits. Each enabled one carries a **Guardrail Proof**.

**Blocked by:** 03: Commit gate and quality gate, each with a Guardrail Proof

**Status:** draft, awaiting approval

- [ ] Secret safety is offered only when the repository uses environment secrets; supply-chain defaults are offered for the package manager and CI actually in use.
- [ ] With secret safety on, staging a planted secret and committing is refused, with a message naming what to do instead.
- [ ] With secret safety on, the documented way for an agent to inspect the environment shows no raw secret value, and the workflow guide tells agents not to read raw env files.
- [ ] With supply-chain defaults on, installing a package released inside the waiting period is refused, and a package's install script does not run.
- [ ] CI actions introduced or touched by bootstrap are pinned to exact commits.
- [ ] Each enabled **Guardrail** has a **Guardrail Proof** in the **Manifest** and a row in the root map's table.
- [ ] Where a package manager or CI provider has no such setting, bootstrap says which protection is unavailable and does not list it as enforced.
