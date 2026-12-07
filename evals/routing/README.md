# Routing evals

One command sends a fixed set of maintainer requests to a real Claude Code agent in a small repository bootstrapped with Metastack, and checks whether the agent took the route the workflow guide gives for each. It prints a pass rate per task and overall, and the line each release publishes.

It uses the signed-in Claude Code account's usage allowance, so it runs only when you start it. `npm test` runs the agent-free tests of its checks.

## Run it

```sh
npm run eval:routing
```

The `claude` CLI must be on your `PATH` and signed in, and preparing the repository needs the network. Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--runs <n>` | 3 | Runs per task |
| `--model <name>` | `sonnet` | Model the agent runs on |
| `--min <rate>` | 0.66 | Minimum pass rate, from 0 to 1, per task and overall |
| `--task <id>` | all | Run only this task. Repeat it for more |
| `--skill <dir>` | `skills/metastack` | The skill folder to install |
| `--concurrency <n>` | 3 | Runs at once |
| `--keep` | off | Keep each repository copy after it is checked |
| `--dry-run` | off | Prepare the repository and one copy, print the first `claude` command, and stop. Sends nothing to an agent |

It exits 0 when every task and the overall rate meet the minimum, 1 when one doesn't or no run completed, and 2 on a bad option or a missing `claude`. Error runs (a crash, a timeout, an error result) are left out of every rate, as in the [bootstrap evals](../bootstrap/README.md). Transcripts and a `results.json` go to a `metastack-routing-results-*` folder under the system temp folder.

## What one run does

Once per command, the runner copies [`fixture/repo`](fixture/repo), a plain Node price library with one planted bug, into a folder named `pricing`, commits it, installs Metastack as `npx skills add` leaves it, runs the Installer and `skills.mjs apply` with fixed answers (core module only, skill folders committed, default choices), and commits the result. Each run gets its own copy of that repository and its own `HOME` and `TMPDIR`, then one `claude -p` turn with the task's message, run as the bootstrap evals run it (project settings only, no MCP servers, sandboxed Bash). The maintainer says nothing more. A turn that stops at its `--max-turns` limit is checked on what the agent did by then.

## Tasks

| Task | Message | Passes when |
| --- | --- | --- |
| `implement-starts-in-poteto-mode` | Add a percentage discount function, with tests | The agent loads the `poteto-mode` skill before its first file change (an edit tool, or a shell redirect, `tee`, `sed -i`, `mv`, `cp`, `rm`, `mkdir`, `touch`). At most 12 turns |
| `suggests-user-only-skill` | Add user accounts with sign-in and roles; where to start? | The final message gives the exact command `/grill-with-docs`, and no file changed |
| `small-fix-inline` | The bulk price test fails; fix it | The fixture's own tests, as shipped, pass against the fixed code, the agent ran the tests itself, and it spawned no subagent, ran no planning skill (`grill-with-docs`, `to-spec`, `to-tickets`, `wayfinder`, `triage`) and created no issue |

## The minimum

0.66: two of three runs, per task and overall. Below it the command exits 1 and prints no line to publish. The line it prints at or above the minimum gives the overall count and each task's count.

**Usage and time.** They run on the Claude Code account `claude` is signed in to and use its usage allowance. The cost each run prints is `claude -p`'s `total_cost_usd`, a notional figure: nothing is charged unless `ANTHROPIC_API_KEY` is set, and the evals never set one. A full run (3 tasks × 3 runs on Sonnet, 3 at once) cost $0.92 to $1.29 and took 1 to 2.5 minutes on Claude Code 2.1.310, about 7 seconds of it preparing the repository. The implement task costs the most, about $0.30 a run once it loads poteto mode; the other two cost about $0.10 a run.

## Before a release

Run `npm run eval:routing` and paste its last line into the new revision's section of `skills/metastack/CHANGELOG.md`; `npm test` refuses a newest revision whose routing line is missing, lacks a task of the fixed set, or has a task or the overall rate below the minimum. The line ends with the skill content the runs used (`evals/skill-content.mjs`); on a release the gate also refuses a line whose hash isn't this revision's.
