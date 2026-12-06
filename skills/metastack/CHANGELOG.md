# metastack changelog

Newest revision first. The first `##` heading is the revision this copy of metastack applies. An Update prints every section above the revision a repository's Manifest records.

## 0.1.0

- First revision. Installs the core of the workflow guide at `docs/agents/WORKFLOW.md` as a metastack Managed File and records it in `.metastack/manifest.json`.
- Bootstrap inspects the repository, confirms its traits in one round, and asks who approves a commit and a merge. The Manifest records the traits per package, the choices, and whether the repository is on the Tested Environment or has an Adapted Engineering System. The workflow guide states the recorded approvals.
- Bootstrap writes two Repo-owned Files: the root map (`AGENTS.md`) with its "Rules and what enforces them" table, and the coding standards (`docs/agents/CODING-STANDARDS.md`).
- Two optional Guardrails, each offered in the interview and each proven before bootstrap finishes. Once a clone's dependencies are installed, the commit gate refuses a commit whose staged files fail format or lint; `.githooks/pre-commit` is a metastack Managed File, and the repository's own hook runner stays in charge when it has one. The quality gate is one command for types, lint and format, tests, and dead code, run the same locally and in CI. On the Tested Environment both come as a known-good setup on the tools shadcn's Vite template ships; on any other stack they are fitted to the repository's own tools.
- The Installer runs each Guardrail Proof itself. Given what to plant (`--proof -`), it plants each violation, runs the Guardrail, requires a refusal naming the file and the fix, removes the plant and records the result in the Manifest. `--proof` alone and every Update replay recorded Proofs and drop those that no longer block, and `--rules` prints the root map's table rows, leaving out every Guardrail without a Proof. Each opt-in module is described by its `module.json`. Turning one off removes its unedited Managed Files and its entries in the Manifest, and names every leftover for the skill to clear.
