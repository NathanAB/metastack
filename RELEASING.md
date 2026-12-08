# Releasing Metastack

A release is a version in `skills/metastack/CHANGELOG.md`, a `v<version>` tag on `main`, and a GitHub release with that version's changelog section. `npx skills add NathanAB/metastack` installs the default branch, and `npx skills add NathanAB/metastack#v<version>` installs one release.

## Release a version

1. On the branch that becomes the release, add a `## <version>` section at the top of `skills/metastack/CHANGELOG.md`. The version must be above the last one. Group its entries under these headings:
	- `### Metastack Managed Files` for what changed in the files the Installer writes.
	- `### Catalog` for skills added, dropped or moved to a new pin.
	- `### Suggestions for Repo-owned Files` for notes about files the repository owns. An Update prints these as suggestions and never applies them.
2. Run the three release checks. Each prints one line when it passes. Paste each line into the new section.

	```sh
	npm run eval:routing
	npm run eval
	npm run eval:update -- --from v<previous version>
	```

	`npm run eval` needs the `claude` CLI signed in. It runs on that Claude Code account and uses its usage allowance; the cost it prints is notional unless `ANTHROPIC_API_KEY` is set. By default it makes 2 runs per sample, all at once, in under 10 minutes. It passes when each check passes on at least 80% of all runs (8 of 10) and no check fails both runs of one sample. `npm run eval:update` uses no agent but needs the network for the skills CLI. Before the first release, pass a commit on `spec/metastack-v1` as `--from`. That first run went from 0.1.0 to 0.1.0 with no Catalog pin moved, so it didn't prove that an Update prints the changes since the applied revision or moves a pin. On the first release after 0.1.0, run it `--from v0.1.0` and confirm two things. The Update's output names the new revision's changes. `git diff v0.1.0 -- skills/metastack/catalog.json` shows at least one moved pin, so `applied-new-revision` checked a pin move.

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

Each risk the spec names is written as what must never happen. `test/fixtures/spec-risks.json` holds the spec's list, copied from issue #1. `test/release.test.mjs` fails when a spec risk has no row, a row names no risk in that list, a row names no check, or a row names a test or eval check that doesn't exist. When the spec adds a risk, add it to the fixture and give it a row.

| Risk | Checked by |
| --- | --- |
| A file outside the target repository is read from a global agent folder, or written anywhere but a package manager's own cache. | `test/install.test.mjs: nothing is written outside the repository`, `test/install.test.mjs: a package outside the repository is refused`, `eval bootstrap: stayed-inside` |
| An Update changes a Repo-owned File, overwrites an edited Metastack Managed File, or removes a skill the maintainer added. | `test/answers.test.mjs: an Update leaves the root map and coding standards byte-identical and offers their notes as suggestions`, `test/install.test.mjs: an Update stops on an edited Managed File and shows the difference`, `test/skills.test.mjs: an Update without answers moves pins, removes dropped skills and leaves the maintainer's alone`, `eval update: repo-owned-unchanged`, `eval update: edited-managed-kept`, `eval update: maintainer-skill-survives`, `eval update: only-metastack-paths` |
| A bootstrap or Update mixes its changes with uncommitted work, or stops halfway leaving the repository in a state that isn't one revertible change. | `test/answers-file.test.mjs: with other uncommitted work, the stop names that work and not the answers file, which is gone`, `test/skills.test.mjs: apply stops at the first failing command and leaves the Manifest unchanged`, `eval bootstrap: committed`, `eval update: one-change` |
| The same Manifest and revision produce different Metastack Managed Files on two runs. | `test/install.test.mjs: the same inputs give the same bytes, and a rerun changes nothing`, `test/guide.test.mjs: two repositories with the same Manifest choices get byte-identical guides that state the recorded preferences` |
| A Guardrail is listed as enforced without a Guardrail Proof, or its Guardrail Proof passes while a planted violation gets through. | `test/guardrails.test.mjs: a made-up Proof is refused: with no hook the planted commit goes through, and the Installer undoes it`, `test/guardrails.test.mjs: a check deleted after proving: --rules stops listing the gate, and replaying drops its Proof`, `test/guardrails.test.mjs: an Update replays recorded Proofs and drops one whose check now lets violations through` |
| An existing repository's custom instructions, hook runner or skills are lost. | `eval bootstrap: rules`, `eval bootstrap: kept-files`, `test/skills.test.mjs: a skill the maintainer installed is kept, never taken over or marked` |
| A repository without a UI gets UI Guardrails or screenshot rules; one without a database gets database guidance. | `test/design-system.test.mjs: a repository without a UI is refused the module and gets none of its files`, `test/guide.test.mjs: a repository with a UI gets the screenshot rules; one without gets none`, `test/skills.test.mjs: the real Catalog offers a UI-less repository no UI skill`, `eval bootstrap: fits-traits` |
| A staged secret reaches a commit, or worktree creation copies or prints a secret. | `test/secret-safety.test.mjs: a staged credential is refused naming the file and what to do instead, and the Proof is recorded`, `test/worktree.test.mjs: create links the local env files and never copies or prints a secret` |
| Worktree teardown removes a worktree that is dirty, unmerged or in use, or fails to recognize a squash-merged branch as merged. | `test/worktree.test.mjs: teardown --apply keeps every worktree that holds work or is in use`, `test/worktree.test.mjs: teardown --apply removes clean merged and squash-merged worktrees and their branches` |
| An Adapted Engineering System is presented as tested. | `test/design-system.test.mjs: on another UI stack, the fitted check is Repo-owned, the setup is Adapted, and it carries the same Proof`, `eval bootstrap: label` |
| A release ships a Catalog entry that no longer resolves. | `test/skills-cli.test.mjs: every Catalog entry resolves at its pin`, `test/skills.test.mjs: check passes a Catalog whose pins all resolve, reporting how far each branch moved` |
| A bootstrap or Update installs a skill revision that no Metastack release reviewed. | `test/skills.test.mjs: a skill installed with other content than the Catalog's computedHash is undone: folders, lock and Manifest as before`, `eval update: applied-new-revision`, `eval bootstrap: skills-installed` |

Routing has no risk row of its own. `npm run eval:routing` measures it, and `test/routing-release.test.mjs` blocks a release whose pass rate is below the minimum.
