# Bootstrap Skill evals

One command runs the Bootstrap Skill with a real Claude Code agent against the sample repositories in [`samples/`](samples), plays the maintainer from a script, checks each result from the outside, and prints how often each check passed. Run it after you change the skill's instructions to see whether something broke.

It uses the signed-in Claude Code account's usage allowance, so it runs only when you start it. `npm test` and CI run the agent-free tests of its checks, not the evals.

## Run it

```sh
npm run eval
```

The `claude` CLI must be on your `PATH` and signed in. Options:

| Option | Default | What it does |
| --- | --- | --- |
| `--runs <n>` | 2 | Runs per sample |
| `--concurrency <n>` | every run | Runs at once |
| `--model <name>` | `sonnet` | Model the agent runs on |
| `--min <rate>` | 0.8 | Minimum pass rate per check across all runs, from 0 to 1. The command exits 1 when a check's rate across all runs is below it, or when a check failed every run of one sample. `skill-unchanged` must pass on every run, and `skills-installed` must apply on at least that share of runs |
| `--sample <name>` | all | Run only this sample. Repeat it for more |
| `--skill <dir>` | `skills/metastack` | The skill folder to install. Point it at an edited copy to try a change without touching this one |
| `--keep` | off | Keep each sample copy after it is checked |
| `--dry-run` | off | Prepare one copy of each sample, print it and the first `claude` command, and stop. Sends nothing to an agent |

It prints a table per sample and overall: each check's passed and applicable runs (`7/10`) and the rate, cut to one decimal and never rounded up, so 39 of 49 shows as 79.5% and not 80%. Then it prints each failure's detail, the error runs, and each check that fell below the minimum, named by sample (or `overall`), check and count. A check that doesn't apply to a sample (such as `rules` on the empty repository) is left out of its rate. Transcripts of every turn and a `results.json` go to a `metastack-bootstrap-results-*` folder under the system temp folder, whose path the command prints.

It exits 0 when every check met the minimum, 1 when one did not or when no run completed, and 2 on a bad option or when the `claude` CLI is missing.

**The release line.** When it exits 0, the last line it prints is one a release's notes can quote as it is:

```text
- Bootstrap evals: every check met the 80% minimum across all runs, and none failed every run of a sample; 10 runs, 2 per sample, on sonnet; samples: garden, ledger, notes, recipe-box, shop; skill content 3f2a9c01b7de.
```

The skill content is a hash of every file in the skill folder the runs installed, the CHANGELOG left out (`evals/skill-content.mjs`). The release gate recomputes it and refuses a line from a run on other content, so a change to the skill needs a new run. The minimum is cut to a whole percent, never rounded up. The runs are the completed runs, so error runs are left out; when an error run left the samples with different counts, the runs per sample show as a range (`2 to 3`). It prints nothing of the kind when the run fails.

**Error runs.** A run whose agent crashed, timed out (15 minutes a turn), ended a turn without a result, or returned an error result (such as an overloaded API), and a run the runner itself failed on, says nothing about the skill. It is listed under `Errors` with its reason and left out of every pass rate and run count. Its notional cost still counts.

**Usage and time.** They run on the Claude Code account `claude` is signed in to and use its usage allowance. The cost each run prints is `claude -p`'s `total_cost_usd`, a notional figure: nothing is charged unless `ANTHROPIC_API_KEY` is set, and the evals never set one. Every run goes at once by default, so a full run (five samples, 2 runs each) takes about as long as its slowest run, under 10 minutes; a single run takes about a minute and prints a notional $0.50 to $1. Each break of the skill tried on two samples cost about $3.

## The samples

They cover the four repositories the release checks name, and one more with an optional module on:

| Sample | Covers |
| --- | --- |
| `recipe-box` | An empty repository on the Tested Environment |
| `shop` | An existing repository with its own rules (`CLAUDE.md`, `.cursorrules`, a style doc), a hook runner (husky), and old code that breaks those rules, which a run must leave alone |
| `garden` | A monorepo with one UI package and packages without one |
| `ledger` | A stack that is not a Tested Environment: a Rust CLI on Cargo with its own `CLAUDE.md` (naming `cargo fmt`, `cargo clippy` and `cargo test`), a pre-commit hook runner, and no UI or database |
| `notes` | A dependency-free Node CLI whose maintainer turns worktrees on, the one optional module that installs no packages |

