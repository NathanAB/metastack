## Work in a worktree

This applies in a repository whose `.metastack/manifest.json` lists `worktree`.

Make every change in a worktree of its own, never in the main checkout. Create one with

```sh
metastack worktree create <name>
```

It cuts the branch `<name>` from the up-to-date default branch into `.worktrees/<name>` in the main checkout, with each `/` in the name made `-` in the folder. It links the main checkout's local env files and installs the locked dependencies. Run it again with the same name to pick the work back up. Edit, test, commit and push from inside that folder.

When the shell doesn't find `metastack`, run it as `~/.metastack/bin/metastack`. When a sandbox refuses it, or a `git` command, with `Operation not permitted`, ask to run that one command outside the sandbox.

A worktree your coding agent makes itself is set up automatically as git creates it: a branch cut from a stale default branch is fast-forwarded, the env files are linked, and the dependencies install in the background. It prints where the install's log is. When dependencies are missing in a new worktree, run `metastack worktree setup` there: it waits for that install, or runs it again.

Before opening a pull request, run `metastack worktree fresh --check`. When the branch is behind, `metastack worktree fresh` fast-forwards it if it is clean with no commits of its own, and otherwise leaves it alone and prints the rebase command.

Once a branch has merged, list the finished worktrees with `metastack worktree clean`, then remove them with `metastack worktree clean --apply`. It looks at every worktree of the repository, wherever a tool put it. It keeps each one that is locked, in use, not yet in the default branch, or holding uncommitted, untracked or ignored files an install or a build won't make again, and says why.
