# metastack changelog

Newest revision first. The first `##` heading is the revision this copy of metastack applies. An Update prints every section above the revision a repository's Manifest records.

## 0.1.0

- First revision. Installs the core of the workflow guide at `docs/agents/WORKFLOW.md` as a metastack Managed File and records it in `.metastack/manifest.json`.
- Bootstrap inspects the repository, confirms its traits in one round, and asks who approves a commit and a merge. The Manifest records the traits per package, the choices, and whether the repository is on the Tested Environment or has an Adapted Engineering System. The workflow guide states the recorded approvals.
- Bootstrap writes two Repo-owned Files: the root map (`AGENTS.md`) with its "Rules and what enforces them" table, and the coding standards (`docs/agents/CODING-STANDARDS.md`).
