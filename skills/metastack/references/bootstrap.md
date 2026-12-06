# Bootstrap: inspect, interview once, write the root map

Paths starting `modules/` are inside this skill's folder.

## 1. Inspect

Read the repository before saying anything. Find every trait below, and note the file that shows each one. Inspection is done when each trait has a value or "none found", with its evidence. In a monorepo, find the package traits for every workspace package, not only the root.

| Trait | Where it shows |
| --- | --- |
| Language and runtime, per package | `tsconfig.json` (TypeScript); `bun.lock`, `bun.lockb` or `bunfig.toml` (Bun); `engines`, `.nvmrc`, `.node-version` (Node); `pyproject.toml`, `go.mod`, `Cargo.toml`, `foundry.toml`, `Gemfile` |
| Package manager, per package | The lockfile, or `packageManager` in `package.json` |
| UI, per package | `vite.config.*`, `next.config.*`, `astro.config.*`, `index.html`; `components.json` means shadcn; react, vue or svelte in dependencies |
| Database, per package | `prisma/`, `drizzle.config.*`, `supabase/`, a migrations folder, a database client in dependencies, a database service in a compose file |
| CI provider | `.github/workflows/`, `.gitlab-ci.yml`, `.circleci/`, `azure-pipelines.yml`, `bitbucket-pipelines.yml`, `.buildkite/` |
| Git remote | `git remote get-url origin` |
| Default branch | `git symbolic-ref --short refs/remotes/origin/HEAD` without its `origin/`; with no remote, the current branch |
| Install command | The command that installs the locked dependencies without changing the lockfile: `bun install --frozen-lockfile`, `npm ci`, `pnpm install --frozen-lockfile`, `yarn install --immutable`, `uv sync --locked`. In a monorepo, one command line that installs every package, each from its own folder. `null` when there is nothing to install |
| Instruction files | `AGENTS.md` and `CLAUDE.md` at any depth, `GEMINI.md`, `.cursorrules`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.windsurfrules`, `CONTRIBUTING.md`, any coding-standards or style doc |
| Hook runner | `.husky/`, `lefthook.yml`, `.pre-commit-config.yaml`, `simple-git-hooks` in `package.json`, `git config core.hooksPath` |
| Monorepo layout | `workspaces` in `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `nx.json`, `go.work`, a Cargo `[workspace]`. A folder with its own manifest outside the workspaces (a `services/api/pyproject.toml`) is a package too |
| Name and description | The README's title and first paragraph, the root manifest's `name` and `description` |
| Skill folder habit | Whether `.agents/skills/` or `.claude/skills/` is tracked in git or ignored |

For each instruction file, list every rule it states, one line each. This inventory is what step 4 checks against.

## 2. Report and confirm, in one round

Send the maintainer one message holding:

- **What you found:** each trait with its evidence, as a table. In a monorepo, one row per package for the package traits.
- **The Engineering System it means:** the Tested Environment when every package is TypeScript on Bun, every UI is Vite with shadcn, and there is a UI; otherwise an Adapted Engineering System fitted to the stack you found.
- **The repository's name and one-line description,** for the root map. Propose them from what you found.
- **Optional metastack Modules:** the "Offer" section of each `modules/<m>/module.md` other than core, with the recommendation it gives. The maintainer turns each on or leaves it off.
- **Their preferences:** each question in the `choices.json` of every enabled module (`modules/core/choices.json` for core), with its values and the default marked as the recommendation. Add the skill folder question only when the repository shows no habit, recommending committing them so teammates and cloud agents get the same skills.
- **What happens to existing instruction files:** your plan from step 4, so the maintainer approves it now.

Ask the maintainer to confirm everything or correct what is wrong, in one reply. A trait you detected is part of this one confirmation, never a question of its own. On an empty repository nothing is detected: put the intended stack in the same round, with the Tested Environment as the recommended default. Apply their corrections without asking again; ask a follow-up only when a correction is ambiguous.

## 3. Build the answers

One JSON object, with every value the maintainer confirmed:

