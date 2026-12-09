# Bootstrap: inspect, say what you will set up, write `AGENTS.md`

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

## 2. Say what you will set up, and ask once

A maintainer who installs Metastack has already chosen what it does: the skills, the guardrails and the way of working. Don't ask them to choose each again. Send one message that says what you are about to set up, short enough to take in at a glance, and ask once.

**The plan.** Your first message is this and nothing else, with nothing before it, not even a line saying you have inspected the repository:

```
TypeScript on Node with npm and Astro.

I'll set up:
- 82 skills for planning, building, UI and security
- 6 guardrails: commit gate, closed design system, quality gate, secret safety, supply-chain defaults, worktrees
- oxlint, Prettier and knip, which the guardrails need
- Agents commit once the checks pass. You approve each merge.

Go ahead?
1. Yes
2. Let me change something
```

- **The stack sentence** is the language, runtime, package manager, UI and database you found, leaving out each one the repository doesn't have. Say nothing about whether Metastack is tested on this stack: the maintainer has nothing to decide from it, and the line under "Metastack setup" in `AGENTS.md` records it. The stack is the Tested Environment when every package is TypeScript on Bun, every UI is Vite with shadcn, and there is a UI; otherwise the repository gets an Adapted Engineering System. In a monorepo, one stack sentence per package. Add a sentence for a trait only when you are unsure of it. The repository's name and one-line description are yours to write from what you found.
- **The skills line** is the number of skills and what they are for. Get it from `node <skill folder>/scripts/skills.mjs offer --answers .metastack/answers.json`, after writing `{ "traits": <the traits you found> }` to `.metastack/answers.json` with your file tool. The script deletes the file once it has read it. It summarizes each pack the traits call for and names the packs available on request: install what it recommends. Leave out where a pack came from. Each "Note on" line says what a skill does beyond the repository, and goes in your closing report. Skills already installed stay theirs: Metastack leaves them as they are and doesn't mark them.
- **The guardrails line** is how many, then each by its plain lowercase name, and nothing more. Each folder under `modules/` with a `module.json` is an opt-in module: turn on every one that fits. One whose `requires` names a trait fits only when the repository or a package has it: the Closed Design System's `ui` holds when any package has a UI, and a check of the repository's own that covers some of the same ground is no reason to leave a module out: fit it around that check. Follow each module's guide's "When to offer it": secret safety needs environment secrets, and supply-chain defaults are fitted to the package manager and CI found. Say nothing about the ones that don't fit. A module with a `guardrail` key is a Guardrail: for one whose `trigger` is `command` or `install`, work out the command (its guide says how), and give it when the maintainer asks.
- **The tools line** names every tool the guardrails need that the repository doesn't have or can't run, worked out across every module before you send the message. Leave the line out when there is none. Say a replacement as one: "oxlint in place of ESLint, which can't run on this TypeScript version".
- **The last line** is who approves, from each `default` in `modules/core/choices.json`: agents commit once the checks pass, and the maintainer approves each merge.

Each line is at most fifteen words, in the plain words SKILL.md asks for. The message names no file, folder, command or setting, holds no parentheses and no line beyond these, and gives no evidence and no account of what you ran. The two choices are these words, with neither marked as recommended. The plan carries no other question, and no message follows a yes to ask leave to run commands outside a sandbox: SKILL.md's "In a sandbox" says why. When your coding agent gives you a tool that asks the maintainer to pick among options, use it with the same choices.

**The reply.** "Yes", `y` or any plain agreement: carry on, with no further message until the work needs one. A reply that changes something, in the maintainer's own words, settles it: apply it and carry on without asking again, and ask a follow-up only when it is ambiguous. "Let me change something" with nothing else: ask "What would you like to change?" and nothing more. When the maintainer asks about a line, give its detail, such as each guardrail's `summary` from `module.json` word for word, the full skill list (the same `offer` command with `--full`, with the packs available on request) or the command a guardrail would run, then ask "Go ahead?" again. When a correction changes a trait, run `offer` again.

**Settled without a question.** Take the recommended way for everything else, and give each in one line of your closing report:

