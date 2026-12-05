# 09: Public release

**What to build:** What a stranger needs to trust and adopt `metastack`, and the checks that let the author vouch for a release. A front page that states the opinions and what each **Guardrail** does before anyone installs. Versioned releases with a changelog an agent can read during an **Update**. Release checks that run the whole thing against fixture repositories, including an **Update** across two real revisions. And `metastack` used on itself and on one real UI repository.

**Blocked by:** 04: Secret safety and supply-chain Guardrails; 05: Worktree lifecycle; 07: Workflow guide and measured routing; 08: Closed Design System

**Status:** draft, awaiting approval

- [ ] The front page says, before the install command: which packs the workflow is built on, what each **metastack Module** and **Guardrail** does, that every **Guardrail** is optional and proven, which stack is a **Tested Environment**, and that v1 runs on macOS, Linux and WSL.
- [ ] Each release has a version and a changelog entry listing what changed in **metastack Managed Files**, in the **Catalog**, and any note meant for **Repo-owned Files**; an **Update** shows the entries between the applied revision and the new one.
- [ ] Release checks bootstrap four fixtures with a real agent and assert on the result: an empty repository on the **Tested Environment**, an existing repository with its own rules, hook runner and old violations, a monorepo with one UI package and one without, and a stack that is not a **Tested Environment**.
- [ ] Release checks bootstrap at the previous release, **Update** to the new one, and confirm **Repo-owned Files** are unchanged, an edited **metastack Managed File** is not overwritten, and a maintainer-added skill survives.
- [ ] Every risk in the spec's testing section is covered by at least one release check, and a release can't ship while one fails.
- [ ] `metastack`'s own repository is bootstrapped with `metastack`.
- [ ] One real repository on the **Tested Environment** is bootstrapped and taken through one **Update**, and what went wrong is fixed or filed.
