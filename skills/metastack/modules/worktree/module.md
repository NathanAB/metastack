# Worktree lifecycle

## Offer

One command creates a ready-to-use worktree for each change, and one teardown command removes the finished ones without losing work. Recommend it for every repository where agents work, and above all where several run at once.

It needs two repository traits: `defaultBranch`, and `installCommand` (the command that installs the locked dependencies, or `null`).

## At bootstrap

Worktrees live in `.worktrees/`, a hidden folder git ignores, so they are never tracked. Linting and tests run from the main checkout must not pick up their files either. A tool that reads `.gitignore` or skips hidden folders already leaves them alone; ESLint's flat config does neither.

1. Create a worktree with the create command, and plant a failing test file and a lint error inside it.
2. From the main checkout, run each lint, format, typecheck and test tool the repository runs.
3. For each tool that reports a planted file, add `.worktrees/` to the ignore list in that tool's config, and run it again.
4. Done when no tool reports a planted file. Delete the planted files, then run teardown with `--apply`.
