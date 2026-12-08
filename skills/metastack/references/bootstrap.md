# Bootstrap: inspect, interview once, write the root map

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

## 2. Report and confirm, in one round

Send the maintainer one message holding:

- **What you found:** each trait with its evidence, as a table. In a monorepo, one row per package for the package traits.
- **The Engineering System it means:** the Tested Environment when every package is TypeScript on Bun, every UI is Vite with shadcn, and there is a UI; otherwise an Adapted Engineering System fitted to the stack you found.
- **The repository's name and one-line description,** for the root map. Propose them from what you found.
- **The Upstream Skills:** the output of `node <skill folder>/scripts/skills.mjs offer --answers .metastack/answers.json`, after writing `{ "traits": <the traits you found> }` to `.metastack/answers.json` with your file tool. The script deletes the file once it has read it. It summarizes each pack the traits call for and names the packs available on request. Pass on each "Note on" line with its pack: it says what that skill does beyond the repository. Tell the maintainer they can ask for the full skill list (the same command with `--full`), add or drop any skill, or ask for another pack. Skills already installed stay theirs: Metastack leaves them as they are and doesn't mark them.
- **Their preferences:** each question in the `choices.json` of every enabled module (`modules/core/choices.json` for core), with its values and the default marked as the recommendation. Add the skill folder question only when the repository shows no habit, recommending committing them so teammates and cloud agents get the same skills.
- **The opt-in modules:** each folder under `modules/` with a `module.json`, by its `question`, with its `default` as the recommendation. Offer one whose `requires` names a trait only when the repository or a package has it: the Closed Design System's `ui` holds when any package has a UI. Follow each module's guide's "When to offer it": secret safety needs environment secrets, and supply-chain defaults are fitted to the package manager and CI found, naming each protection that the package manager's version or the CI provider can't give. Ask each question in the `choices.json` of a module the maintainer turns on, such as the Closed Design System's visual-restraint rules, in the same round. A module with a `guardrail` key is a Guardrail: for one whose `trigger` is `command` or `install`, propose its command (its guide says how); say which tools it would run here, which you would add, and whether existing violations call for a baseline (each module's `guide.md` says how). For the commit gate, also offer the optional type check at commit time.
- **What happens to existing instruction files:** your plan from step 4, so the maintainer approves it now.

Ask the maintainer to confirm everything or correct what is wrong, in one reply. A trait you detected is part of this one confirmation, never a question of its own. On an empty repository nothing is detected: put the intended stack in the same round, with the Tested Environment as the recommended default, and make every offer for that stack in the same round (run `offer` with its traits, and offer the modules, their questions and the Upstream Skills it means), so one reply settles everything. Leave no offer for after the reply. Apply their corrections without asking again; ask a follow-up only when a correction is ambiguous. When a correction changes a trait, run `offer` again and carry the new packs into the answers without another round.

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
- `repoOwned` lists every instruction file step 4 will write or edit, and every new file step 5 will write for a Guardrail: the root map, the coding standards, and any existing instruction file you change. Other files you touch, such as `.gitignore`, stay out of it.

## 4. Write the Repo-owned Files

Run this after the Installer exits 0, so the Manifest's `environment` is set.

- **Root map, `AGENTS.md`.** Start from `modules/core/repo-owned/AGENTS.md` and replace each `<...>` line. Copy the Engineering System line that matches the Manifest's `environment`. Build the "Rules and what enforces them" table last, after step 5: start from the rows `install.mjs --rules` prints, then add a row for each rule from the inventory that a tool checks, in whole or in part, and that doesn't stay in a file the root map points to: name that tool and what it covers. "Nothing yet" rows are only the ones `install.mjs --rules` prints for Metastack's own rules; never write one for a repository's own rule. A file that stays as it is keeps its own rules, and the table doesn't repeat them.
- **Coding standards, `docs/agents/CODING-STANDARDS.md`.** Start from `modules/core/repo-owned/docs/agents/CODING-STANDARDS.md`. It holds every rule from the inventory that no tool checks.

Every pointer or description in the root map says where a thing is and when to read it, and never restates a rule: write "`docs/api.md`: read before you change an endpoint", not what every endpoint must do. Each rule from the repository's own files lands in exactly one place: a row in the root map's table when a tool checks it, in whole or in part, otherwise the coding standards. Ask that one question of each rule, and put the rule where the answer sends it. Before writing a starter line, check the inventory: when an existing file already states that rule, leave the line out of the starter.

When the repository already has instruction files:

- **An existing `AGENTS.md`** stays the root map. Keep every line of it that isn't one of its rules; move each rule to the one place the paragraph above sends it. Add what the starter has that it lacks: the Engineering System line, the pointers, and the table.
- **An existing root `CLAUDE.md`** with no `AGENTS.md`: recommend moving its content into `AGENTS.md`, keeping every rule in the one place the paragraph above sends it, and leaving `CLAUDE.md` as the one line `@AGENTS.md`. When the maintainer declines, leave its content where it is, add `@AGENTS.md` as its first line, and point to it from the root map.
- **An existing standards or style doc** stays where it is and stays the coding standards. Add the starter's lines to it, and only the rules no tool checks from an instruction file whose content moves into it, such as a root `CLAUDE.md`; never from a file that stays as it is. Of that file's rules, the rest go to the root map's table. Point to it from the root map instead of writing `docs/agents/CODING-STANDARDS.md`, and list its path in `repoOwned` in place of that one.
- **Any other instruction file** stays as it is, with a pointer from the root map that names it by its path and says when to read it ("before UI work"). The pointer doesn't restate or sum up the file's rules, since that puts each rule in two files.
- **A tool that enforces a rule only in part** (CI runs the tests on push, not before every claim) goes in the table with what it covers, in those words.
- **A committed symlink** among them: recommend replacing it with a real file or an `@` import line, since symlinks break on Windows checkouts.

The step is done when every rule in the inventory is found in exactly one file afterwards. Check them one by one and quote the result in your summary.

## 5. Set up each module, and prove each Guardrail

Run this after the Installer exits 0, before you write the root map's table, for each module it printed under "Modules turned on": every opt-in module at a bootstrap, and the newly enabled ones and each Guardrail `install.mjs --rules` names with no Guardrail Proof recorded on a later run. For a module whose `module.json` has a `guardrail` key, follow its `guide.md` to write the fitted check, then prove it with [guardrail-proof.md](guardrail-proof.md). For any other module, follow its `guide.md`'s set-up until its own done line holds.

Every tool a gate runs skips `.metastack/`, `skills-lock.json` and the skill folders (`.agents/` and the like): add them to each tool's ignore list (the formatter's, the linter's, the test runner's, the dead-code tool's). A tool that reads `.gitignore`, such as Prettier 3 or knip, needs no entry for a folder git ignores; ESLint and Vitest need one either way (Vitest: `--exclude '.agents/**'` in the gate's command, which keeps its default excludes). Run the repository's checks before and after: a check that passed before Metastack was installed passes after. Format every file you wrote, the root map included, with the repository's formatter.

The step is done when `install.mjs --rules` prints a row for every enabled Guardrail, or names each one that is not enforced and you have told the maintainer why. A Guardrail that is not enforced keeps the files the Installer wrote, so the maintainer can fix it and prove it again. A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit: undo the edits its guide made to the repository's existing files (`package.json`, CI, tool configs), so they are as the repository had them. Keep the Installer's own files: with no Proof recorded, the Manifest and `install.mjs --rules` show it as not enforced, and the root map's table has no row for it. Tell the maintainer it is not enforced and the one thing they do next, such as installing its tools or proving it once the app exists. A commit never wires in a check that can't run. Only a Proof that ran and saw the Guardrail let the planted violation through holds the commit (SKILL.md step 7).
