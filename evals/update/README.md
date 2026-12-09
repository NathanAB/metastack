# Update release check

One command bootstraps a repository at an earlier Metastack revision, plays a maintainer who changes it, Updates it to this revision, and checks the result from the outside. Run it before a release. No agent runs: the Installer and `skills.mjs` do all the file work, so it uses no Claude usage. It needs the network, for the skills CLI and the Catalog's sources.

`npm test` and CI run the network-free tests of its checks ([`test/eval-update.test.mjs`](../../test/eval-update.test.mjs)), not the check itself.

## Run it

```sh
npm run eval:update
```

Set `GITHUB_TOKEN` (for example `GITHUB_TOKEN=$(gh auth token)`) if GitHub rate-limits the skills CLI. Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--from <git ref>` | `1810770` | The earlier revision to bootstrap at: a commit in this checkout. The default is the earliest commit on `spec/metastack-v1` whose package has both the Installer's answers file and `skills.mjs` with the Catalog |
| `--to <skill dir>` | `skills/metastack` | The skill folder to Update to. Point it at an edited copy to try a change |
| `--keep` | off | Keep the sandbox and print its path |

It prints each step with the seconds since the start, then one `PASS` or `FAIL` line per check. When every check passes, its last line is the one a release records:

```
- Update check: from 1810770 (0.1.0) to this revision, every check passed; checks: repo-owned-unchanged, ...; skill content 3f2a9c01b7de.
```

The skill content is the `--to` folder's hash (`evals/skill-content.mjs`); the release gate refuses a line whose hash isn't this revision's.

It exits 0 when every check passed, 1 when a check or a step failed, and 2 on a bad option. A full run takes about a minute.

## What one run does

Everything happens in a fresh `metastack-update-*` folder under the system temp folder, with its own `HOME`, `TMPDIR`, npm cache and no global git config.

1. Copies the Tested Environment fixture ([`test/fixtures/tested-environment`](../../test/fixtures/tested-environment)) and commits it.
2. Installs the `--from` package with `npx skills add <folder> --copy -a universal claude-code`, runs its Installer with answers for core and worktrees, writes `AGENTS.md` and `docs/agents/coding-standards.md` from the module's templates, runs its `skills.mjs apply` with its own Catalog, and commits.
3. As the maintainer: appends a line to the workflow guide, a Managed File, under the name the `--from` revision gives it (`docs/agents/WORKFLOW.md` before the rename, `docs/agents/workflow.md` since), adds a section to `AGENTS.md`, installs a local skill of their own with the skills CLI, and commits.
4. Updates: installs the `--to` package the same way, runs its Installer with no answers (it must exit 3 naming that file), runs it again with `--keep` and that path, then runs its `skills.mjs apply`.
5. Records what the Update left and runs each check on that record.

The Guardrail modules stay off, because setting one up installs packages from the npm registry.

## Checks

| Check | Passes when |
| --- | --- |
| `repo-owned-unchanged` | Every Repo-owned File the Manifest recorded before the Update is byte-identical after it |
| `edited-managed-kept` | The Installer's first run exits 3 naming the edited Managed File and changes nothing, the edit is never overwritten, and after `--keep` the Manifest records the file as Repo-owned |
| `maintainer-skill-survives` | The maintainer's skill keeps every file in both skill folders and its `skills-lock.json` entry |
| `applied-new-revision` | The Manifest records the `--to` revision, and the skills it marks as Metastack's are the new Catalog's selection, each in `skills-lock.json` at its pinned source and commit |
| `one-change` | The tools made no commit and staged nothing, and the working tree holds a change |
| `only-metastack-paths` | Every changed path is the Manifest, `skills-lock.json`, a Managed File, or a folder of a skill Metastack installed |

To add a check, add one entry to `CHECKS` in [`checks.mjs`](checks.mjs): an `id`, a one-line `describe`, and `run(state)`, which returns `{ pass, detail }` from the recorded state alone. Record anything new it needs in `run.mjs` and the `UpdateState` type, and add one state that passes and one that fails to the tests.
