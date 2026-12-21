# Worktree lifecycle

**Principle.** Agents make each change in a worktree of its own, from the up-to-date default branch, and none is left stranded. Nothing is copied into the repository. The worktree commands are part of the Machine Setup, and the Hook Dispatcher sets up every new worktree as git creates it, whichever Harness asked for it. They read three values from the Manifest's `traits.repository`, and from the default branch's Manifest in a worktree whose branch predates the bootstrap:

- `defaultBranch`: the branch worktrees are cut from and merged into.
- `installCommand`: what installs the locked dependencies, or `null`. Record it even when it is `null`. It runs through `sh` in each new worktree, in the background, with the `PATH` of whichever tool made the worktree. When the repository pins a runtime version (`.nvmrc`, `.node-version`, `.tool-versions`, `engines`), check that the command finds that version from a shell that loaded no version manager, and when it doesn't, record a command that selects the version first.
- `rebuildable`: the ignored folders only a build writes, by path from the repository root, such as `dist` or `apps/web/build`, or `[]`. `metastack worktree clean` deletes these with a finished worktree. Any other ignored file keeps its worktree, because a person may have written it. Leave out what clean already knows a tool made: `node_modules`, a folder its tool marked (`pyvenv.cfg`, `CACHEDIR.TAG`, a `__pycache__` of `.pyc` files), and Foundry's `out/` and `cache/` beside a `foundry.toml`. List a folder only when the build writes it and nothing else does.

Git submodules need no entry: setup initialises them in a new worktree.

## Set-up

Worktrees live where each tool puts them: `.worktrees/` for `metastack worktree create`, `.claude/worktrees/` for a Harness that keeps them there, and folders outside the repository for others. Git must not track the two inside the repository, and linting and tests run from the main checkout must not pick up their files. `metastack worktree create` adds `.worktrees/` to git's own exclude list when the repository doesn't ignore it already. A tool that reads `.gitignore` or skips hidden folders leaves both alone; ESLint's flat config does neither.

1. Run `git check-ignore -q .claude/worktrees/x`. When it fails, add `.claude/worktrees/` to `.gitignore`.
2. Create one worktree with `metastack worktree create metastack-check` and another with `git worktree add -b metastack-check-2 .claude/worktrees/metastack-check-2`, and plant a failing test file and a lint error inside each.
3. From the main checkout, run each lint, format, typecheck and test tool the repository runs.
4. For each tool that reports a planted file, add `.worktrees/` and `.claude/worktrees/` to the ignore list in that tool's config, and run it again.
5. Done when no tool reports a planted file. Delete the planted files, then run `metastack worktree clean --apply` and check it removed both worktrees. When it keeps one for an ignored folder the build wrote, add that folder to `rebuildable`.
