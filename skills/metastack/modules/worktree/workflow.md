## Work in a worktree

Make every change in a worktree of its own, never in the main checkout. Create one with

```sh
node .metastack/worktree-create.mjs <name>
```

It cuts the branch `<name>` from the up-to-date default branch into `.worktrees/<name>`, with each `/` in the name made `-` in the folder, and fast-forwards the local default branch when it isn't checked out anywhere and has no local-only commits. It links the main checkout's local env files and installs the locked dependencies. Run it again with the same name to pick the work back up. Edit, test, commit and push from inside that folder.

Before editing in a worktree that `worktree-create.mjs` didn't make (such as one a coding agent created from the local default branch), run

```sh
node .metastack/worktree-fresh.mjs
```

It fetches the default branch from `origin`, fast-forwards the local default branch when safe, and fast-forwards the current branch when it is clean with no commits of its own. When the branch already has commits on a stale base, or the working tree is dirty, it exits non-zero with the rebase command instead of mutating your work. Before opening a pull request, run `node .metastack/worktree-fresh.mjs --check` and rebase onto `origin/<default>` if behind.

Once a branch has merged, see which worktrees are finished with `node .metastack/worktree-teardown.mjs`, then remove them with `node .metastack/worktree-teardown.mjs --apply`. Teardown only looks in `.worktrees/`, and it keeps every worktree that is locked, has the default branch checked out, has uncommitted changes or untracked files, holds work not yet in the default branch, or has a process running inside it. It also keeps one holding an ignored file that an install or a build won't make again, such as a local `.env.local`, a log or a `build/` folder, and names the file. It deletes only the env links create made, `node_modules`, folders a tool marked as its own (a virtualenv holding `pyvenv.cfg`, a cache holding `CACHEDIR.TAG`, a `__pycache__` holding only `.pyc` files), and the build output folders `.metastack/manifest.json` lists in `traits.repository.rebuildable`. With `--apply`, it also fast-forwards the local default branch when it isn't checked out anywhere and has no local-only commits.
