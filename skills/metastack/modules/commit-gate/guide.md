# Commit gate

**Principle.** Every commit is refused when a staged file fails format or lint. The check runs on every machine where Metastack is set up, in every checkout and worktree whose Manifest names it, once that checkout's dependencies are installed; the quality gate in CI catches what any other commit lets through. The check reads the staged version of each staged file and nothing else, so a commit touching only other files costs well under a second. It checks and never fixes, and each failure names the fix.

**What it is made of.**

- One entry in the Manifest's `checks`, under `pre-commit`, named `commit-gate`: `run`, one shell command, and `fix`, the sentence a refused committer reads. You give it in the answers ([bootstrap.md](../../references/bootstrap.md) step 3) and the Installer records it. The Hook Folder's `pre-commit` runs it in every checkout, then runs the repository's own pre-commit hook.
- The config of the tool `run` starts, a Repo-owned File.

Nothing in the repository wires it: write no hook file, no `prepare` script, no `core.hooksPath` setting and no setup script, and add no line to a hook runner.

The starter entry is `check` in `modules/commit-gate/module.json`. `node <skill folder>/scripts/fit.mjs hook commit-gate` prints it as the answers' `checks` entry, in the repository's package manager's commands. The starter config is in `modules/commit-gate/repo-owned/`; the `package.json` lines are in `modules/commit-gate/package-fragment.json`.

## On the Tested Environment

The known-good setup builds on the tools shadcn's Vite template already ships: Prettier for format and ESLint for lint. [lint-staged](https://github.com/lint-staged/lint-staged) runs them on the staged files only.

1. Copy `repo-owned/lint-staged.config.mjs` into the repository as it is.
2. Merge `package-fragment.json` into `package.json`: add each script and dev dependency it lists.
3. Add `.metastack/` and `eslint-suppressions.json` to `.prettierignore`, so Prettier skips files Metastack and its tools write.
4. **Type check, when it is quick here.** Time the project's type check once (`time bunx tsc -b`, after one run to warm it). Under 5 seconds, turn it on, with no question for the maintainer: add this line to `lint-staged.config.mjs`, and the type errors to the entry's `fix`. Slower than that, leave it off, since it would slow every commit and the quality gate checks types anyway. Say which you did, and the time, in one line of your closing report. `tsc -b` checks the whole project, so it runs once per commit, not per file:

   ```js
   "*.{ts,tsx}": () => "tsc -b",
   ```

5. Give the starter entry in the answers' `checks`, then run `bun install`.

## With a hook of the repository's own

Git runs one hooks folder per checkout: the Hook Folder, unless the repository's own git settings name another. So first see which case this repository is, with `git config --local --get core.hooksPath` and `git config --worktree --get core.hooksPath`.

**Neither prints a folder.** A hook in `.git/hooks/`, which is also where lefthook, simple-git-hooks and the Python `pre-commit` framework put theirs, stays as it is and keeps running: the Hook Folder runs it after the Manifest's checks. A runner's install step may refuse or warn now that git has a machine-wide hooks folder (the `pre-commit` framework does). When it does, move its steps into the check as below and take the install step out.

