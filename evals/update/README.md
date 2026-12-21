# Update release check

One command takes what an earlier Metastack revision left behind, moves it to this revision, and checks the result from the outside. Run it before a release. No agent runs: Metastack's own scripts do all the work, so it uses no Claude usage. It needs the network, for the skills CLI and the Catalog's sources.

What it moves depends on the revision `--from` names:

- **A revision that set each repository up on its own** (0.1.0, which has no `scripts/machine.mjs`). It builds a repository with that revision's own scripts, sets a machine up with this revision, and runs this revision's install script in the repository. This is the run a release from 0.1.0 records.
- **A revision that set the machine up.** It sets a machine up with that revision and updates it to this one. No release has such a previous revision yet, so this path has only run in the tests.

`npm test` and CI run the network-free tests of its checks ([`test/eval-update.test.mjs`](../../test/eval-update.test.mjs)), not the check itself. Those tests also run the machine update end to end, with Metastack's own setup and update in the test process and the skills download stood in for.

## Run it

```sh
npm run eval:update
```

Set `GITHUB_TOKEN` (for example `GITHUB_TOKEN=$(gh auth token)`) if GitHub rate-limits the skills CLI. Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--from <git ref>` | `54f339a` | The earlier revision: a commit in this checkout. The default is 0.1.0 as it shipped. Its package is read from that commit with `git archive`, never from the working tree |
| `--to <skill dir>` | `skills/metastack` | The skill folder to move to. Point it at an edited copy to try a change |
| `--keep` | off | Keep the sandbox and print its path |

It prints each step with the seconds since the start, then one `PASS` or `FAIL` line per check. When every check passes, its last line is the one a release records:

```
- Update check: from 54f339a (0.1.0) to this revision, every check passed; checks: repo-owned-unchanged, ...; skill content 3f2a9c01b7de.
```

The skill content is the `--to` folder's hash (`evals/skill-content.mjs`); the release gate refuses a line whose hash isn't this revision's.

It exits 0 when every check passed, 1 when a check or a step failed, and 2 on a bad option. A full run takes under a minute.

## Where it runs

Everything happens in a fresh `metastack-update-*` folder under the system temp folder. Every command gets an environment built from nothing but `PATH`: a home folder, a Metastack folder (`METASTACK_HOME`), a global git config file, a temp folder and an npm cache, all inside that folder. The Metastack on the machine you run it from is never read or written, and the git settings it puts in every shell never reach a command here.

## A repository set up by 0.1.0

1. Copies the Tested Environment fixture ([`test/fixtures/tested-environment`](../../test/fixtures/tested-environment)) and commits it.
2. Sets it up as 0.1.0 did. Installs the `--from` package with `npx skills add <folder> --copy -a universal claude-code`, runs its Installer with answers for core, worktrees and the commit gate, copies in the starter files that revision's guides say to copy as they are (`AGENTS.md`, the coding standards, the commit gate's check and config, and its `package.json` lines), runs its `skills.mjs apply` with its own Catalog, and commits.
3. As the maintainer: appends a line to the workflow guide, which Metastack wrote; adds a section to `AGENTS.md`; installs a skill of their own with the skills CLI; adds a commit check of their own, `.githooks/pre-commit.d/00-no-key-files`, which refuses a staged `.pem` file; and commits. Then runs that revision's `prepare` script, which points this clone's git at `.githooks`, and tries to commit a `.pem` file to see 0.1.0's own hook refuse it.
4. Sets a machine up with the `--to` package: the same `setUpMachine` the [bootstrap evals](../bootstrap/README.md) use, which installs every skill.
5. Runs `metastack repo` in the repository, with the machine's environment as a new shell has it. This is the whole move.
6. Records what the move left. Then it runs `metastack doctor --fix`, the one command the install script prints for this clone, which moves the clone's own hooks setting aside, and tries two commits: a `.pem` file, and a plain note.
7. Runs each check on the record.

No dependency is installed, so the commit gate's own check can't pass here. The maintainer's check needs nothing but `git` and `grep`, which is why it is the one the commits are judged on.

| Check | Passes when |
| --- | --- |
| `repo-owned-unchanged` | Every file that was not Metastack's before the move is byte-identical after it, the files 0.1.0 recorded as the repository's own among them |
| `edited-managed-kept` | The workflow guide the maintainer edited is still there with the edit, and the install script names it as a file that stays |
| `maintainer-skill-survives` | The maintainer's skill keeps its files, its link and its `skills-lock.json` entry |
| `copies-gone` | Every file Metastack wrote that nobody edited, its copy of Metastack, and every skill it installed are gone, with their links and their `skills-lock.json` lines. `.githooks/pre-commit` may stay as the file that hands a commit to the machine's hooks |
| `checks-carried` | The Manifest is schema 2 and records no skills, and each executable in `.githooks/pre-commit.d/` is a `pre-commit` check in it, in the order 0.1.0's hook ran them, with its script still runnable |
| `carried-check-refuses` | The `.pem` commit is refused by the maintainer's check, with its own message, through the machine's hook folder: `.githooks/pre-commit` is gone or only hands over, the clone has no `core.hooksPath` of its own, and git's setting names the machine's folder. The plain commit gets past that check |
| `applied-new-revision` | The Manifest records the `--to` revision, and the machine's skills are the new Catalog's choice, each at its pinned source and commit |
| `one-change` | The install script made no commit and staged nothing, and the working tree holds a change |
| `only-metastack-paths` | Every changed path is the Manifest, `skills-lock.json`, a file Metastack wrote, or a skill it installed |

## A machine an earlier revision set up

1. Sets a machine up with the `--from` package, by that revision's own `machine.mjs setup`.
2. As the maintainer: adds lines of their own to Claude Code's instruction file, outside Metastack's markers.
3. Puts the `--to` package where the skills CLI's update would put it, and runs its `update.mjs --local`.
4. Records what the update left and runs each check on the record.

| Check | Passes when |
| --- | --- |
| `applied-new-revision` | The machine's record names the `--to` revision, and its skills are the new Catalog's choice at its pins. The line says how many moved to a new pin |
| `guide-replaced` | The machine's guide file, and the lines between the markers in each instruction file, are what this revision writes |
| `hooks-replaced` | Every hook in the machine's hook folder is the one this revision writes, and git's machine-wide `core.hooksPath` names that folder |
| `own-lines-kept` | The maintainer's own lines are still in the instruction file |

The release gate ([`test/release.test.mjs`](../../test/release.test.mjs)) compares a release's line with `CHECKS`, the first list. The first release whose previous revision set the machine up records this second list, `MACHINE_CHECKS`, so the gate and the rows in [`RELEASING.md`](../../RELEASING.md) need that list then.

## Adding a check

Add one entry to `CHECKS` or `MACHINE_CHECKS` in [`checks.mjs`](checks.mjs): an `id`, a one-line `describe`, and `run(state)`, which returns `{ pass, detail }` from the recorded state alone. Record anything new it needs in `run.mjs` and the state's type, and add one state that passes and one that fails to the tests.