```json
{
  "traits": {
    "repository": { "ci": "github-actions", "remote": "github.com/acme/app", "instructionFiles": ["AGENTS.md"], "hookRunner": "husky", "monorepo": "bun-workspaces", "defaultBranch": "main", "installCommand": "bun install --frozen-lockfile" },
    "packages": {
      "apps/web": { "language": "typescript", "runtime": "bun", "packageManager": "bun", "ui": { "framework": "react", "bundler": "vite", "components": "shadcn" }, "database": null },
      "packages/db": { "language": "typescript", "runtime": "bun", "packageManager": "bun", "ui": null, "database": "postgres" }
    }
  },
  "modules": ["worktree"],
  "choices": { "commit-approval": "maintainer", "merge-approval": "maintainer" },
  "repoOwned": ["AGENTS.md", "docs/agents/CODING-STANDARDS.md"]
}
```

- Values are lowercase names. Use `null` for none found. The Installer labels the Tested Environment from exactly these spellings: `language` `typescript`, `runtime` `bun`, `ui.bundler` `vite`, `ui.components` `shadcn`. `ui.bundler` is the build tool or framework that serves the UI (`vite`, `next`, `astro`).
- A single-package repository has one package, `"."`.
- `modules` lists the optional modules the maintainer turned on; core is always on. To turn one on later, run the Installer with the answers again and list every module that stays on. A module's `requires.json` names the repository traits it needs.
- `remote` is `host/owner/name`: no scheme, user name or token.
- `repoOwned` lists every instruction file step 4 will write or edit: the root map, the coding standards, and any existing instruction file you change. Other files you touch, such as `.gitignore`, stay out of it.

## 4. Write the Repo-owned Files

Run this after the Installer exits 0, so the Manifest's `environment` is set.

- **Root map, `AGENTS.md`.** Start from `modules/core/repo-owned/AGENTS.md` and replace each `<...>` line. Copy the Engineering System line that matches the Manifest's `environment`. Build the "Rules and what enforces them" table from the `rules.md` of each enabled module, in the Manifest's module order, then add a row for each rule from the inventory that isn't a judgment call: name the tool that enforces it, or write "Nothing yet".
- **Coding standards, `docs/agents/CODING-STANDARDS.md`.** Start from `modules/core/repo-owned/docs/agents/CODING-STANDARDS.md`. Keep judgment calls only: a rule a tool could check goes to the root map's table if a tool enforces it, and is left out otherwise.

Each rule lives in exactly one file. Before writing a starter line, check the inventory: when an existing file already states that rule, leave the line out of the starter.

When the repository already has instruction files:

- **An existing `AGENTS.md`** stays the root map. Keep every line of it and add what the starter has that it lacks: the Engineering System line, the pointers, and the table.
- **An existing root `CLAUDE.md`** with no `AGENTS.md`: recommend moving its content into `AGENTS.md`, keeping every rule (its judgment calls go to the coding standards instead), and leaving `CLAUDE.md` as the one line `@AGENTS.md`. When the maintainer declines, leave its content where it is, add `@AGENTS.md` as its first line, and point to it from the root map.
- **An existing standards or style doc** stays where it is and stays the coding standards. Add the starter's lines to it, point to it from the root map instead of writing `docs/agents/CODING-STANDARDS.md`, and list its path in `repoOwned` in place of that one.
- **Any other instruction file** stays as it is, with a pointer from the root map that names it by its path and what it holds.
- **A tool that enforces a rule only in part** (CI runs the tests on push, not before every claim) goes in the table with what it covers, in those words.
- **A committed symlink** among them: recommend replacing it with a real file or an `@` import line, since symlinks break on Windows checkouts.

For each enabled module other than core, follow the "At bootstrap" section of its `modules/<m>/module.md`, and list any instruction file it has you edit in `repoOwned`.

The step is done when every rule in the inventory is found in exactly one file afterwards, and every enabled module's "At bootstrap" section is done. Check them one by one and quote the result in your summary.
