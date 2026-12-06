| Make each change in its own worktree: `node .metastack/worktree-create.mjs <name>` | Nothing yet: the workflow guide states it |
| Remove finished worktrees with `node .metastack/worktree-teardown.mjs --apply` | The teardown script removes only a clean worktree whose work is in the default branch with no process inside it, and lists why it keeps the rest |
