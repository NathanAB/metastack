# Bootstrap: inspect, interview one question at a time, write `AGENTS.md`

Paths starting `modules/` are inside this skill's folder.

## 1. Inspect

Read the repository before saying anything. Find every trait below, and note the file that shows each one. Inspection is done when each trait has a value or "none found", with its evidence. In a monorepo, find the package traits for every workspace package, not only the root.

| Trait | Where it shows |
| --- | --- |
| Language and runtime, per package | `tsconfig.json` (TypeScript); `bun.lock`, `bun.lockb` or `bunfig.toml` (Bun); `engines`, `.nvmrc`, `.node-version` (Node); `pyproject.toml`, `go.mod`, `Cargo.toml`, `foundry.toml`, `Gemfile` |
| Package manager, per package | The lockfile, or `packageManager` in `package.json` |
| UI, per package | `vite.config.*`, `next.config.*`, `astro.config.*`, `index.html`; `components.json` means shadcn; react, vue or svelte in dependencies. `ui.components` is the component library found in the package's dependencies (`shadcn`, `mui` and the like), and `null` only when there is none |
| Database, per package | `prisma/`, `drizzle.config.*`, `supabase/`, a migrations folder, a database client in dependencies, a database service in a compose file |
| CI provider | `.github/workflows/`, `.gitlab-ci.yml`, `.circleci/`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `.buildkite/` |
| Update bot | `.github/dependabot.yml`, `renovate.json`, `.renovaterc*`, `.github/renovate.json*`, a `renovate` key in `package.json` |
| Environment secrets | `.env.example`, `.env.schema`, and env files by name only (`git ls-files` and `ls -a`, never their contents: `.env` and `.env.local` hold real values); code reading the environment (`process.env`, `import.meta.env`, `Bun.env`, `os.environ`, `os.Getenv`). Note whether an env file holding values is tracked in git |
| Git remote | `git remote get-url origin` |
| Default branch | `git symbolic-ref --short refs/remotes/origin/HEAD` without its `origin/`; with no remote, the current branch |
| Install command | The command that installs the locked dependencies without changing the lockfile: `bun install --frozen-lockfile`, `npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`, `uv sync --locked`. In a monorepo, one command line that installs every package, each from its own folder. `null` when there is nothing to install |
| Instruction files | `AGENTS.md` and `CLAUDE.md` at any depth, `GEMINI.md`, `.cursorrules`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.windsurfrules`, `CONTRIBUTING.md`, any coding-standards or style doc |
| Hook runner | `.husky/`, `lefthook.yml`, `.pre-commit-config.yaml`, `simple-git-hooks` in `package.json`, `git config core.hooksPath` |
| Infrastructure | `*.tf` outside `.terraform/` (Terraform), `Dockerfile`, `compose.yaml` or `docker-compose.yml` (Docker), `*.pkr.hcl` (Packer), `Pulumi.yaml` (Pulumi), `cdk.json` (CDK) |
| Local hooks | Files in `.git/hooks/` not ending in `.sample`, and Git LFS (`filter=lfs` in `.gitattributes`), whose hooks live there. Setting `core.hooksPath` stops them all |
| Monorepo layout | `workspaces` in `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `nx.json`, `go.work`, a Cargo `[workspace]`. A folder with its own manifest outside the workspaces (a `services/api/pyproject.toml`) is a package too |
| Name and description | The README's title and first paragraph, the root manifest's `name` and `description` |
| Skill folder habit | Whether `.agents/skills/` or `.claude/skills/` is tracked in git or ignored |
| Skills already installed | `skills-lock.json`, and skill folders under `.agents/skills/` or `.claude/skills/` |

For each instruction file, list every rule it states, one line each. This inventory is what step 4 checks against.

## 2. Interview, one question at a time

Each message asks exactly one question and nothing else. Write it as a line or two of what the maintainer needs to know, then the choices as a numbered list with your recommendation first and marked "(recommended)". Keep a message to eight lines, in the plain words SKILL.md asks for. The message's first words are the question's own content: no account of what you ran, found or will do, no "next question", no repeating or acknowledging the last answer, no evidence, no tool lists, nothing a later question covers. A choice is at most eight words and ends at "(recommended)" when it carries that mark: no colon, clause or sentence of explanation after it. The maintainer answers with a number, with `y` for the recommended choice, or in their own words. When your coding agent gives you a tool that asks the maintainer to pick among options, use it with the same choices. When the maintainer asks about a choice, give its detail, such as the evidence for a trait, the full skill list or the command a guardrail would run, then ask the question again.

