# 06: Catalog and Upstream Skills

**What to build:** The curated skill set. `metastack` carries a **Catalog** of **Upstream Skills**: the planning and building packs at the core (`mattpocock/skills` and `pstack`), plus UI, security, infra, research and optional marketing packs, each with the skills chosen from it and the reason the rest are left out. During bootstrap the maintainer sees a short summary per pack, matched to the repository's traits, with the full list on request, and can add or drop skills. `metastack` installs the result into the project, runs each pack's own setup, and marks in the **Manifest** which skills it installed. An **Update** moves those to the revisions the new release reviewed and removes ones the **Catalog** has dropped.

**Blocked by:** 02: Inspect the repository, interview once, and write the root map

**Status:** draft, awaiting approval

- [ ] Every **Catalog** entry names its source, the chosen skills, the traits that call for it, and why overlapping or noisy skills are excluded.
- [ ] Every **Catalog** entry points at a reviewed revision of its source; bootstrap installs that revision even when the source has newer commits, and only a `metastack` release moves it.
- [ ] The `pstack` entry names the port `michael-denyer/pstack-claude` and records Cursor's `cursor/plugins` as the origin.
- [ ] A pack is offered only when the repository has the matching traits or the maintainer asks for it; a repository without a UI is offered no UI skills.
- [ ] The maintainer sees a pack-level summary first and can open and change the exact skill list before anything is installed.
- [ ] Skills are installed into the project only; the skills lockfile and the **Manifest** are committed; skill folders are committed or ignored according to the repository's existing habit, or the maintainer's answer.
- [ ] The **Manifest** marks the skills `metastack` installed, and a skill the maintainer installed on their own is not among them.
- [ ] `setup-matt-pocock-skills` and `setup-pstack` are run, not reimplemented; on an empty repository no verification skill is created yet.
- [ ] An **Update** moves `metastack`-installed skills to the new release's pinned revisions, removes one the **Catalog** dropped, and leaves a maintainer-added skill untouched.
- [ ] A check inside `metastack` confirms every **Catalog** entry still resolves at its pinned revision, reports any source that was renamed or removed, and lists the sources that have moved ahead of their pin; a release can't ship while an entry fails to resolve.
