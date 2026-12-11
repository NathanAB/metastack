# Worktree lifecycle

**Principle.** Agents make each change in a worktree of their own, from the up-to-date default branch, and none is left stranded. The create, fresh-base and teardown scripts are Metastack Managed Files and read the default branch and the install command from the Manifest's `traits.repository`. Record `installCommand` even when it is `null`. Teardown deletes an ignored build output folder, such as `dist` or `apps/web/build`, only when `traits.repository.rebuildable` lists its path from the repository root; any other ignored file keeps its worktree, because a person may have written it. Only `node_modules` and folders a tool marked as its own (`pyvenv.cfg`, `CACHEDIR.TAG`) go without being listed. List a folder there only when the build writes it and nothing else does.

## Set-up

Worktrees live in `.worktrees/`, a hidden folder git ignores, so they are never tracked. Linting and tests run from the main checkout must not pick up their files either. A tool that reads `.gitignore` or skips hidden folders already leaves them alone; ESLint's flat config does neither.

1. Create a worktree with `node .metastack/worktree-create.mjs metastack-check`, and plant a failing test file and a lint error inside it.
2. From the main checkout, run each lint, format, typecheck and test tool the repository runs.
3. For each tool that reports a planted file, add `.worktrees/` to the ignore list in that tool's config, and run it again.
4. When the quality gate runs knip, merge `knip-fragment.json` into `knip.json`, adding each list's entries to the same key. The three scripts are run by hand, so knip would report them as unused files.
5. Done when no tool reports a planted file. Delete the planted files, then run `node .metastack/worktree-teardown.mjs --apply` and check it removed `.worktrees/metastack-check`.
