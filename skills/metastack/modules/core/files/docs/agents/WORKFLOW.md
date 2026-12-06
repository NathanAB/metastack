# Workflow guide

This file is a Metastack Managed File. An Update replaces it, so don't edit it here. To change how this repository works, edit the root map or another Repo-owned File. If you must change this file, the next Update stops on your edit and lets you keep your version as a Repo-owned File.

## How work moves

1. **Plan** what to build and why before writing code. Settle open questions with the maintainer first.
2. **Build** in small steps, each ending in a check that passes.
3. **Review** the whole change before asking a person to.
4. **Merge** once the change has the approval named below.

{{metastack:sections}}

## Who approves what

- **Commits.** {{metastack:commit-approval}}
- **Merges.** {{metastack:merge-approval}}

## Size the ceremony to the risk

A typo or a one-line fix goes straight through, with its check. A change that touches money, secrets, access control, or anything that can't be undone in production keeps every check, however small it looks.

## When a rule and a tool disagree

The tool wins. A rule that matters is enforced by a check, and the root map lists which check enforces it.
