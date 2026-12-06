# metastack changelog

Newest revision first. The first `##` heading is the revision this copy of metastack applies. An Update prints every section above the revision a repository's Manifest records.

## 0.1.0

- First revision. Installs the core of the workflow guide at `docs/agents/WORKFLOW.md` as a metastack Managed File and records it in `.metastack/manifest.json`.
- Bootstrap inspects the repository, confirms its traits in one round, and asks who approves a commit and a merge. The Manifest records the traits per package, the choices, and whether the repository is on the Tested Environment or has an Adapted Engineering System. The workflow guide states the recorded approvals.
- Bootstrap writes two Repo-owned Files: the root map (`AGENTS.md`) with its "Rules and what enforces them" table, and the coding standards (`docs/agents/CODING-STANDARDS.md`).
- Bootstrap installs Upstream Skills from the Catalog (`catalog.json`): the planning pack `mattpocock/skills` and the building pack `pstack` (from the port `michael-denyer/pstack-claude`; Cursor's `cursor/plugins` is the origin), plus UI, security and infrastructure packs when the repository's traits call for them, and research and marketing on request. Each source is pinned to a commit this revision reviewed. The maintainer sees a summary per pack in the one confirmation round and can change the skill list. Each pack's own setup skill is run. The Manifest's `skills` key marks the skills metastack installed; `skills-lock.json` tracks their revisions.
- An Update moves metastack-installed skills to this revision's pins, removes any the Catalog dropped, and leaves skills the maintainer installed alone. It stops on a skill edited since metastack installed it, so the maintainer can take metastack's version or keep theirs.
- Each installed skill is checked against the content hash the Catalog recorded at review time. A run that fails puts the skill folders and `skills-lock.json` back as they were.
