# Quality gate

**Principle.** One command runs types, lint and format, tests, and dead code over the whole repository, and CI runs that same command, so "passes on my machine" and "passes in CI" mean the same thing. It checks and never fixes, and each failure names what to change.

**What it is made of.** All of it is Repo-owned: the command's definition, the config of each tool it runs, and the CI job that runs it. The Installer writes nothing for this module. Starters are in `modules/quality-gate/repo-owned/`; the `package.json` lines are in `modules/quality-gate/package-fragment.json`.

## On the Tested Environment

The known-good setup runs `bun run check`, which is `tsc -b`, ESLint, Prettier, [knip](https://knip.dev) and `bun test`, stopping at the first failure. The tests run last because they take longest: a failure in a quicker check shows sooner, and the Proof, which runs the command once for each planted violation, runs the tests once instead of twice. Keep that order in a command you fit: the slowest check last. ESLint and Prettier are the ones shadcn's Vite template ships.

1. Merge `package-fragment.json` into `package.json`: add each dev dependency, and each script, replacing one of the same name. The template's `typecheck` script is `tsc --noEmit`, which checks nothing in a project of TypeScript references; `tsc -b` checks every referenced project.
2. Copy `repo-owned/knip.json`. Its `ignoreIssues` and `ignoreDependencies` cover what shadcn adds ahead of use: the exports of `src/components/ui/` and the theme provider, `src/App.tsx`'s two exports, and `lucide-react`. Its `"ignore"` holds every planted file but the dead-code one, so a planted lint violation the linter only warns about is let through rather than refused by knip as an unused file. When the repository commits its skill folders, add each to `"ignore"`, such as `".agents/**"`; `ignoreFiles` is for baselined files.
3. Copy `repo-owned/tsconfig.test.json`, add `{ "path": "./tsconfig.test.json" }` to `references` in `tsconfig.json`, and add `"exclude": ["src/**/*.test.ts", "src/**/*.test.tsx"]` to `tsconfig.app.json`. Tests are type-checked with Bun's types, and app code keeps the browser's.
4. When the repository has no test yet, write `src/lib/utils.test.ts`, a test of shadcn's `cn` helper. `tsc -b` refuses a test config with no test files, and the gate's test step needs something to run:

   ```ts
   import { expect, test } from "bun:test"

   import { cn } from "./utils"

   test("cn keeps the last of two conflicting Tailwind classes", () => {
     expect(cn("px-2 py-1", "px-4")).toBe("py-1 px-4")
   })
   ```

5. Add the same lines to `.prettierignore` as the commit gate does: `.metastack/`, `skills-lock.json`, `eslint-suppressions.json` and each skill folder. Add each skill folder to ESLint's `globalIgnores` too: the skill ships scripts the repository's rules weren't written for.
6. **CI:** with no CI, copy `repo-owned/.github/workflows/quality-gate.yml`. With CI already, add `bun install --frozen-lockfile` and `bun run check` as steps of the job that runs on pull requests, and pin any action you add to a full commit SHA with its version in a comment.
7. Run `bun install`, then `bun run check`. On a fresh scaffold only formatting fails, in the template's own files and the ones you wrote: run `bun run format` once and check again. On a repository with code of its own, handle what fails as "Existing violations" says.

## On any other stack

Fit the command to the repository's own tools. Use what it already runs for each check; with none, the stack's standard (`mypy` or `pyright`, `ruff`, `pytest` and `vulture` for Python; `go vet`, `gofmt -l`, `go test ./...` and `deadcode` for Go). A tool you add is named in the plan the maintainer confirms (bootstrap.md step 2, the tools line). The command is an interview answer: work it out during the interview and give it when the maintainer asks, and pass the confirmed one in the answers' `commands`, as `{ "quality-gate": "npm run check" }`. The Installer records it in the Manifest and runs it from there, to prove the gate and to replay the Proof on later Updates. It runs with the same trust as a `package.json` script, since anyone who can commit can change either. It is one line with no `|`. Put the command where the stack keeps its tasks (a `package.json` script, a `Makefile` or `justfile` target, a `pyproject.toml` script), make it exit non-zero on the first failure, end a failure with a line naming the fix for each kind (as the Tested Environment's `check` script does), and have CI call it by name. The type check emits nothing: `tsc -b` only for a project of references with `noEmit`, `tsc --noEmit` for a single project. When the stack has no tool for a check, the Proof lists it as `unavailable` with the reason.

