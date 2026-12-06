# Workflow guide

This file is a Metastack Managed File. An Update replaces it, so don't edit it here. To change how this repository works, edit the root map or another Repo-owned File. If you must change this file, the next Update stops on your edit and lets you keep your version as a Repo-owned File.

## How work moves

1. **Plan** what to build and why, for work bigger than one session or with open questions: a grill, then a spec, then tickets. The planning skills that start each step are in "Skills only the maintainer can start".
2. **Build.** Planning hands off to building once the maintainer approves the tickets, or at once for work too small to plan. Building starts in poteto mode: load the `poteto-mode` skill and follow the playbook it matches, through opening the pull request.
3. **Review** the whole change before asking a person to.
4. **Merge** once the change has the approval named in "Who approves what".

## Where the packs meet

The planning skills own what to build and why. pstack owns how it is built and proved. Where both have a habit for the same moment, this rule wins:

- **Specs and tickets say what, not how.** A spec holds outcomes a person can observe, policies with their reasons, and risks written as what must never happen. A ticket's criteria are outcomes a reviewer can check from outside the code. Library versions, settings, file names and test cases stay out: the build chooses them. This wins over a planning skill that asks for more.
- **One pull request format.** poteto mode's playbook for opening a pull request writes every pull request. A Harness's own "create PR" step doesn't replace it.
{{metastack:joins}}

## Size the ceremony to the risk

- **Small and bounded** (a typo, a dependency bump, a fix of a few lines in one place): make it inline in this session with its own checks. No spec, no ticket, no subagent, no fresh session.
- **Bigger:** plan it, then build each ticket in poteto mode.
- **Critical:** a change touching money, secrets, access control or anything that can't be undone in production skips nothing: every check, review and approval stop runs, however small the diff.

## Design and checks

- **Off the shelf first.** Start from how the stack's own docs and examples solve it. Reach for a built-in feature, then an official plugin, then a widely used package. Write your own only when none fits, and say why each falls short.
- **Each fact written once:** a setting, a version, a port, a value. Everything else reads it from that one place.
- **Every ADR has a "What others do" part** that links the standard practice it follows, or says why it departs.
- **Run focused checks during the work and the full quality gate once at the end.** While building, run what the change can break: its own tests, lint and types. Run the full quality gate over the finished change, before asking for review.

{{metastack:ui}}

{{metastack:sections}}

## Skills only the maintainer can start

The Harness hides these skills from you, so you can't run them. When one fits the moment, tell the maintainer its exact command and why it fits now, then wait for them to type it.

{{metastack:user-only-skills}}

## Who approves what

- **Commits.** {{metastack:commit-approval}}
- **Merges.** {{metastack:merge-approval}}

## When a rule and a tool disagree

The tool wins. A rule that matters is enforced by a check, and the root map lists which check enforces it.
