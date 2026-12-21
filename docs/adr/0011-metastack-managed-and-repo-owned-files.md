# Two kinds of files: Metastack Managed and Repo-owned

Changed by [ADR 0016](0016-installed-once-per-machine.md): a repository holds no **Metastack Managed File** any more. What Metastack owns and replaces is on the machine, and every file it leaves in a repository is **Repo-owned**.

Every file Metastack leaves in a repository is one of two kinds, and the **Manifest** says which.

- A **Metastack Managed File** depends only on the Metastack revision and the choices in the **Manifest**. The **Manifest** records its fingerprint. An **Update** replaces it.
- A **Repo-owned File** is written once, fitted to the repository, and never changed by Metastack again. When a later revision has something better for it, the **Update** shows the maintainer the note and leaves the edit to them.

No file is both. Whatever differs between repositories lives in a **Repo-owned File** or in the **Manifest**'s choices, and the **Metastack Managed Files** read it from there.

An **Update** never overwrites a **Metastack Managed File** someone has edited. When the file no longer matches its recorded fingerprint, the **Update** stops for that file, shows the difference, and the maintainer picks: take the new one, or keep theirs and make it **Repo-owned**.

**Upstream Skills** are tracked by the skills CLI's lockfile, not by Metastack. The **Manifest** only marks which skills Metastack installed, so an **Update** can remove one the **Catalog** dropped without touching a skill the maintainer added.

## Considered Options

- **No record, inspect and merge each time:** Rejected. Nothing tells a file Metastack wrote from one the maintainer wrote.
- **A Manifest over agent-tailored files (the earlier design):** Dropped. It recorded which **Metastack Modules** were on, but every file had been rewritten per repository, so there was no old version to compare the new one against.
- **Use Copier itself:** Not chosen. It solves a harder problem (merging local edits into a new template version) at the price of a Python tool in an install path that otherwise needs only the skills CLI. Forbidding edits to **Metastack Managed Files** removes the need for the merge.

## What others do

- [Copier](https://copier.readthedocs.io/en/stable/updating/) records the answers and the template version in the project, and updates by rendering the new version from the same answers. **Metastack Managed Files** follow that model, minus the merge.
- [shadcn/ui](https://ui.shadcn.com/docs) copies source into the repository, and the maintainer owns it from then on. **Repo-owned Files** follow that model.
- The [skills CLI](https://github.com/vercel-labs/skills) records each installed skill's source and content hash in a lockfile and has its own update and prune commands.
