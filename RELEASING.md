# Releasing Metastack

A release is a version in `skills/metastack/CHANGELOG.md`, a `v<version>` tag on `main`, and a GitHub release with that version's changelog section. `npx skills add NathanAB/metastack -g` installs the default branch on a machine, and `npx skills add NathanAB/metastack#v<version> -g` installs one release. `metastack update` fetches the default branch, so `main` is what every machine gets next.

## Release a version

1. On the branch that becomes the release, add a `## <version>` section at the top of `skills/metastack/CHANGELOG.md`. The version must be above the last one. Group its entries under these headings:
	- `### Files Metastack manages` for what changed in what the Machine Setup and the Installer write: the workflow guide, the hooks, the commands, the Manifest.
	- `### Skills` for skills added, dropped or moved to a new pin.
	- `### Suggestions for your own files` for notes about files the repository owns. An Update prints them and never applies them.
2. Run the three release checks. Each prints one line when it passes. Paste each line into the new section.

	```sh
	npm run eval:routing
	npm run eval
	npm run eval:update -- --from v<previous version>
	```

	`npm run eval` needs the `claude` CLI signed in. It runs on that Claude Code account and uses its usage allowance; the cost it prints is notional unless `ANTHROPIC_API_KEY` is set. By default it makes 2 runs per sample, all at once, in under 10 minutes. It passes when each check passes on at least 80% of all runs (8 of 10) and no check fails both runs of one sample. `npm run eval:update` uses no agent but needs the network for the skills CLI. `--from` picks what it proves. From a revision that kept everything in the repository (0.1.0, which has no tag: pass the commit `54f339a`), it builds a repository with that revision's own scripts, then moves it to this revision's layout on a machine this revision set up. From a revision that already has the machine setup, it sets a machine up from that revision and updates it; no such release exists yet, so only the unit tests run that path until the release after 0.2.0.

	Save each eval's `results.json` (its path is printed) as a comment on the release pull request, so every number in a pasted line can be traced to its run.
3. Run the whole suite, including the checks that need the network and Bun:

	```sh
	METASTACK_SKILLS_CLI=1 METASTACK_TESTED_ENV=1 GITHUB_TOKEN=$(gh auth token) npm test
	```

	`npm test` fails while the new section lacks a group or a passing line, or while a risk below has no check. CI runs the same suite on every pull request.
4. Read `README.md` and check that it still matches what ships: the modules, the skill packs, the tested stack, the supported systems, and the install and update commands. The maintainer writes the page and reviews it by hand; no test reads it.
5. Merge the pull request into `main` with a merge commit once CI passes, so the tag in step 6 points at a commit that holds the reviewed history.
6. Tag the merge commit and publish the release:

	```sh
	git tag v<version> <merge commit>
	git push origin v<version>
	gh release create v<version> --title v<version> --notes-file <file holding the version's changelog section>
	```

## Risks the release checks cover

Each risk the spec names is written as what must never happen. `test/fixtures/spec-risks.json` holds the list: issue #1's, rewritten for the machine-wide install ([ADR 0016](docs/adr/0016-installed-once-per-machine.md)). `test/release.test.mjs` fails when a spec risk has no row, a row names no risk in that list, a row names no check, or a row names a test or eval check that doesn't exist. When the spec adds a risk, add it to the fixture and give it a row.

