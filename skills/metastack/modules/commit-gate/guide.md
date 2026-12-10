# Commit gate

**Principle.** Every commit is refused when a staged file fails format or lint. The hook applies once a clone's dependencies are installed: a bare `git clone`, or an install that skips scripts, has none, and the quality gate in CI catches what such a commit lets through. The check reads the staged version of each staged file and nothing else, so a commit touching only other files costs well under a second. It checks and never fixes, and each failure names the fix.

**What it is made of.**

- `.githooks/pre-commit`, a Metastack Managed File the Installer writes. It runs every executable in `.githooks/pre-commit.d/` and refuses the commit when one fails.
- `.githooks/pre-commit.d/commit-gate`, the fitted check. A Repo-owned File you write, and make executable (`chmod +x`).
- A way for git to run `.githooks/pre-commit` on every clone, without a committed symlink. Which way depends on whether the repository already has a hook runner, below.

Starters are in `modules/commit-gate/repo-owned/`; the `package.json` lines are in `modules/commit-gate/package-fragment.json`.

## On the Tested Environment

The known-good setup builds on the tools shadcn's Vite template already ships: Prettier for format and ESLint for lint. [lint-staged](https://github.com/lint-staged/lint-staged) runs them on the staged files only.

1. Copy `repo-owned/.githooks/pre-commit.d/commit-gate` and `repo-owned/lint-staged.config.mjs` into the repository as they are.
2. Merge `package-fragment.json` into `package.json`: add each script and dev dependency it lists. With a hook runner already present, leave out `prepare`.
3. Add `.metastack/`, `skills-lock.json`, `eslint-suppressions.json` and each skill folder the skills CLI wrote (`.agents/` and any other) to `.prettierignore`, so Prettier skips files Metastack and its tools write.
4. **Type check, when it is quick here.** Time the project's type check once (`time bunx tsc -b`, after one run to warm it). Under 5 seconds, turn it on, with no question for the maintainer: add this line to `lint-staged.config.mjs`. Slower than that, leave it off, since it would slow every commit and the quality gate checks types anyway. Say which you did, and the time, in one line of your closing report. `tsc -b` checks the whole project, so it runs once per commit, not per file:

   ```js
   "*.{ts,tsx}": () => "tsc -b",
   ```

5. Before git is pointed at `.githooks/`, check the inspection's local hooks. Setting `core.hooksPath` stops every hook in `.git/hooks/`. When there are any, stop and tell the maintainer which, and switch only with their agreement: copy each hook they want to keep into `.githooks/` as a Repo-owned File. With Git LFS, run `git lfs install` after the switch: it writes its hooks into `core.hooksPath` ([git-lfs-install](https://github.com/git-lfs/git-lfs/blob/main/docs/man/git-lfs-install.adoc)); commit them.
6. Run `bun install`. Its `prepare` script points git at `.githooks/` (`git config core.hooksPath .githooks`): this is how a fresh clone gets the hook, the same way [husky](https://typicode.github.io/husky/get-started.html) installs itself.

## With a hook runner already

The repository's hook runner stays in charge, and its existing checks keep running. Add one step to its pre-commit hook that runs `.githooks/pre-commit`, as the hook's first command, so it checks what the committer staged before any existing step reformats it:

| Hook runner | Where the step goes |
| --- | --- |
| husky | First line of `.husky/pre-commit`: `.githooks/pre-commit` |
| lefthook | `lefthook.yml`: a `pre-commit` command with `run: .githooks/pre-commit`, ordered first (lefthook's `piped: true` and `priority: 1`) |
| simple-git-hooks | The `pre-commit` entry in `package.json`: prefix it with `.githooks/pre-commit && ` |
| pre-commit (Python) | A `repo: local` hook with `entry: .githooks/pre-commit`, `language: system`, `pass_filenames: false`, `always_run: true`, listed first |
| `core.hooksPath` set to a folder of plain hooks | Its `pre-commit` script, as the first command |

Leave `core.hooksPath` and the runner's own install step as they are, and add no `prepare` script. Run the runner's existing checks once before you add the step: when they already fail, say so in the confirmation round, since the gate can't be proven on a hook that fails first.

## On any other stack

Fit the check to the repository's own tools:

- **Type check:** the same rule as on the Tested Environment, with the stack's own type checker: on when the whole project checks in under 5 seconds. Start it for every kind of file the type checker reads, not only `.ts` and `.tsx`: add `astro`, `vue` or `svelte` to the pattern when the project has such files, or a type error staged in one of them gets past the commit.
- **Format and lint:** the formatter and linter the repository already uses. A formatter you add is fitted to the code first: the quality gate guide's "Fit the formatter to the code that is there" says how, and holds with or without the quality gate. When ESLint can't start on the repository's TypeScript version, follow the quality gate guide's "When ESLint can't run here". With none, the stack's standard pair, such as `ruff format --check` and `ruff check` for Python, `gofmt -l` and `go vet` for Go, `cargo fmt --check` and `cargo clippy -- -D warnings` for Rust. Ask the maintainer before adding a tool, in the one question that covers every tool to add (bootstrap.md step 2, question 6).
- **Staged files only, staged content:** use a staged-file runner when the stack has one (lint-staged for JavaScript, the `pre-commit` framework for Python). Otherwise list the files with `git diff --cached --name-only --diff-filter=ACMR` and check their staged content (`git show :<path>`), not the working tree.
- **The message names the fix:** end the check with a line that says which command fixes formatting and where to look for the rest, as the starter does. The starter is written for Bun. On npm, pnpm or yarn, `node <skill folder>/scripts/fit.mjs hook commit-gate` writes it in that package manager's commands, executable; add the type errors to its closing line when the type check is on.
- **Every clone gets the hook, in one command.** A contributor who has just cloned runs one thing and can commit. With no hook runner, set `core.hooksPath` to `.githooks` from the step every developer already runs after cloning, when the repository has one that runs code: a package manager's `prepare` script, or a `make setup` or `just setup` target. Run it once now as well.
- **With no such step, or when a check needs a tool that step doesn't install** (a formatter from the stack's own toolchain, a scanner installed with Homebrew), give the repository one: copy `repo-owned/setup.sh` to `scripts/setup.sh`, executable. Fill its two settings and nothing else: `TOOLS`, one line for each tool a commit check runs, with what needs it and the command that installs it at the version CI uses; and `INSTALL`, the repository's own install step. It checks each tool, runs the install step, points git at `.githooks`, and ends with "Ready." or the exact commands to run; `--check` changes nothing. Run it once now. Then make it the first step of the README's setup section and of the setup lines in `AGENTS.md`, in place of separate steps for tools and for `git config`. A check that finds its tool missing says to run `scripts/setup.sh`. Never leave the setup as a list of manual steps: in your closing report the line for teammates is "Have each teammate run `scripts/setup.sh` once".

## Proof

Follow [references/guardrail-proof.md](../../references/guardrail-proof.md). The Installer proves this gate with a real `git commit` of each planted file alone. For the Tested Environment:

| Kind | Planted file | Planted text | Fix words |
| --- | --- | --- | --- |
| format | `src/planted-format.ts` | `export const planted   =  1;` | `Run Prettier with --write to fix` |
| lint | `src/planted-lint.ts` | `debugger` inside an exported function | `Unexpected 'debugger' statement` |
| types (when on) | `src/planted-types.ts` | `export const plantedType: number = "not a number"` | `is not assignable to type` |

The Proof also commits a harmless file the gate must let through, undoes that commit, and prints how long it took: report that time, with no commit of your own.