## When ESLint can't run here

ESLint with typescript-eslint stops at startup on a TypeScript version typescript-eslint doesn't support yet. Run the repository's lint command once before building on it. When it crashes for that reason, and no released typescript-eslint supports the repository's TypeScript version, use [oxlint](https://oxc.rs/docs/guide/usage/linter.html) in its place, and say so in the plan's tools line: "oxlint in place of ESLint, which can't run on this TypeScript version". A linter that only reports findings has not crashed: that is the baseline's case, below.

On yes:

1. Add `oxlint` as a dev dependency. With an ESLint flat config, run `npx @oxlint/migrate` to turn it into `.oxlintrc.json`, which keeps the repository's rules, severities and ignore patterns ([migrating from ESLint](https://oxc.rs/docs/guide/usage/linter/migrate-from-eslint.html)). With none, write a `.oxlintrc.json` that leaves the default `correctness` category on. Tell the maintainer in your closing report which of their ESLint rules oxlint has no match for, by count.
2. Run it as `oxlint --deny-warnings` in the `check` script and in the commit gate's lint-staged config, so a warning fails as an error does. Leave the ESLint config and packages in place: the maintainer removes them, or goes back, once typescript-eslint catches up.
3. Add the skill folders, `.metastack/` and each planted file but the lint one to `ignorePatterns` in `.oxlintrc.json`. oxlint already skips what `.gitignore` lists.
4. oxlint has no suppressions file. Run `node <skill folder>/scripts/fit.mjs baseline oxlint`: it runs the repository's oxlint and prints `count`, the existing findings; `fix`, true when there are 20 or fewer, so you fix them; and otherwise `overrides`, one entry per rule that turns it off in the files holding it. Add those to `.oxlintrc.json` as they are, under the same limit a baseline has, and record `count` in the Proof's `baselines`.
5. Take the Proof's fix words from oxlint's own output for the planted `debugger`, never from ESLint's wording in the table below.

On no, lint is `unavailable` in the Proof, with the reason, and the commit gate checks format only.

## Fit the formatter to the code that is there

A formatter at its defaults rewrites a repository written to other habits: at 80 columns, code written at 120 grows by a third and every line's history is lost. On a repository with no formatter config of its own, `scripts/fit.mjs` does the measuring, in seconds and without writing a file:

1. **Measure.** Run `node <skill folder>/scripts/fit.mjs style` from the repository. It reads the tracked source and prints one JSON object: `prettierrc`, the settings most of the code already follows (the width that 95 in 100 code lines fit within, rounded up to 80, 100 or 120; quotes, semicolons, indentation and trailing commas), `install`, any plugin Prettier needs for the kinds of file here, `ignore`, the lines for `.prettierignore`, `dataFolders`, the folders that are nearly all data, and `generated`, the files that say a build writes them.
2. **Check the data folders.** Each one in `dataFolders` holds many or large `.json`, `.csv` or similar files. Keep the line for a folder of data the code reads and no person edits, and drop it for one a person edits by hand. Markdown stays as it is: Prettier pads every table to its widest cell, so `*.md` and `*.mdx` are in `ignore` unless the repository already formatted its Markdown.
3. **Write the config.** Write `prettierrc` as the formatter's config and `ignore` as `.prettierignore`, add Prettier and each package in `install` as dev dependencies, and install.
4. **Size it.** Run `node <skill folder>/scripts/fit.mjs format-size`. It asks the repository's own Prettier what a format of every file would change, in memory, so there is no trial run to undo. Never run a trial `--write` and undo it with `git checkout -- .`: that erases every uncommitted edit this bootstrap has made. It prints `unformatted`, the files that would change; `added`, the lines the code would grow by; `largest`, the ten files that grow most; and `failed`, any file Prettier can't read.
5. **Look at `largest` once.** A data or generated file at the top of it belongs in `.prettierignore`: add it and size again.
6. **Format, or ask.** With `unformatted` at 0 there is nothing to do. When `recommended` is "Format them now", format the repository without a question, and give the files it touched in your closing report. When `recommended` is `null`, the code would end up more than one line in ten longer: no setting is wrong then, the code is written more densely than the formatter allows, and whether to change that is the maintainer's taste. Ask: `message` is your whole message to the maintainer, word for word, the question and its two choices with neither marked. Send it and nothing else: no line before it on how far the setup has come or what the formatter found.

