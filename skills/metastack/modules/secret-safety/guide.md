# Secret safety

**Principle.** A secret leaks two ways: in a commit, or into an agent's context, where it can reach a log, a transcript or a pull request. So the environment is declared in a schema with [varlock](https://varlock.dev), agents inspect it only through `varlock load --agent`, which redacts every sensitive value, and a check on every commit refuses a staged file holding a credential or the value of one of the repository's own secrets.

**What it is made of.**

- One entry in the Manifest's `checks`, under `pre-commit`, named `secret-safety`, which you give in the answers ([bootstrap.md](../../references/bootstrap.md) step 3). The Hook Folder's `pre-commit` runs it in every checkout and worktree, then the repository's own hook. As with the commit gate, nothing in the repository wires it: no hook file, no `prepare` script, no `core.hooksPath`, no setup script, no line in a hook runner.
- `lint-staged.secret-safety.config.mjs`, a Repo-owned File. The check runs [lint-staged](https://github.com/lint-staged/lint-staged) with that config, the pre-commit setup [secretlint's own README](https://github.com/secretlint/secretlint#pre-commit-hook-per-project) gives. lint-staged hides unstaged changes while its tasks run, so both scanners read the staged content, not the working copy. [secretlint](https://github.com/secretlint/secretlint) with its recommended rules finds credentials by their shape (provider keys, private keys, passwords in URLs); `--no-glob` keeps a path with brackets, such as `app/[id]/page.ts`, from being read as a pattern. When `.env.schema` exists, [`varlock scan --staged`](https://varlock.dev/reference/cli-commands/) finds the resolved value of any variable the schema marks sensitive. The two cover each other: secretlint knows no project's own values, and varlock knows no generic patterns.
- `.env.schema`, the declared environment, a Repo-owned File.
- The workflow guide's "Secrets" section, which tells agents how to inspect the environment and not to read env files.

The starter entry is `check` in `modules/secret-safety/module.json`; the other starters are in `modules/secret-safety/repo-owned/`, and the `package.json` lines are in `modules/secret-safety/package-fragment.json`.

**When to offer it.** When the inspection found environment secrets: a `.env*` file or `.env.example`, a `.env.schema`, or code reading the environment (`process.env`, `import.meta.env`, `Bun.env`, `os.environ`). Record the evidence as the repository trait `envSecrets`, a list of paths, or `null` when none was found; the Installer refuses the module without it.

## On the Tested Environment

**The rule holds for you while you set this up.** A bootstrap runs before any guardrail exists, in a clone that may hold real values. Never open, print or search an env file that holds values (`.env`, `.env.local`, `.dev.vars` and the like): not with a file tool, `cat`, `grep` or `head`. Read `.env.example` and `.env.schema`, which hold none, and learn the variable names from the code that reads them. The only varlock command that shows the environment is `varlock load --agent`: never run `varlock load` without `--agent`, `varlock run` or `varlock printenv`, which print values, and until you have marked the schema's secrets a plain load prints every one of them. Pipe no command's output that could hold a value into your own view. If a value reaches you anyway, say so in your closing report under "Do next:", naming the variable and never the value, so the maintainer can rotate it.

1. **Schema.** Run `bunx varlock init`. It turns `.env.example`, or the env files it finds, into `.env.schema` ([varlock: getting started](https://varlock.dev/getting-started/installation/)). Give an item a type only from varlock's own list: a whole number is `@type=number`, and `integer` is refused. Run `varlock load --agent` after each edit to the schema, since it names a line it can't read. Check each item: mark every secret `@sensitive` (the schema's `@defaultSensitive=true` does this for all but those marked `@sensitive=false`), and keep only placeholders and public defaults as values. Delete `.env.example` once its items are in the schema, with the maintainer's agreement.

   **Mark every public value `@sensitive=false`.** A value anyone may read, such as a public RPC URL, a public contract address, a chain id or a site's own URL, is in code, docs and config on purpose. Left sensitive, `varlock scan --staged` refuses every commit of a file that quotes it: two real commits were blocked that way. Go through the items once more for these before the Proof, deciding from each item's name and the code that reads it, never from an env file's values.
2. **Ignore the values.** `.gitignore` holds `.env`, `.env.local` and `.env.*.local`. When an env file holding real values is already tracked, stop and tell the maintainer: it must leave the index (`git rm --cached`), and every value in it must be rotated, since git history keeps it.
3. Merge `package-fragment.json` into `package.json`. secretlint 14 has its recommended rules built in: the rule id in `.secretlintrc.json` works with no package of that name, so install none.
4. Copy `repo-owned/.secretlintrc.json`, `repo-owned/.secretlintignore` and `repo-owned/lint-staged.secret-safety.config.mjs`. `.secretlintignore` leaves out `.metastack/manifest.json`, whose recorded Proof holds the made-up credential the Proof planted. Add any test fixture that holds a fake key on purpose, one path per line.
5. **The check.** Give the starter entry in the answers' `checks`, after the commit gate's when both are on. Add a `fix` to it, since a public value is the refusal a committer can't work out alone: "When the value it names is public, such as a public RPC URL or contract address, mark it `@sensitive=false` in `.env.schema` and commit again."
6. **A scanner the repository's own hook already runs** on staged files, such as gitleaks or secretlint in a hook runner's hook, runs once: move that step into the check, or leave it there and keep that scanner out of the check, never both. The commit gate's guide, "With a hook of the repository's own", says how to choose.
7. **With the quality gate on,** merge `knip-fragment.json` into `knip.json`, adding each list's entries to the same key. The check runs `lint-staged.secret-safety.config.mjs`, secretlint and varlock by name, which knip can't see, so without these entries the quality gate fails straight after setup. With the commit gate off, add `lint-staged` to `ignoreDependencies` too.
8. Run `bun install`, then commit nothing yet: the Proof comes first.

## On any other stack

- **Schema:** varlock works with any language that reads environment variables, run through `npx` or a standalone binary ([varlock installation](https://varlock.dev/getting-started/installation/)). Use it the same way.
- **Credential scan:** [gitleaks](https://github.com/gitleaks/gitleaks) is the stack-neutral choice: `gitleaks git --staged --redact --verbose` scans the staged changes, names each file and exits non-zero. Without `--verbose` it doesn't name the file, so the Proof can't pass. Run it in the check; when a hook runner already runs it, step 6 above applies. Put `.metastack/manifest.json` in `.gitleaksignore` or its `[allowlist]`.
- The check ends with the starter's closing line, so the refusal says what to do instead, in the repository's own commands, and its `fix` carries the sentence about public values. On npm, pnpm or yarn with secretlint and varlock, `node <skill folder>/scripts/fit.mjs hook secret-safety` prints the starter entry in that package manager's commands.
- A scanner the package manager doesn't install, such as gitleaks from Homebrew: `run` first tests for it and, when it is missing, prints the command that installs it at the version CI uses and exits non-zero. Write no setup script for it.

## Proof

Follow [references/guardrail-proof.md](../../references/guardrail-proof.md). The Installer proves this gate with a real `git commit` of the planted file alone, so the plant must pass every check that runs before this one, such as the commit gate's. Never plant a real secret, or a fixed one copied from anywhere: build a made-up credential at run time, such as `node -e "console.log('https://planted:' + require('crypto').randomBytes(12).toString('hex') + '@example.com/')"`. It is recorded in the Manifest's Proof, so it must be worthless.

| Kind | Planted file | Planted text | Fix words |
| --- | --- | --- | --- |
| staged-secret | `planted-secret.txt` | a URL with a password, `https://planted:<24 random hex characters>@example.com/`, built at run time | `found basic auth credential` |

On another stack, take the fix words from the scanner's own message for the planted line (gitleaks prints the `RuleID`, such as `generic-api-key`).

The check runs more than one scanner, and the first can refuse the plant with the right words while a later one crashes on every commit. The planted secret can't tell those apart; the harmless commit the Proof makes after it can, and a hook that refuses it is refused as broken.

The Proof plants a credential secretlint recognises. It can't plant the value of one of the repository's own secrets, since that would put a real value in a file, so `varlock scan` is checked by its own tests, not by the Proof; say so in the bootstrap summary.

**A checkout without its tools.** The check runs wherever Metastack is set up on the machine and the checkout's Manifest names it. A checkout where the scanners aren't installed (no `node_modules`) gets every commit refused with "its tools aren't installed. Run `bun install`", the same way the commit gate refuses when its tools are missing. On a machine without Metastack nothing runs the check.

**A commit stopped halfway.** While the check runs, lint-staged hides the unstaged edits of partly staged files in a backup stash and puts them back when it ends. A commit killed in between (Ctrl-C twice, a crash) can leave them out of the working copy. Find the stash named `lint-staged automatic backup` with `git stash list --format="%h %s"` and restore it with `git apply --index <hash>`, as [lint-staged's own docs](https://github.com/lint-staged/lint-staged#command-line-flags) say.

**What it does not catch.** A secret in a file type or shape the scanner doesn't know and that the schema doesn't declare; a secret inside a binary file (any file holding a NUL byte), which secretlint doesn't read; a declared secret whose value isn't available in this clone, since varlock can only look for values it can resolve; a secret already in git history (rotate it); a commit made with `--no-verify`, on a machine without Metastack, or on a branch older than the repository's setup, which has no Manifest; and an agent that reads an env file anyway. The workflow guide forbids that last one, but nothing here blocks it: Metastack adds no coding agent hooks (ADR 0007). For a hard boundary, varlock's [`varlock proxy run`](https://varlock.dev/guides/ai-tools/) gives an agent placeholder values only; offer it to the maintainer as an option.
