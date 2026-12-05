# Public from day one

`metastack` is built for outside maintainers from its first release, not proven privately and published later. Four things follow.

- **The opinions are stated up front.** The workflow is built on `mattpocock/skills` for planning and `pstack` for building. The front page says so before anyone installs.
- **Personal preferences are interview answers.** Anything that is one maintainer's taste, such as who approves a commit or a merge, is asked during bootstrap and recorded in the **Manifest**. None of it is baked into a **metastack Managed File**.
- **v1 runs on macOS, Linux and WSL.** Nothing `metastack` commits is a symlink. A native Windows shell is out of scope.
- **Releases are versioned, with a changelog an agent can read,** because strangers will run an **Update** across revisions the author never tested together.

## Considered Options

- **Author's repositories first, publish later:** Not chosen. Designing for outsiders from the start keeps one person's preferences out of the **metastack Managed Files**, where they would be hard to remove later.
- **A neutral workflow with no named packs:** Rejected. The curation is the product (ADR 0002).

## What others do

- Rails states its opinions as the product: ["The menu is omakase"](https://rubyonrails.org/doctrine).
- macOS, Linux and WSL is a common support line for shell-based developer tools, for example [Homebrew](https://docs.brew.sh/Homebrew-on-Linux).
