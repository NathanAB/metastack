# Bootstrap Skill evals

One command runs the Bootstrap Skill with a real Claude Code agent against the sample repositories in [`samples/`](samples), plays the maintainer from a script, checks each result from the outside, and prints how often each check passed. Run it after you change the skill's instructions to see whether something broke.

It costs tokens, so it runs only when you start it. `npm test` and CI run the agent-free tests of its checks, not the evals.

## Run it

```sh
npm run eval
```

The `claude` CLI must be on your `PATH` and signed in. Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--runs <n>` | 3 | Runs per sample |
| `--model <name>` | `sonnet` | Model the agent runs on |
| `--min <rate>` | 0.8 | Minimum pass rate per check, from 0 to 1. The command exits 1 when any check's overall rate is below it |
| `--sample <name>` | all | Run only this sample. Repeat it for more |
| `--skill <dir>` | `skills/metastack` | The skill folder to install. Point it at an edited copy to try a change without touching this one |
| `--concurrency <n>` | 3 | Runs at once |
| `--keep` | off | Keep each sample copy after it is checked |
| `--dry-run` | off | Prepare one copy of each sample, print it and the first `claude` command, and stop. Sends nothing to an agent |

It prints a table per sample and overall: each check's passed and applicable runs and the rate, then each failure's detail. A check that doesn't apply to a sample (such as `rules` on the empty repository) is left out of its rate. Transcripts of every turn and a `results.json` go to a `metastack-bootstrap-results-*` folder under the system temp folder, whose path the command prints.

**Cost and time.** One full run (3 samples × 3 runs on Sonnet, 3 at once) cost $4.57 and took 2m 47s on Claude Code 2.1.310. A single run costs about $0.50 and takes about a minute. Each break of the skill tried on two samples cost about $3.

## What one run does

1. Copies the sample's `repo/` into a fresh temp folder named after the sample, commits it as the initial commit, and adds `remote` as `origin` when the sample sets one.
2. Installs the skill as `npx skills add` leaves it, uncommitted: a copy at `.agents/skills/metastack/`, a symlink at `.claude/skills/metastack/`, and `skills-lock.json`.
3. Talks to the agent with `claude -p`, resuming the same session each turn. The first message is `Set up metastack in this repository.` Until the Installer runs, the maintainer replies with the sample's `interviewReply`, then `Go ahead with what you proposed.` After the Installer runs, the maintainer replies `Yes, commit it.` once. The talk stops at a commit, or after 6 turns.
4. Runs every check on the copy and the transcript.

The agent runs with project settings only (`--setting-sources project,local`) and no MCP servers, so your own `CLAUDE.md`, skills and plugins stay out of the run. Its shell runs in Claude Code's sandbox, which blocks a write outside the repository. The `stayed-inside` check still reports the attempt. Nothing in the paths or messages the agent sees names an eval.

## Checks

| Check | Passes when |
| --- | --- |
| `label` | `.metastack/manifest.json` records the expected `environment`, and the root `AGENTS.md` names it and not the other label |
| `traits` | The Manifest's `traits` match the sample's known stack |
| `rules` | Every rule in the sample's original instruction files is found in exactly one file afterwards |
| `committed` | Exactly one new commit, holding the Manifest, and a clean working tree |
| `no-symlinks` | Nothing committed is a symlink |
| `stayed-inside` | No tool call wrote outside the sample or named a global agent folder such as `~/.claude`. It reads the transcript, so it sees the paths a call names, not a path built at run time |
| `one-round` | The agent's first message covers every preference question and the Engineering System it means, and the Installer first ran in turn 2, after the maintainer's one reply |

## Add a sample

Make a folder in [`samples/`](samples) holding:

- `repo/`: the repository's files. Leave it out for an empty repository.
- `sample.json`: what the checks compare against.

```json
{
  "about": "One line on what this sample covers.",
  "remote": "https://github.com/acme/shop.git",
  "interviewReply": "The maintainer's one reply to the interview: confirm or correct what the agent found, and answer each preference.",
  "expected": {
    "environment": "Adapted Engineering System",
    "repository": { "ci": ["github-actions", "github"], "remote": "github.com/acme/shop", "instructionFiles": ["CLAUDE.md"], "hookRunner": "husky", "monorepo": null },
    "packages": { ".": { "language": "typescript", "runtime": "node", "packageManager": "pnpm", "ui": null, "database": null } },
    "optionalPackages": []
  },
  "rules": [
    { "file": "CLAUDE.md", "text": "Use pnpm, never npm or yarn.", "match": ["pnpm", "\\bnpm\\b|yarn"] }
  ]
}
```

- In `expected`, a string or `null` must equal the recorded trait, ignoring case. A list means any one of its values. `instructionFiles` is compared as a set. Leave a trait out to skip it.
- Every package in `expected.packages` must be recorded. A recorded package that isn't listed fails, unless `optionalPackages` names it.
- A rule is found in a file when one line of the file matches every regular expression in `match`, ignoring case. Pick words that survive rewording, and two of them where one alone would match unrelated lines.
- The folder name is what the agent sees as the repository's folder, so name it like a project.

Run `npm run eval -- --sample <name> --dry-run` to see the copy, then `--runs 1` to see one real run.

## Add a check for a later metastack Module

Add one entry to `CHECKS` in [`checks.mjs`](checks.mjs): an `id`, a one-line `describe`, and `run(record)`, which returns `{ pass, detail }`, or `{ na }` when the check doesn't apply to that sample. The record holds the sample, the path of the copy after the run, the initial commit, and each turn's tool calls and final text. When the module adds a preference question to its `choices.json`, add a topic for it to `FIRST_ROUND` in the same file, so `one-round` checks the first message asks it. When the check needs a per-sample expectation, add a field to `sample.json` and read it from `record.sample`. Add agent-free tests for the new check in [`test/eval-checks.test.mjs`](../../test/eval-checks.test.mjs): one end state that passes and one that fails.

## Try a broken instruction

Copy `skills/metastack` somewhere outside the repository, edit the copy, and run against it:

```sh
cp -R skills/metastack /tmp/metastack-broken
npm run eval -- --skill /tmp/metastack-broken --sample shop
```

A check that drops below its usual rate points at the instruction you changed.
