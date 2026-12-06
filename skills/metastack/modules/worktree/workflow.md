## Work in a worktree

Make every change in a worktree of its own, never in the main checkout. Create one with

```sh
node .metastack/worktree-create.mjs <name>
```

It cuts the branch `<name>` from the up-to-date default branch into `.worktrees/<name>`, links the local env files, and installs the locked dependencies. Run it again with the same name to pick the work back up. Edit, test, commit and push from inside that folder.

Once a branch has merged, see which worktrees are finished with `node .metastack/worktree-teardown.mjs`, then remove them with `node .metastack/worktree-teardown.mjs --apply`. Teardown keeps every worktree with uncommitted changes, with work not yet in the default branch, or with a process running inside it.
