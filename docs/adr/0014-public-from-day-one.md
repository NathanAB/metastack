# Public from day one

Metastack is built for outside maintainers from its first release, not proven privately and published later. Four things follow.

- **The opinions are stated up front.** The workflow is built on `mattpocock/skills` for planning and `pstack` for building. The front page says so before anyone installs.
- **Personal preferences are interview answers.** Anything that is one maintainer's taste, such as who approves a commit or a merge, is asked during bootstrap and recorded in the **Manifest**. None of it is baked into a **Metastack Managed File**.
- **v1 runs on macOS, Linux and WSL.** A native Windows shell is out of scope, so committed skill folders keep the links the skills CLI makes: each skill's files are committed once under `.agents/skills/`, and the other skill folders link to them. An earlier rule that nothing committed is a symlink was dropped: it guarded a platform this version doesn't support, and it committed every skill twice.
- **Releases are versioned, with a changelog an agent can read,** because strangers will run an **Update** across revisions the author never tested together.

## Considered Options

- **Author's repositories first, publish later:** Not chosen. Designing for outsiders from the start keeps one person's preferences out of the **Metastack Managed Files**, where they would be hard to remove later.
- **A neutral workflow with no named packs:** Rejected. The curation is the product (ADR 0002).

## What others do

- Rails states its opinions as the product: ["The menu is omakase"](https://rubyonrails.org/doctrine).
- macOS, Linux and WSL is a common support line for shell-based developer tools, for example [Homebrew](https://docs.brew.sh/Homebrew-on-Linux).
