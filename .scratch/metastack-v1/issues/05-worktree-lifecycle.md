# 05: Worktree lifecycle

**What to build:** The worktree **metastack Module**, so agents do their work in isolated worktrees and none is left stranded. A maintainer who turns it on gets one command that creates a ready-to-use worktree from an up-to-date default branch with dependencies installed, and one teardown command that only reports by default. Teardown removes a worktree only when it is clean and its work is already merged, counting squash merges, and never one that a running process is using. The workflow guide tells agents to work in a worktree.

**Blocked by:** 02: Inspect the repository, interview once, and write the root map

**Status:** draft, awaiting approval

- [ ] The create command leaves a worktree on a new branch cut from the current default branch with the repository's locked dependencies installed, and running it again for the same name succeeds without damage.
- [ ] A worktree gets working environment configuration without any secret being copied into it or printed; where the repository uses local env files they are linked to, and where it uses a secret provider nothing is linked.
- [ ] Linting and tests run from the main checkout don't pick up files inside nested worktrees, and the worktrees aren't tracked by git.
- [ ] Teardown without its apply option removes nothing and lists what it would remove and why it would keep the rest.
- [ ] Teardown with apply removes a clean worktree whose branch was merged or squash-merged, and keeps a dirty worktree, an unmerged one, and one a running process sits in.
- [ ] The create and teardown scripts are **metastack Managed Files**; what differs per repository (install command, default branch) comes from the **Manifest**.
- [ ] Both commands appear in the root map, and the workflow guide carries the worktree-first rule only when this **metastack Module** is on.