Ask these in order. Skip one the maintainer has already answered, and one with nothing to ask.

1. **What you found.** The message begins with the stack line itself. Three lines: the stack (the language, runtime, package manager, UI, database and CI you found, and only those); whether Metastack is tested on it; the repository's name and one-line description, proposed from what you found. Metastack is tested on the stack, the Tested Environment, when every package is TypeScript on Bun, every UI is Vite with shadcn, and there is a UI: say Metastack is tested end to end on this stack. Otherwise it is an Adapted Engineering System: say Metastack isn't tested on this stack, so you'll prove each guardrail here. In a monorepo, one stack line per package. Add a line for a trait only when you are unsure of it. The choices, in this order and with none marked as recommended: "Yes", "Yes, and use every recommendation", "No, let me correct it". A plain yes means the first. On an empty repository nothing is detected: propose the intended stack instead, with the Tested Environment as the recommended default, and ask the later questions for the stack the maintainer confirms. Propose only the language, runtime, package manager, UI and database: CI, an update bot and the other repository traits stay "none found" until the repository has them.
2. **The skills.** Run `node <skill folder>/scripts/skills.mjs offer --answers .metastack/answers.json`, after writing `{ "traits": <the traits the maintainer confirmed> }` to `.metastack/answers.json` with your file tool. The script deletes the file once it has read it. It summarizes each pack the traits call for and names the packs available on request. Pass on one line: the packs by name and the number of skills in all. Leave out where a pack came from and what it was written for. Pass on each "Note on" line, since it says what a skill does beyond the repository. The choices: "Install them" and "Show me the list first". On the second, show the packs with their skills (the same command with `--full`) and the packs available on request, take what the maintainer adds or drops, and go on. Skills already installed stay theirs: Metastack leaves them as they are and doesn't mark them.
3. **Each question in `modules/core/choices.json`,** one message each: its `question`, and each of its values as a choice, the default first, such as "You" and "Agents, once the checks pass".
4. **The skill folders,** only when the repository shows no habit: commit them, so teammates and cloud agents get the same skills (recommended), or keep them out of git.
5. **The guardrails.** One message listing each opt-in module you offer, numbered: its plain lowercase name and its `summary` from `module.json`, word for word, and nothing more. Each folder under `modules/` with a `module.json` is one. Offer one whose `requires` names a trait only when the repository or a package has it: the Closed Design System's `ui` holds when any package has a UI. Follow each module's guide's "When to offer it": secret safety needs environment secrets, and supply-chain defaults are fitted to the package manager and CI found. Say nothing about the ones you aren't offering. Recommend all you list. The maintainer replies `y` for all of them, or with the numbers to leave off. A module with a `guardrail` key is a Guardrail: for one whose `trigger` is `command` or `install`, work out the command you propose (its guide says how) and give it when the maintainer asks about that guardrail; it needs no question of its own.
6. **The existing instruction files,** only when the repository has some: your plan from step 4 in at most two lines and no list, saying what stays and what moves where. The choices: "Go ahead" and "Leave them as they are".
7. **Each choice a module turned on leaves open,** one message each: a question in the module's `choices.json`, such as the Closed Design System's visual-restraint rules; whether existing violations get a baseline or get fixed, when there are some (each module's `guide.md` says how); the commit gate's optional type check at commit time.

**Fewer questions.** "Yes, and use every recommendation" at question 1 takes the recommended choice of every question left: send one message listing what you are about to set up, one short line each, and carry on without waiting for a reply. The same holds whenever the maintainer says to use your recommendations for the rest. A reply that already answers a later question settles it. Apply the maintainer's corrections without asking again; ask a follow-up only when a correction is ambiguous. A trait you detected is never a question of its own. When a correction changes a trait, run `offer` again.

## 3. Build the answers

One JSON object, with every value the maintainer confirmed:

```json
{
  "traits": {
    "repository": { "ci": "github-actions", "remote": "github.com/acme/app", "instructionFiles": ["AGENTS.md"], "hookRunner": "husky", "monorepo": "bun-workspaces", "defaultBranch": "main", "installCommand": "bun install --frozen-lockfile", "infrastructure": ["terraform", "docker"], "updateBot": "dependabot", "envSecrets": [".env.example", "apps/web/src/env.ts"], "rebuildable": ["apps/web/dist"] },
    "packages": {
      "apps/web": { "language": "typescript", "runtime": "bun", "packageManager": "bun", "ui": { "framework": "react", "bundler": "vite", "components": "shadcn" }, "database": null },
      "packages/db": { "language": "typescript", "runtime": "bun", "packageManager": "bun", "ui": null, "database": "postgres" }
    }
  },
  "modules": ["commit-gate", "quality-gate", "secret-safety", "supply-chain", "worktree"],
  "commands": { "quality-gate": "bun run check", "supply-chain": "bun install" },
  "choices": { "commit-approval": "maintainer", "merge-approval": "maintainer" },
  "repoOwned": ["AGENTS.md", "docs/agents/CODING-STANDARDS.md", ".githooks/pre-commit.d/commit-gate", "lint-staged.config.mjs", "knip.json", "tsconfig.test.json", ".github/workflows/quality-gate.yml", ".env.schema", ".githooks/pre-commit.d/secret-safety", ".secretlintrc.json", ".secretlintignore", "lint-staged.secret-safety.config.mjs", "bunfig.toml"],
  "skills": { "packs": ["research"], "add": [], "drop": ["retro"] },
  "skillFolders": "committed"
}
```

- Values are lowercase names. Use `null` for none found. The Installer labels the Tested Environment from exactly these spellings: `language` `typescript`, `runtime` `bun`, `ui.bundler` `vite`, `ui.components` `shadcn`. `ui.bundler` is the build tool or framework that serves the UI (`vite`, `next`, `astro`).
- A single-package repository has one package, `"."`.
- `remote` is `host/owner/name`: no scheme, user name or token.
- `modules` lists the opt-in modules the maintainer turned on. A declined one is left out, and nothing of it is written.
- `commands` gives, for each enabled Guardrail whose `trigger` is `command` or `install`, the command the maintainer confirmed. The Installer refuses answers without it.
- `envSecrets` lists the paths that show environment secrets, or `null` when none were found. `updateBot` is `dependabot`, `renovate` or `null`.
- `rebuildable`, for the worktree module, lists the ignored folders only the build writes, by path from the repository root, or `[]`. Worktree teardown deletes these with a finished worktree; see the module's guide.
- `infrastructure` lists the infrastructure tools found, by the lowercase names in step 1 (`terraform`, `docker`, `packer`, `pulumi`, `cdk`), or `[]`.
- `skills` holds only the maintainer's changes to what `offer` recommended: `packs` they asked for, Catalog skills to `add`, and skills to `drop`. Leave each list empty when they took the recommendation.
- `skillFolders` is `committed` or `ignored`: the repository's habit, or the maintainer's answer.
- `repoOwned` lists every instruction file step 4 will write or edit, and every new file step 5 will write for a Guardrail: `AGENTS.md`, the coding standards, and any existing instruction file you change. Other files you touch, such as `.gitignore`, stay out of it.

## 4. Write the Repo-owned Files

Run this after the Installer exits 0, so the Manifest's `environment` is set.

- **`AGENTS.md`.** Start from `modules/core/repo-owned/AGENTS.md` and replace each `<...>` line. Copy the line under "Metastack setup" that matches the Manifest's `environment`. Build the "Rules and what enforces them" table last, after step 5: start from the rows `install.mjs --rules` prints, then add a row for each rule from the inventory that a tool checks, in whole or in part, and that doesn't stay in a file `AGENTS.md` points to: name that tool and what it covers. "Nothing yet" rows are only the ones `install.mjs --rules` prints for Metastack's own rules; never write one for a repository's own rule. A file that stays as it is keeps its own rules, and the table doesn't repeat them.
- **Coding standards, `docs/agents/CODING-STANDARDS.md`.** Start from `modules/core/repo-owned/docs/agents/CODING-STANDARDS.md`. It holds every rule from the inventory that no tool checks.

Every pointer or description in `AGENTS.md` says where a thing is and when to read it, and never restates a rule: write "`docs/api.md`: read before you change an endpoint", not what every endpoint must do. Each rule from the repository's own files lands in exactly one place: a row in the table in `AGENTS.md` when a tool checks it, in whole or in part, otherwise the coding standards. Ask that one question of each rule, and put the rule where the answer sends it. Before writing a starter line, check the inventory: when an existing file already states that rule, leave the line out of the starter.

When the repository already has instruction files:

- **An existing `AGENTS.md`** stays where it is. Keep every line of it that isn't one of its rules; move each rule to the one place the paragraph above sends it. Add what the starter has that it lacks: the "Metastack setup" line, the pointers, and the table.
- **An existing root `CLAUDE.md`** with no `AGENTS.md`: recommend moving its content into `AGENTS.md`, keeping every rule in the one place the paragraph above sends it, and leaving `CLAUDE.md` as the one line `@AGENTS.md`. When the maintainer declines, leave its content where it is, add `@AGENTS.md` as its first line, and point to it from `AGENTS.md`.
- **An existing standards or style doc** stays where it is and stays the coding standards. Add the starter's lines to it, and only the rules no tool checks from an instruction file whose content moves into it, such as a root `CLAUDE.md`; never from a file that stays as it is. Of that file's rules, the rest go to the table in `AGENTS.md`. Point to it from `AGENTS.md` instead of writing `docs/agents/CODING-STANDARDS.md`, and list its path in `repoOwned` in place of that one.
- **Any other instruction file** stays as it is, with a pointer from `AGENTS.md` that names it by its path and says when to read it ("before UI work"). The pointer doesn't restate or sum up the file's rules, since that puts each rule in two files.
- **A tool that enforces a rule only in part** (CI runs the tests on push, not before every claim) goes in the table with what it covers, in those words.
- **A committed symlink** among them: recommend replacing it with a real file or an `@` import line, since symlinks break on Windows checkouts.

The step is done when every rule in the inventory is found in exactly one file afterwards. Check them one by one and quote the result in your summary.

## 5. Set up each module, and prove each Guardrail

Run this after the Installer exits 0, before you write the table in `AGENTS.md`, for each module it printed under "Modules turned on": every opt-in module at a bootstrap, and the newly enabled ones and each Guardrail `install.mjs --rules` names with no Guardrail Proof recorded on a later run. For a module whose `module.json` has a `guardrail` key, follow its `guide.md` to write the fitted check, then prove it with [guardrail-proof.md](guardrail-proof.md). For any other module, follow its `guide.md`'s set-up until its own done line holds.

Every tool a gate runs skips `.metastack/`, `skills-lock.json` and the skill folders (`.agents/` and the like): add them to each tool's ignore list (the formatter's, the linter's, the test runner's, the dead-code tool's). A tool that reads `.gitignore`, such as Prettier 3 or knip, needs no entry for a folder git ignores; ESLint and Vitest need one either way (Vitest: `--exclude '.agents/**'` in the gate's command, which keeps its default excludes). Run the repository's checks before and after: a check that passed before Metastack was installed passes after. Format every file you wrote, `AGENTS.md` included, with the repository's formatter.

The step is done when `install.mjs --rules` prints a row for every enabled Guardrail, or names each one that is not enforced and you have told the maintainer why. A Guardrail that is not enforced keeps the files the Installer wrote, so the maintainer can fix it and prove it again. A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit: undo the edits its guide made to the repository's existing files (`package.json`, CI, tool configs), so they are as the repository had them. Keep the Installer's own files: with no Proof recorded, the Manifest and `install.mjs --rules` show it as not enforced, and the table in `AGENTS.md` has no row for it. Tell the maintainer it is not enforced and the one thing they do next, such as installing its tools or proving it once the app exists. A commit never wires in a check that can't run. Only a Proof that ran and saw the Guardrail let the planted violation through holds the commit (SKILL.md step 7).