| Risk | Checked by |
| --- | --- |
| A repository's setup writes a file outside the repository, or the machine's setup changes a shared file outside its own markers or can't be removed. | `test/install.test.mjs: nothing is written outside the repository`, `test/machine.test.mjs: what a maintainer wrote in an instruction file stays byte for byte, through a setup and a later one with a changed guide`, `test/machine.test.mjs: remove puts every file back as it was before the setup, and deletes the ones setup made`, `test/machine.test.mjs: a file that links outside the home folder is left alone and named; one that links inside it is written through`, `eval bootstrap: stayed-inside`, `eval bootstrap: machine-unchanged` |
| An update changes a file a repository owns, or replaces or removes a skill the maintainer added or edited. | `test/answers.test.mjs: a run from a newer copy leaves the root map and coding standards byte-identical and offers their notes as suggestions`, `test/skills.test.mjs: something already at a link's place is the maintainer's: it is left alone and reported, and never removed`, `test/skills.test.mjs: a run stops on a skill edited since it was installed, naming where it is, and changes nothing`, `test/update.test.mjs: a failed fetch is an error, and the machine is left as it was`, `eval update: repo-owned-unchanged`, `eval update: maintainer-skill-survives` |
| A repository's setup, or its move off the 0.1.0 layout, mixes its changes with uncommitted work, or stops halfway leaving a state that isn't one revertible change. | `test/answers-file.test.mjs: with other uncommitted work, the stop names that work and not the answers file, which is gone`, `test/install.test.mjs: uncommitted work stops the move before it removes anything`, `test/skills.test.mjs: a run stops at the first failing command, with the store as it was and nothing recorded or linked`, `eval bootstrap: committed`, `eval update: one-change`, `eval update: only-metastack-paths` |
| The same Manifest, or the same Machine Record, and revision produce different bytes on two runs. | `test/install.test.mjs: the same inputs give the same bytes, and a rerun changes nothing`, `test/guide.test.mjs: the same Machine Record gives the same bytes, and the guide's skills are the ones the record's choice selects`, `test/machine.test.mjs: a second setup with nothing new changes no file, and says so` |
| A Guardrail is listed as enforced without a Guardrail Proof, or its Guardrail Proof passes while a planted violation gets through. | `test/guardrails.test.mjs: a made-up Proof is refused: a check that lets the planted commit through, and the Installer undoes the commit`, `test/guardrails.test.mjs: a check taken out of the Manifest by hand after proving: --rules stops listing the gate, and replaying drops its Proof`, `test/guardrails.test.mjs: a Guardrail never proven gets no row from --rules, which names it as not enforced`, `eval bootstrap: rules`, `eval update: carried-check-refuses` |
| An existing repository's custom instructions, hooks or skills are lost or stop working. | `test/hook.test.mjs: a repository Metastack never set up commits as before, and its own hook still runs`, `test/hook.test.mjs: a hooks folder the repository's own git settings name is the one passed through to`, `test/install.test.mjs: a skill the maintainer installed, or installed again from elsewhere, stays and is named`, `test/install.test.mjs: a managed file edited since 0.1.0 wrote it is kept and named, and no longer recorded`, `eval bootstrap: kept-files`, `eval update: edited-managed-kept`, `eval update: checks-carried` |
| A commit check silently doesn't run in a checkout: a worktree another tool made, a repository with its own hooks folder, or a branch older than the setup. | `test/hook.test.mjs: a linked worktree on a branch that has the settings file runs its checks with no step taken in it`, `test/hook.test.mjs: a checkout whose git settings still point at the old hooks folder gets its checks through the file that hands over, once`, `test/doctor.test.mjs: a set-up checkout whose own git settings name a hooks folder is wrong, and --fix moves the setting aside so git runs the machine's hooks`, `test/hook.test.mjs: a hooks folder doctor moved out of git's setting still runs, after the checks, and a hand-over in it doesn't run them twice`, `test/guardrails.test.mjs: a repository whose own git settings name a hooks folder isn't enforced until doctor has moved that setting`, `test/hook.test.mjs: a worktree on a branch older than the settings file commits, and says once that its checks aren't running`, `test/machine.test.mjs: after a setup, a commit runs the hook folder's pre-commit, and a repository that names its own hooks folder keeps git on that one` |
| A repository without a UI gets UI Guardrails, or the guide's UI rules read as applying to a repository that has none. | `test/design-system.test.mjs: a repository without a UI is refused the module and gets none of its files`, `test/guide.test.mjs: the screenshot rules are always there, worded for a repository with a UI`, `eval bootstrap: fits-traits` |
| A staged secret reaches a commit, or worktree setup copies or prints a secret. | `test/secret-safety.test.mjs: a staged credential is refused naming the file and what to do instead, and the Proof is recorded`, `test/worktree.test.mjs: create links the local env files and never copies or prints a secret` |
| Worktree cleanup removes a worktree that is dirty, unmerged or in use, or fails to recognize a squash-merged branch as merged. | `test/worktree.test.mjs: clean --apply keeps every worktree that holds work or is in use`, `test/worktree.test.mjs: clean --apply removes clean merged and squash-merged worktrees and their branches`, `test/worktree.test.mjs: clean sees a squash merge the default branch has since built on, and still keeps a branch that only looks alike` |
| A worktree a coding agent made on its own starts from a stale default branch, or setting it up moves a branch that holds work. | `test/worktree.test.mjs: from the hook, it fast-forwards a brand-new worktree cut from a stale local default branch, links env files and installs`, `test/worktree.test.mjs: it leaves a branch with its own commits alone and prints the rebase command`, `test/worktree.test.mjs: from the hook, a worktree made on purpose at an older commit stays there` |
| An Adapted Engineering System is presented as tested. | `test/design-system.test.mjs: on another UI stack, the fitted check is Repo-owned, the setup is Adapted, and it carries the same Proof`, `eval bootstrap: label` |
| A release ships a Catalog entry that no longer resolves. | `test/skills-cli.test.mjs: every Catalog entry resolves at its pin`, `test/skills.test.mjs: check passes a Catalog whose pins all resolve, reporting how far each branch moved` |
| The machine's setup or an update installs a skill revision that no Metastack release reviewed. | `test/skills.test.mjs: apply refuses to record a skill the CLI said it installed but the lock doesn't show`, `test/skills.test.mjs: a skill the CLI calls missing while its folder is there counts as edited`, `eval bootstrap: skills-installed`, `eval update: applied-new-revision` |

Routing has no risk row of its own. `npm run eval:routing` measures it, and `test/routing-release.test.mjs` blocks a release whose pass rate is below the minimum.