After a yes, run the formatter over the repository, then its check; format again any file the check still names, since a few files take two passes to settle. A repository that has a formatter config keeps it untouched: skip steps 1 to 3 and start at 4.

## Existing violations: the baseline

Run the command once before proving it. When it fails on code already in the repository, take the recommended way, check by check. Only a large reformat of the whole repository is a question for the maintainer (bootstrap.md step 2); the rest you do, and count in your closing report. Fix a check's findings instead of baselining them when there are 20 or fewer and each fix is mechanical, such as an unused import:

| Check | Recommended | Stock form |
| --- | --- | --- |
| lint | Baseline: `bunx eslint . --suppress-all` records each existing violation in `eslint-suppressions.json`. Old ones pass; a new one fails, even in the same file. | [ESLint bulk suppressions](https://eslint.org/docs/latest/use/suppressions) |
| format | Fit the formatter first (above). Then format the whole repository once, in this bootstrap, unless it would make the code more than one line in ten longer: then nothing is recommended and the maintainer chooses. When the maintainer declines, list the unformatted files in `.prettierignore` under a `# Metastack baseline` comment. | [Prettier's ignore file](https://prettier.io/docs/ignore) |
| dead code | Baseline: `node <skill folder>/scripts/fit.mjs baseline knip` runs the repository's knip and prints `config`, the `ignoreIssues`, `ignoreDependencies` and `ignoreBinaries` entries to merge into `knip.json`, and `unusedFiles`. Sort each unused file yourself: a script someone runs by hand goes in knip's `entry` list, dead code in `ignoreFiles`. Run it again after sorting them, since an entry point changes what else is unused. | [knip configuration](https://knip.dev/reference/configuration) |
| types, tests | Fix them in this bootstrap when they are few. Otherwise leave that check out of the command until they are fixed, and the Proof lists it as `unavailable` with the count. `tsc` and `bun test` have no baseline. | |

A baseline is a Repo-owned File; record each one's path and the number of violations it holds in the Proof's `baselines`. Add a rule to the coding standards: a new violation is fixed, never added to the baseline, and fixing an old one prunes it (`bunx eslint . --prune-suppressions`).

The gates don't stop a baseline from growing. Running `--suppress-all` again, or adding a file to knip's `ignoreFiles`, absorbs new violations, and both gates then pass. Tell the maintainer this limit in one line of your closing report: how many old findings the baseline holds, and that a change to the baseline file in review is where a new one would show.

The commit gate on the same repository reads the same `eslint-suppressions.json`, so a staged file with an old violation passes there too.

## Proof

Follow [references/guardrail-proof.md](../../references/guardrail-proof.md). The Installer runs the command the Manifest records, `bun run check` on the Tested Environment. Each planted violation must pass every check that runs before its own. For the Tested Environment, whose Prettier config has no semicolons:

| Kind | Planted file | Planted text | Fix words |
| --- | --- | --- | --- |
| types | `src/planted-types.ts` | `export const plantedType: number = "not a number"` | `is not assignable to type` |
| lint | `src/planted-lint.ts` | `debugger` inside an exported function | `Unexpected 'debugger' statement` |
| format | `src/planted-format.ts` | `export const plantedFormat   =  1` | `Run Prettier with --write to fix` |
| tests | `src/planted.test.ts` | a test named `planted` expecting `1` to be `2` | `(fail) planted` |
| dead code | `src/planted-dead.ts` | `export const plantedDeadCode = 1` | `Unused files` |

Take the fix words from the tool that refuses the violation, never from the `check` script's closing line, which prints on every failure.

With a baseline, the Installer still plants each violation in a new file, so the Proof shows a new violation failing while the baseline holds old ones. It plants nothing into a file the baseline lists.