- **The skill folders.** Commit them, so teammates and cloud agents get the same skills with no extra step: each skill's files once under `.agents/skills/`, and a link to them in every other skill folder. Keep them out of git only when an ignore line already covers the skill folders, whether it names `.agents/skills/` or all of `.agents/` or `.claude/`, or when the maintainer says to.
- **Each choice a module leaves open** takes the `default` in its `choices.json`, such as the Closed Design System's visual-restraint rules, off.
- **Everything a module's `guide.md` leaves open** has a recommended way there. That covers every existing violation, which the guide fixes or baselines, the commit gate's type check, which its guide turns on when it is quick here, and formatting the repository once when that leaves the code about as long as it was.

- **A check that can't be proven as the repository stands**, because a tool's output doesn't name the file or the repository's own script would need a change. Leave the repository's script as it is and that check unproven, and name it on the report's not-enforced line.

**The two questions that remain.** Each is one message that asks exactly one question and nothing else: one sentence of what the maintainer needs to know, when they need one, then the question, then the choices as a numbered list with your recommendation first and marked "(recommended)". The two sentences together are at most 30 words. A choice is at most eight words and ends at "(recommended)" when it carries that mark.

1. **A large reformat.** When formatting the repository would make the code more than one line in ten longer, whether to do it is the maintainer's taste, and neither choice is recommended. Nothing can measure it until the formatter is installed and fitted, so ask it in step 5, straight after the fitting. The quality gate's guide gives the message word for word, from `fit.mjs format-size`, as in "Formatting would add 13,000 lines to the code. Format it all now?".
2. **Something these instructions didn't expect,** as SKILL.md's "When the repository isn't what these instructions expect" says: one message, with your best alternative as the recommendation.

**An empty repository.** Nothing is detected, so the plan proposes a stack, and its question asks what the repository is. Your first message is this and nothing else:

```
This repository is empty, so I'd start it on TypeScript on Bun with React, Vite and shadcn, and no database.

I'll set up:
- 83 skills for planning, building, UI and security
- 4 guardrails: commit gate, closed design system, quality gate, worktrees
- Agents commit once the checks pass. You approve each merge.

What should it be called, and what is it for?
```

The first line proposes the intended stack, with the Tested Environment as the default: only the language, runtime, package manager, UI and database. CI, an update bot and the other repository traits stay "none found" until the repository has them. The lines under "I'll set up:" follow the same rules as in any plan, for the stack you propose. The last line is those words, with no numbered choices and no other question: not which stack, not whether it needs a database, not a guess at the name. A reply that names another stack settles it, as any correction does. Say nothing about whether Metastack is tested on the stack here either.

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
  "repoOwned": ["AGENTS.md", "docs/agents/coding-standards.md", ".githooks/pre-commit.d/commit-gate", "lint-staged.config.mjs", "knip.json", "tsconfig.test.json", ".github/workflows/quality-gate.yml", ".env.schema", ".githooks/pre-commit.d/secret-safety", ".secretlintrc.json", ".secretlintignore", "lint-staged.secret-safety.config.mjs", "bunfig.toml"],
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
- **Coding standards, `docs/agents/coding-standards.md`.** Start from `modules/core/repo-owned/docs/agents/coding-standards.md`. It holds every rule from the inventory that no tool checks, except the rules an existing `AGENTS.md` states, which stay there.

Every pointer or description in `AGENTS.md` says where a thing is and when to read it, and never restates a rule: write "`docs/api.md`: read before you change an endpoint", not what every endpoint must do. Each rule from the repository's own files lands in exactly one place. A rule an existing `AGENTS.md` states stays in `AGENTS.md`: the maintainer put it in the one file every agent has in context, and a rule moved behind a pointer is read only by an agent that follows the pointer. Any other rule goes to a row in the table in `AGENTS.md` when a tool checks it, in whole or in part, otherwise to the coding standards. Ask that one question of each such rule, and put the rule where the answer sends it. Before writing a starter line, check the inventory: when an existing file already states that rule, leave the line out of the starter.

When the repository already has instruction files:

