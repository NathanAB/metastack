# 01: Install one metastack Managed File and Update it

**What to build:** The thinnest complete path through install and **Update**, so the riskiest promise is proven first. A maintainer installs `metastack` with one skill command, runs the **Bootstrap Skill** in a repository, and gets the core of the workflow guide as a **metastack Managed File** plus a committed **Manifest**. Running it again against a newer `metastack` revision shows what changed and replaces the file. If the maintainer edited the file in between, the **Update** stops on it, shows the difference, and lets them take the new one or keep theirs as a **Repo-owned File**.

**Blocked by:** None (can start immediately)

**Status:** draft, awaiting approval

- [ ] `metastack` installs as a skill package with the skills CLI on macOS and Linux, and the **Bootstrap Skill** is discoverable afterwards.
- [ ] Bootstrapping a repository with a clean tree leaves the workflow guide's core and a **Manifest** that records the `metastack` revision, the file and its fingerprint.
- [ ] Bootstrapping with uncommitted changes either stops with a clear message or moves onto a fresh branch; the result is always one revertible change.
- [ ] Running the **Installer** twice with the same **Manifest** and revision produces byte-identical files.
- [ ] An **Update** to a newer revision prints what changed since the applied revision, replaces the **metastack Managed File**, and records the new revision and fingerprint.
- [ ] An **Update** over a locally edited **metastack Managed File** changes nothing in that file until the maintainer chooses; choosing "keep mine" marks it **Repo-owned** in the **Manifest** and later **Updates** leave it alone.
- [ ] No file outside the target repository is written, and no global agent folder is read, during bootstrap or **Update**.
- [ ] The **Installer**'s behavior above is checked without an agent.
