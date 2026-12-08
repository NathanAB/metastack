# Quality gate

**Principle.** One command runs types, lint and format, tests, and dead code over the whole repository, and CI runs that same command, so "passes on my machine" and "passes in CI" mean the same thing. It checks and never fixes, and each failure names what to change.

**What it is made of.** All of it is Repo-owned: the command's definition, the config of each tool it runs, and the CI job that runs it. The Installer writes nothing for this module. Starters are in `modules/quality-gate/repo-owned/`; the `package.json` lines are in `modules/quality-gate/package-fragment.json`.

## On the Tested Environment

The known-good setup runs `bun run check`, which is `tsc -b`, ESLint, Prettier, `bun test` and [knip](https://knip.dev), stopping at the first failure. ESLint and Prettier are the ones shadcn's Vite template ships.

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

Fit the command to the repository's own tools. Use what it already runs for each check; with none, the stack's standard (`mypy` or `pyright`, `ruff`, `pytest` and `vulture` for Python; `go vet`, `gofmt -l`, `go test ./...` and `deadcode` for Go). Ask the maintainer before adding a tool. The command is an interview answer: work it out during the interview and give it when the maintainer asks, and pass the confirmed one in the answers' `commands`, as `{ "quality-gate": "npm run check" }`. The Installer records it in the Manifest and runs it from there, to prove the gate and to replay the Proof on later Updates. It runs with the same trust as a `package.json` script, since anyone who can commit can change either. It is one line with no `|`. Put the command where the stack keeps its tasks (a `package.json` script, a `Makefile` or `justfile` target, a `pyproject.toml` script), make it exit non-zero on the first failure, end a failure with a line naming the fix for each kind (as the Tested Environment's `check` script does), and have CI call it by name. The type check emits nothing: `tsc -b` only for a project of references with `noEmit`, `tsc --noEmit` for a single project. When the stack has no tool for a check, the Proof lists it as `unavailable` with the reason.

## Existing violations: the baseline

Run the command once before proving it. When it fails on code already in the repository, show the maintainer what fails and recommend, check by check:

| Check | Recommended | Stock form |
| --- | --- | --- |
| lint | Baseline: `bunx eslint . --suppress-all` records each existing violation in `eslint-suppressions.json`. Old ones pass; a new one fails, even in the same file. | [ESLint bulk suppressions](https://eslint.org/docs/latest/use/suppressions) |
| format | Format the whole repository once, in this bootstrap. When the maintainer declines, list the unformatted files in `.prettierignore` under a `# Metastack baseline` comment. | [Prettier's ignore file](https://prettier.io/docs/ignore) |
| dead code | Baseline: list each existing finding in `knip.json`, with `ignoreFiles`, `ignoreIssues` or `ignoreDependencies`. | [knip configuration](https://knip.dev/reference/configuration) |
| types, tests | Fix them in this bootstrap when they are few. Otherwise leave that check out of the command until they are fixed, and the Proof lists it as `unavailable` with the count. `tsc` and `bun test` have no baseline. | |

A baseline is a Repo-owned File; record each one's path and the number of violations it holds in the Proof's `baselines`. Add a rule to the coding standards: a new violation is fixed, never added to the baseline, and fixing an old one prunes it (`bunx eslint . --prune-suppressions`).

The gates don't stop a baseline from growing. Running `--suppress-all` again, or adding a file to knip's `ignoreFiles`, absorbs new violations, and both gates then pass. Tell the maintainer this limit, and that a baseline file's diff in review is where a new entry shows; the count in the Proof is the number to compare against.

The commit gate on the same repository reads the same `eslint-suppressions.json`, so a staged file with an old violation passes there too.

## Proof

Follow [references/guardrail-proof.md](../../references/guardrail-proof.md). The Installer runs the command the Manifest records, `bun run check` on the Tested Environment. Each planted violation must pass every check that runs before its own. For the Tested Environment, whose Prettier config has no semicolons:

| Kind | Planted file | Planted text | Fix words |
| --- | --- | --- | --- |
| types | `src/planted-types.ts` | `export const plantedType: number = "not a number"` | `Type 'string' is not assignable to type 'number'` |
| lint | `src/planted-lint.ts` | `debugger` inside an exported function | `Unexpected 'debugger' statement` |
| format | `src/planted-format.ts` | `export const plantedFormat   =  1` | `Run Prettier with --write to fix` |
| tests | `src/planted.test.ts` | a test named `planted` expecting `1` to be `2` | `(fail) planted` |
| dead code | `src/planted-dead.ts` | `export const plantedDeadCode = 1` | `Unused files` |

Take the fix words from the tool that refuses the violation, never from the `check` script's closing line, which prints on every failure.

With a baseline, the Installer still plants each violation in a new file, so the Proof shows a new violation failing while the baseline holds old ones. It plants nothing into a file the baseline lists; say so in the bootstrap summary.
