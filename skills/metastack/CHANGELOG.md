# metastack changelog

Newest revision first. The first `##` heading is the revision this copy of metastack applies. An Update prints every section above the revision a repository's Manifest records.

## 0.1.0

- First revision. Installs the core of the workflow guide at `docs/agents/WORKFLOW.md` as a metastack Managed File and records it in `.metastack/manifest.json`.
- Bootstrap inspects the repository, confirms its traits in one round, and asks who approves a commit and a merge. The Manifest records the traits per package, the choices, and whether the repository is on the Tested Environment or has an Adapted Engineering System. The workflow guide states the recorded approvals.
- Optional metastack Modules are offered in the interview and recorded in the Manifest. Each enabled module adds its own section to the workflow guide, and one turned on after bootstrap is set up the same way and adds its rows to the root map.
- The worktree module: `.metastack/worktree-create.mjs <name>` makes a ready-to-use worktree in `.worktrees/<name>` from the up-to-date default branch, with the local env files linked and the locked dependencies installed. `.metastack/worktree-teardown.mjs` lists the finished worktrees, and with `--apply` removes those that are clean, merged or squash-merged, and not in use. Turning the module off removes both scripts and leaves existing worktrees in place.
- Bootstrap writes two Repo-owned Files: the root map (`AGENTS.md`) with its "Rules and what enforces them" table, and the coding standards (`docs/agents/CODING-STANDARDS.md`).
- Two optional Guardrails, each offered in the interview and each proven before bootstrap finishes. Once a clone's dependencies are installed, the commit gate refuses a commit whose staged files fail format or lint; `.githooks/pre-commit` is a metastack Managed File, and the repository's own hook runner stays in charge when it has one. The quality gate is one command for types, lint and format, tests, and dead code, run the same locally and in CI. On the Tested Environment both come as a known-good setup on the tools shadcn's Vite template ships; on any other stack they are fitted to the repository's own tools.
- The interview's answers reach the Installer as `.metastack/answers.json`, passed with `--answers <file>`; the Installer reads the file and deletes it. `--answers -` on stdin still works.
- The Installer takes a Guardrail Proof with `--proof -` and records it in the Manifest, and `--rules` prints the root map's table rows, leaving out every Guardrail without a Proof. Each opt-in module is described by its `module.json`. Turning one off removes its unedited Managed Files and its entries in the Manifest, and names every leftover for the skill to clear.