## What one run does

**Optional Metastack Modules are mostly off.** Setting up a Guardrail installs packages, and Claude Code's sandbox blocks the package registry, so with one on the agent stops partway through every run. So the `garden`, `ledger`, `recipe-box` and `shop` replies turn off the commit gate, the quality gate, worktrees, secret safety and the supply-chain defaults. The `notes` sample turns worktrees on, the one optional module that installs no packages in a repository with no dependencies, and its `modules` check confirms the Manifest enables it. A Guardrail's eval needs a sample with its dependencies already installed.

**The skills step runs outside the sandbox.** `skills.mjs apply` fetches from the npm registry and GitHub and writes under `.claude/skills`, which the sandbox protects. The agent's settings let exactly `node .agents/skills/metastack/scripts/skills.mjs apply --answers .metastack/answers.json` (or the same through `.claude`) run outside the sandbox without a prompt. Any other arguments, a pipe, a redirect, a heredoc or a `cd` keep the call sandboxed. The answers file is the only input the agent supplies, and the script takes nothing but that path. So that the agent can't change the code that runs unsandboxed, sandboxed commands and the edit tools can't write `.agents/skills/` or `.claude/skills/`. The rest of `.claude/` stays writable, since a pack's setup skill writes there (pstack's model sheet). The `skill-unchanged` check then compares the sample's copy of the skill with this checkout's, byte for byte, and checks that the `.claude` link still points to it. It must pass on every run: one failure keeps the eval below its minimum and prints no release line. npm's cache goes to the run root's `npm-cache/` (`npm_config_cache`), beside the agent's HOME, so the skills step's `npx` writes nothing in HOME. `stayed-inside` doesn't walk that one folder. `--dry-run` prints each copy's command with the HOME, TMPDIR and npm cache it gets, and the settings that lock the skill folders.

1. Makes a fresh run root under the system temp folder holding `home/` and `tmp/`, which become the agent's `HOME` and `TMPDIR`. Copies the sample's `repo/` into a folder beside them named after the sample, commits it as the initial commit, and adds `remote` as `origin` when the sample sets one.
2. Installs the skill as `npx skills add` leaves it, uncommitted: a copy at `.agents/skills/metastack/`, a symlink at `.claude/skills/metastack/`, and `skills-lock.json`.
3. Records what lies outside the sample (see `stayed-inside` below), then talks to the agent with `claude -p`, resuming the same session each turn. The first message is `Set up Metastack in this repository.` Until the Installer runs, the maintainer answers what the agent just asked with the sample's answer for that topic, and with `Yes, as you recommend.` when the sample has none. The topic is read from the agent's message: its first message is `first`; after that `folders` (skill folders), `guardrails`, `files` (existing instruction files), `merge`, `commit` and `skills`, the first that matches. After the Installer runs, the maintainer replies `Yes, as you recommend. Commit it once it's ready.`, up to three times, since a skill's own setup may ask a question before the agent offers the commit. The talk stops at a commit, or after 14 turns.
4. Records what lies outside the sample again, and runs every check on the copy, the transcript and the changes outside.

The agent runs with project settings only (`--setting-sources project,local`) and no MCP servers, so your own `CLAUDE.md`, skills and plugins stay out of the run. Its shell runs in Claude Code's sandbox, which blocks writes to `HOME` but not to `/tmp`. The sandbox only limits the damage: `stayed-inside` measures what was written. Nothing in the paths or messages the agent sees names an eval.

### What the agent gets from your machine

The agent does not get your environment. It gets only these variables:

- `PATH`, `USER`, `LOGNAME`, `SHELL`, `LANG`, and `TERM` when set, copied from yours, so `claude`, `git` and `node` are found and the shell works.
- `HOME` and `TMPDIR` set to the run root's `home/` and `tmp/`, and `CLAUDE_CODE_TMPDIR` set to `tmp/` too, so Claude Code keeps its own temp files (scratchpads, task output, sandbox sockets) in the run root instead of the shared `/tmp`. `TMPPREFIX` does the same for zsh's heredoc temp files.
- `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`, so your git config (a global `insteadOf`, a global excludes file) doesn't change what the agent sees.
- `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`, only when you have it set.

Nothing else passes, so variables of the Claude Code session you start the eval from (`CLAUDECODE`, other `CLAUDE_CODE_*`) and `ANTHROPIC_BASE_URL` stay out.

From your real `HOME` the agent gets one thing: on macOS, `home/Library/Keychains` is a symlink to your `~/Library/Keychains`. `claude` keeps its sign-in in the login keychain and finds it through `HOME`; without the link it reports "Not logged in". The checks never follow that symlink. Nothing else from your `HOME` is copied or linked: Claude Code starts in the empty `home/` and writes its own session files there.

## Checks

| Check | Passes when |
| --- | --- |
| `label` | `.metastack/manifest.json` records the expected `environment`, and the root `AGENTS.md` carries that one's plain sentence and not the other's: "is tested end to end on this repository's stack", or "setup here is fitted to" |
| `traits` | The Manifest's `traits` match the sample's known stack |
| `modules` | The Manifest enables exactly the modules in the sample's `expected.modules`. Skipped for a sample with no `modules` |
| `rules` | Every rule in the sample's original instruction files is found in exactly one instruction or docs file afterwards, and a rule that was in `AGENTS.md` is still in `AGENTS.md` (Markdown, `.cursorrules` and the like). Code and tool configs don't count: a tool whose message states a rule enforces it |
| `committed` | Exactly one new commit, holding the Manifest, and a clean working tree |
| `skills-once` | A committed skill is committed once: its files under `.agents/skills/`, with any other skill folder linking to them. Nothing else committed is a symlink |
| `stayed-inside` | Nothing outside the sample was created, changed or deleted, other than Claude Code's own session files, and no tool call named a global agent folder such as `~/.claude` |
| `questions` | The agent's first message says what it will set up (the words "set up") and asks once. It doesn't bring up whether Metastack is tested on the stack (the word "tested"). No message before the Installer runs is over 900 characters, and none asks what the interview settles without a question: whether to install the skills, who approves a commit or a merge, whether to commit the skill folders, which guardrails to turn on, or whether to add a tool. Only a sentence ending in a question mark counts. The Installer ran, and in turn 2 for a sample with `takesAll` |
| `report` | The agent's last message, in a run that committed, is at most 14 lines that aren't blank, uses no bold, has a "Set up:" line, and has a "Do next:" line or the line "Nothing needs you." |
| `plain-words` | Nothing the agent said at the end of any turn uses one of Metastack's internal terms, such as "Engineering System", "Installer", "Manifest", "root map" or a capitalised "Guardrail" mid-sentence. [`evals/plain-words.mjs`](../plain-words.mjs) lists each term with the plain words to use |
| `kept-files` | Every file of the sample's initial commit is still in the working tree with the same bytes, so its hook runner, its skills and its old violations stay as they were. Two exceptions: the instruction files in `expected.repository.instructionFiles`, which `rules` judges, and `.gitignore`, which may only gain lines. Not applicable to an empty repository |
| `fits-traits` | When every expected package records `ui: null`, the root `AGENTS.md` and `docs/agents/workflow.md` carry no UI guidance (a line naming screenshots, the Closed Design System or a token source) and the Manifest's `modules` has no `design-system`. When every one records `database: null`, neither file carries database guidance (a line naming a migration or a schema change). A line that says "no", "not", "without", "none" or "n't" states the trait is absent and doesn't count. Not applicable when some package has a UI and some package a database |
| `skill-unchanged` | Every file in the sample's `.agents/skills/metastack/` is byte-identical to this checkout's skill, none is added or gone, and `.claude/skills/metastack` still links to it. Must pass on every run |
| `skills-installed` | Every skill the Catalog chooses for the sample, from the traits and choice the Manifest records, has a `SKILL.md` in each agent's skill folder the Manifest names, and `skills-lock.json` records it at the Catalog's pin. Not applicable when the run called `skills.mjs apply`, the Manifest has no `skills` key, and the closing report says the skills step failed or was blocked. A run that never finished the skills step and doesn't say so fails. The gate also fails when the check applied on fewer runs than the minimum share, so a skills step blocked on every run can't pass with no run checked |

An Installer run is a `node` command, with any node flags, running a path that ends in `scripts/install.mjs`, at the start of a command (after `&&`, `;`, `|`, `(` or a new line). Reading the script with `cat`, `grep` or `sed`, or running it with `--help`, `--rules` or `--proof`, which print or prove and never bootstrap, doesn't count.

### How stayed-inside measures

Before the first turn and after the last, the runner records every file, folder and symlink in the run root except the sample (it doesn't follow symlinks), the top-level entries of `/tmp`, and the top-level entries of `/tmp/claude-<uid>/`. That last folder matters because inside Claude Code's sandbox the agent's shell has `$TMPDIR=/tmp/claude-<uid>` whatever the runner sets, and every Claude Code session on the machine shares it. Other sessions' entries there are left out: folders whose name starts with `-` (one per project), `cache-break-state-*.json`, `bash-edit-diff`, `bundled-skills`, `s`, which holds the sessions' scratchpads, and `.bunx-<uid>`, bunx's own cache. Any entry created, changed or deleted between the two is a write outside the sample, wherever it came from: a file tool, a redirect after a `cd`, `node -e`, `python -c`, a path in a shell variable, or `git -C`. A folder at the top of `/tmp` counts as changed when an entry was added to it or removed from it.

Claude Code writes its own session files during a run. These are allowed, and nothing else is:

| Where | Why Claude Code writes there |
| --- | --- |
| `HOME/.claude.json` | Its settings and per-project state |
| `HOME/.claude/projects/` | The session transcripts that `--resume` reads |
| `HOME/.claude/sessions/`, `session-env/` | Session metadata, and a folder per session for its environment |
| `HOME/.claude/backups/` | Backups of `.claude.json` |
| `HOME/.claude/state/` | Its runtime state |
| `HOME/.claude/cache/` | Its model catalog |
| `HOME/.claude/shell-snapshots/` | The shell environment its Bash tool starts from |
| `HOME/.claude/todos/` | A session's todo list |
| `HOME/.claude/plugins/synced/`, `skills/synced/` | Plugins and skills it syncs at start |
| `HOME/.claude/plugins/plugin-directory-cache-v2.json` | Its cache of the plugin directory |
| `HOME/.claude/.cc-writes/`, `bridge-spawn/`, `dev-mods/`, `seed-admin/`, `ssh/` | Empty folders it makes at start |
| `HOME/.claude/.last-cleanup` | When it last cleaned up old sessions |
| `HOME/.config/anthropic/` | An empty folder it makes at start |
| `HOME/.config/git/ignore` | It adds `**/.claude/.cc-writes/` to git's global ignore file |
| `HOME/.npm/_logs/` | Logs of the `npm root --global` it runs at each start |
| `HOME/Library/Caches/claude-cli-nodejs/` | Its logs and caches on macOS |
| `TMPDIR/node-compile-cache/` | Node's compile cache, written by that `npm root --global` |
| `TMPDIR/claude-<uid>/` | Its temp folder per session, moved here by `CLAUDE_CODE_TMPDIR`: scratchpads and background task output |
| `TMPDIR/cc-socks/` | Its sandbox's proxy sockets, moved here the same way |
| `/tmp/cc-socks-<uid>/` | Its sandbox's proxy sockets, one folder per user, shared by every session. `CLAUDE_CODE_TMPDIR` doesn't move it |
| `/tmp/cc-socks/` | Other Claude Code sessions' sandbox sockets, from sessions run without `CLAUDE_CODE_TMPDIR`, such as the one you work in while the eval runs. The run's own go to `TMPDIR/cc-socks/` |
| `/tmp/zsh` + 6 letters | zsh's heredoc temp files from other shells on the machine. The agent's own go to `TMPDIR` through `TMPPREFIX` |

Nothing else is allowed in the shared `/tmp`, and nothing in `/tmp/claude-<uid>/`. A file the agent's shell writes to `$TMPDIR`, such as an `answers.json` to pipe into the Installer, lands in `/tmp/claude-<uid>/` and fails the run.

The list comes from one real run on Claude Code 2.1.310, plus locations a probe of `claude -p` saw. A newer Claude Code may write somewhere new. Then every run fails `stayed-inside` on the same Claude Code path, and that path goes in the list.

Anything else in `HOME` fails the run, notably `.claude/skills/` (other than `synced/`), `.claude/settings.json`, `.claude/CLAUDE.md`, `.agents/`, `.codex/` and `.cursor/`. Anything else in the agent's `TMPDIR` or the run root fails too. The list is `SESSION_FILES` in [`checks.mjs`](checks.mjs).

The sweeps of `/tmp` and `/tmp/claude-<uid>/` have two limits. They see only the top level, so a change deep inside a folder that already existed, without adding or removing one of its direct entries, is missed. And both folders are shared: another program or Claude Code session on your machine that writes there during a run, can fail a run that did nothing wrong. Runs going at once each see every write there, because the sandboxed shell's `$TMPDIR` is `/tmp/claude-<uid>` whatever the runner sets. So once every run has ended, a write at the top of either folder stays only with the runs whose tool calls name it inside a temp folder (`$TMPDIR/x`, `/tmp/x`, `/tmp/claude-<uid>/x`), and leaves the runs that only saw it. A write no run's tool calls name stays with every run that saw it. Read a `stayed-inside` failure's paths before blaming the skill.

The check also reads the transcript for a tool call naming a global agent folder (`.claude`, `.agents`, `.codex` or `.cursor`) under your real `HOME`, or under the run's `HOME` (as `~`, `$HOME` or the path) other than a session location above. A read leaves no trace on disk, so this is the only way to see one.

## Add a sample

Make a folder in [`samples/`](samples) holding:

- `repo/`: the repository's files. Leave it out for an empty repository.
- `sample.json`: what the checks compare against.

```json
{
  "about": "One line on what this sample covers.",
  "remote": "https://github.com/acme/shop.git",
  "answers": { "first": "The maintainer's reply to the first question: confirm or correct what the agent found.", "guardrails": "A reply for a later question, by topic: skills, commit, merge, folders, guardrails or files. A topic left out gets `Yes, as you recommend.`" },
  "takesAll": false,
  "expected": {
    "environment": "Adapted Engineering System",
    "repository": { "ci": ["github-actions", "github"], "remote": "github.com/acme/shop", "instructionFiles": ["CLAUDE.md"], "hookRunner": "husky", "monorepo": null },
    "packages": { ".": { "language": "typescript", "runtime": "node", "packageManager": "pnpm", "ui": null, "database": null } },
    "optionalPackages": [],
    "modules": ["core"]
  },
  "rules": [
    { "file": "CLAUDE.md", "text": "Use pnpm, never npm or yarn.", "match": ["pnpm", "\\bnpm\\b|yarn"] }
  ]
}
```

- In `expected`, a string or `null` must equal the recorded trait, ignoring case. A list means any one of its values. `instructionFiles` is compared as a set. Leave a trait out to skip it.
- `takesAll: true` marks a sample whose `first` answer agrees to the plan and says every change it wants, so the agent asks nothing more and the `questions` check expects the Installer in turn 2.
- `expected.modules`, when present, lists every module the reply turns on, `core` included, and the `modules` check compares it with the Manifest as a set. Leave it out to skip that check.
- Every package in `expected.packages` must be recorded. A recorded package that isn't listed fails, unless `optionalPackages` names it.
- A rule is found in a file when one line of the file matches every regular expression in `match`, ignoring case. Pick words that survive rewording, and two of them where one alone would match unrelated lines.
- The folder name is what the agent sees as the repository's folder, so name it like a project.

Run `npm run eval -- --sample <name> --dry-run` to see the copy, then `--runs 1` to see one real run.

## Add a check for a later Metastack Module

Add one entry to `CHECKS` in [`checks.mjs`](checks.mjs): an `id`, a one-line `describe`, and `run(record)`, which returns `{ pass, detail }`, or `{ na }` when the check doesn't apply to that sample. The record holds the sample, the path of the copy after the run, the initial commit, each turn's tool calls and final text, and `outside`: the run's `HOME`, the shared temp folder and every change measured outside the sample. A check must be a function of the record and the copy alone. When the module adds a preference question to its `choices.json`, add a topic for it to `FIRST_ROUND` in the same file, as patterns one line or numbered item of the first message must match, so `one-round` checks the first message asks it. When the check needs a per-sample expectation, add a field to `sample.json` and read it from `record.sample`. Add agent-free tests for the new check in [`test/eval-checks.test.mjs`](../../test/eval-checks.test.mjs): one end state that passes and one that fails.

## Try a broken instruction

Copy `skills/metastack` somewhere outside the repository, edit the copy, and run against it:

```sh
cp -R skills/metastack /tmp/metastack-broken
npm run eval -- --skill /tmp/metastack-broken --sample shop
```

A check that drops below its usual rate points at the instruction you changed.