- **An existing `AGENTS.md`** stays where it is, with every line of it, its rules included. Never move a rule out of it, into the coding standards or anywhere else, and never shorten one to a pointer: a run that did moved what a contract change must pass before review out of every agent's context. For a rule of its that a tool checks, add a table row that names the tool and leave the rule where it is. Add what the starter has that it lacks: the "Metastack setup" line, the pointers, and the table.
- **An existing root `CLAUDE.md`** with no `AGENTS.md`: move its content into `AGENTS.md`, keeping every rule in the one place the paragraph above sends it, and leave `CLAUDE.md` as the one line `@AGENTS.md`. When the maintainer said to leave their files as they are, leave its content where it is, add `@AGENTS.md` as its first line, and point to it from `AGENTS.md`.
- **An existing standards or style doc** stays where it is and stays the coding standards. Add the starter's lines to it, and only the rules no tool checks from an instruction file whose content moves into it, such as a root `CLAUDE.md`; never from a file that stays as it is. Of that file's rules, the rest go to the table in `AGENTS.md`. Point to it from `AGENTS.md` instead of writing `docs/agents/coding-standards.md`, and list its path in `repoOwned` in place of that one.
- **Any other instruction file** stays as it is, with a pointer from `AGENTS.md` that names it by its path and says when to read it ("before UI work"). The pointer doesn't restate or sum up the file's rules, since that puts each rule in two files.
- **A tool that enforces a rule only in part** (CI runs the tests on push, not before every claim) goes in the table with what it covers, in those words.
- **An instruction file that is a symlink to another**, such as `CLAUDE.md` linked to `AGENTS.md`: replace it with a real file whose first line is `@AGENTS.md`, so the coding agent that reads it loads `AGENTS.md` by an import it can follow. This is about instruction files only. The links the skills CLI makes in skill folders are committed as links, with no question.

None of this is a question for the maintainer: do it, and give it one line in your closing report, such as "Your rules from `CLAUDE.md` are now in `AGENTS.md` and the coding standards". Where a bullet recommends a move, make it.

The step is done when every rule in the inventory is found in exactly one file afterwards. Check them one by one, and report only a rule you couldn't place.

## 5. Set up each module, and prove each Guardrail

Run this after the Installer exits 0, before you write the table in `AGENTS.md`, for each module it printed under "Modules turned on": every opt-in module at a bootstrap, and the newly enabled ones and each Guardrail `install.mjs --rules` names with no Guardrail Proof recorded on a later run. For a module whose `module.json` has a `guardrail` key, follow its `guide.md` to write the fitted check. Set up every Guardrail first, then prove them all in one `install.mjs --proof -` call with a list of their plans, as [guardrail-proof.md](guardrail-proof.md) shows: one call, not one per Guardrail. For any other module, follow its `guide.md`'s set-up until its own done line holds.

Every tool a gate runs skips `.metastack/`, `skills-lock.json` and the skill folders (`.agents/` and the like): add them to each tool's ignore list (the formatter's, the linter's, the test runner's, the dead-code tool's). A tool that reads `.gitignore`, such as Prettier 3 or knip, needs no entry for a folder git ignores; ESLint and Vitest need one either way (Vitest: `--exclude '.agents/**'` in the gate's command, which keeps its default excludes). Run the repository's checks before and after: a check that passed before Metastack was installed passes after. Format every file you wrote with the repository's formatter, where the formatter covers that kind of file: Markdown such as `AGENTS.md` only when the repository formats its Markdown.

The step is done when `install.mjs --rules` prints a row for every enabled Guardrail, or names each one that is not enforced and you have told the maintainer why. A Guardrail that is not enforced keeps the files the Installer wrote, so the maintainer can fix it and prove it again. A Guardrail that can't be proven yet, because its tools can't be installed or there is nothing to prove it against, doesn't hold the commit: undo the edits its guide made to the repository's existing files (`package.json`, CI, tool configs), so they are as the repository had them. Keep the Installer's own files: with no Proof recorded, the Manifest and `install.mjs --rules` show it as not enforced, and the table in `AGENTS.md` has no row for it. Tell the maintainer it is not enforced and the one thing they do next, such as installing its tools or proving it once the app exists. A commit never wires in a check that can't run. Only a Proof that ran and saw the Guardrail let the planted violation through holds the commit (SKILL.md step 7).