**One prints a folder** (husky's `.husky/_`, a folder of plain hooks). Git runs that folder here and never the Hook Folder, so the Manifest's checks don't run, new worktrees aren't set up, and the Proof is refused as not enforced. Put git back on the Hook Folder:

1. Take out what sets the folder, or the next install sets it again: husky's `prepare` script and its package, a `git config core.hooksPath` line in a setup script. Move each step of a hook that goes with it into a check in the answers' `checks`, the checking form of a step that rewrites files (`prettier --check` for `prettier --write`). Name each edited file in the commit message.
2. Run `metastack doctor --fix`. It moves the setting to `metastack.hooksPath`, so git runs the Hook Folder, which goes on running the hooks left in that folder after the Manifest's checks. Never unset `core.hooksPath` by hand: the folder's other hooks would stop without a word.
3. Keep each hook file you emptied (husky's `.husky/pre-commit`, `.husky/pre-push`), with this as its whole body. Another worktree's own git settings may still name the folder, and `metastack doctor --fix` reaches a worktree only once its branch has this change. With the file deleted, a commit there runs nothing and says nothing. With it, the commit gets the Manifest's checks, once:

   ```sh
   #!/bin/sh
   # Hands this hook to Metastack on this machine, for a worktree whose git settings still name this folder.
   hook="${METASTACK_HOME:-$HOME/.metastack}/hooks/$(basename "$0")"
   [ -x "$hook" ] && METASTACK_FROM_OWN_HOOK=1 exec "$hook" "$@"
   exit 0
   ```

When the maintainer said to keep a runner that sets the folder on every install, leave the commit gate off and say why in one line of the closing report: git can't run both.

**One tool, one run.** One repository ran gitleaks and lint-staged twice on every commit, once from each side. For each tool a hook of the repository's own already runs on staged files and the check would run too (lint-staged, a formatter, a linter, a scanner), do one of two things and never both:

- **Move it.** Take that step out of the repository's hook and run it in the check. This is the default: the check runs in every worktree on the machine, and a hook in `.git/hooks/` only where its install step has run. Name the edited hook file in the commit message. A step that rewrites staged files (`prettier --write`) moves as its checking form.
- **Leave it.** Keep the step where it is and leave that tool out of the check, which then covers only what the hook doesn't. Do this when the maintainer said to leave their files as they are. The Proof still plants every kind: its commit runs the check, then the repository's hook, and either may refuse the plant. When nothing would be left for the check, move the step instead: a commit Guardrail with no check is not enforced.

Run the repository's own hook once before the Proof. When it already fails, give it a line under "Do next:": the Proof's harmless commit runs it too, so the gate can't be proven behind a hook that fails.

## On any other stack

Fit the check to the repository's own tools:

- **Type check:** the same rule as on the Tested Environment, with the stack's own type checker: on when the whole project checks in under 5 seconds. Start it for every kind of file the type checker reads, not only `.ts` and `.tsx`: add `astro`, `vue` or `svelte` to the pattern when the project has such files, or a type error staged in one of them gets past the commit.
- **Format and lint:** the formatter and linter the repository already uses. A formatter you add is fitted to the code first: the quality gate guide's "Fit the formatter to the code that is there" says how, and holds with or without the quality gate. When ESLint can't start on the repository's TypeScript version, follow the quality gate guide's "When ESLint can't run here". With none, the stack's standard pair, such as `ruff format --check` and `ruff check` for Python, `gofmt -l` and `go vet` for Go, `cargo fmt --check` and `cargo clippy -- -D warnings` for Rust. A tool you add goes on the plan's tools line (bootstrap.md step 2).
- **Staged files only, staged content:** use a staged-file runner when the stack has one (lint-staged for JavaScript, the `pre-commit` framework for Python). Otherwise list the files with `git diff --cached --name-only --diff-filter=ACMR` and check their staged content (`git show :<path>`), not the working tree.
- **The check is one command.** `run` goes through `sh` from the checkout's root. A check longer than a line or two is a script of the repository's own, such as `scripts/check-staged.sh`, a Repo-owned File that `run` names.
- **`fix` names the fix:** which command fixes formatting and where to look for the rest, as the starter's does, in this repository's commands, with the type errors when the type check is on.
- **A tool the install step doesn't bring** (a formatter from the stack's own toolchain, a scanner installed with Homebrew): `run` first tests for it and, when it is missing, prints the command that installs it at the version CI uses and exits non-zero. Write no setup script and no list of manual steps: the check itself tells a contributor what is missing.

## Proof

Follow [references/guardrail-proof.md](../../references/guardrail-proof.md). The Installer proves this gate with a real `git commit` of each planted file alone, once the Manifest records the check. For the Tested Environment:

| Kind | Planted file | Planted text | Fix words |
| --- | --- | --- | --- |
| format | `src/planted-format.ts` | `export const planted   =  1;` | `Run Prettier with --write to fix` |
| lint | `src/planted-lint.ts` | `debugger` inside an exported function | `Unexpected 'debugger' statement` |
| types (when on) | `src/planted-types.ts` | `export const plantedType: number = "not a number"` | `is not assignable to type` |

The Proof also commits a harmless file the gate must let through, undoes that commit, and prints how long it took: report that time, with no commit of your own.
