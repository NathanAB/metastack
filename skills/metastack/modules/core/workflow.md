# Workflow guide

This is how the maintainer works in every repository on this machine. A repository's own `AGENTS.md` adds to it, and wins where the two disagree. A repository set up with Metastack has `.metastack/manifest.json`, which lists the options turned on there.

## How work moves

{{metastack:plan}}
{{metastack:build}}
3. **Review** the whole change before asking a person to.
4. **Merge** once the change has the approval named in "Who approves what".

## Where the packs meet

The planning skills own what to build and why. pstack owns how it is built and proved. Where both have a habit for the same moment, this rule wins:

- **Specs and tickets say what, not how.** A spec holds outcomes a person can observe, policies with their reasons, and risks written as what must never happen. A ticket's criteria are outcomes a reviewer can check from outside the code. Library versions, settings, file names and test cases stay out: the build chooses them. This wins over a planning skill that asks for more.
- **Glossary terms are for builders.** The glossary names things for the people and agents building the product: use its terms in code, tests, issues and decision records. Anything a user of the product reads uses plain words: page copy, error messages, a README's pitch, a changelog. When the product is a tool an agent runs for someone, that person is its user too.
{{metastack:joins}}

## Size the ceremony to the risk

- **Small and bounded** (a typo, a dependency bump, a few-line fix in one place): make it inline with its own checks. No spec, no ticket, no subagent, no fresh session.
- **New behavior** (a function, an option), however small, is building: step 2 above. Plan first what is bigger.
- **Critical:** a change touching money, secrets, access control or anything that can't be undone in production skips nothing: every check, review and approval stop runs, however small the diff.

## Design and checks

- **Start from the up-to-date default branch.** Before editing, fetch the default branch from `origin`. Fast-forward a clean branch with no commits of its own, and rebase one with commits onto `origin/<default>` before opening a pull request.
- **Off the shelf first.** Start from how the stack's own docs and examples solve it. Reach for a built-in feature, then an official plugin, then a widely used package. Write your own only when none fits, and say why each falls short.
- **Each fact written once:** a setting, a version, a port, a value. Everything else reads it from that one place.
- **Every ADR has a "What others do" part** that links the standard practice it follows, or says why it departs.
- **Run focused checks during the work and the full quality gate once at the end.** While building, run what the change can break: its own tests, lint and types. Run the full quality gate over the finished change, before asking for review.

## Screenshots of a change someone can see

In a repository with a UI, a change to what a person sees (a page, a component, a style, a state of either) is done only once you have seen it rendered. Capture each screen it touches, at each size the app supports, and look at each screenshot yourself before saying it works. Fix what looks wrong and capture again. Put the final screenshots in the pull request description.

{{metastack:sections}}

## Skills only the maintainer can start

Your coding agent hides these skills from you, so you can't run them. When one fits the moment, tell the maintainer its exact command and why it fits now, then wait for them to type it.

{{metastack:user-only-skills}}

## Who approves what

- **Commits.** {{metastack:commit-approval}}
- **Merges.** {{metastack:merge-approval}}

A repository's `AGENTS.md` may set a different rule there.

## When a rule and a tool disagree

The tool wins. A rule that matters is enforced by a check, and the repository's `AGENTS.md` lists which check enforces it.
