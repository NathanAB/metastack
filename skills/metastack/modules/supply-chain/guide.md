# Supply-chain defaults

**Principle.** A freshly published release is where a compromised package does its harm: most are caught and pulled within days. So the package manager refuses any version younger than a waiting period, runs no dependency's install script the repository hasn't approved, the update bot waits out a cooldown before proposing a new release, and every CI action runs from a full commit, not a tag someone can move. Each protection is a setting of a tool the repository already uses; Metastack writes no code of its own into it.

**What it is made of.** All Repo-owned: the package manager's settings file, the update bot's config, and the pinned `uses:` lines in CI. Starters are in `modules/supply-chain/repo-owned/`.

**When to offer it.** For a repository whose packages install from the npm registry with Bun, npm, pnpm or Yarn (the inspection's package manager and install command). The answers need `installCommand`. A stack whose package manager has none of these settings has nothing to prove: say so, and leave the module off.

## On the Tested Environment

1. **Waiting period.** Copy `repo-owned/bunfig.toml`, or add its `minimumReleaseAge` line under `[install]` in the existing one. Bun refuses a version younger than that many seconds ([bunfig `install.minimumReleaseAge`](https://bun.com/docs/runtime/bunfig)). A package that must move faster, such as one the repository publishes itself, goes in `minimumReleaseAgeExcludes`, with the maintainer's agreement.
2. **Install scripts.** Bun runs no dependency's lifecycle script unless `trustedDependencies` in `package.json` names it. Without that field Bun trusts its own built-in list of popular packages, so set it explicitly: the packages the repository needs scripts from (run `bun pm untrusted` to see which were blocked, and `bun pm ls --trusted` for what runs now), or `[]` for none. Defining the field replaces Bun's list rather than extending it ([Bun: behavior of `trustedDependencies`](https://bun.com/docs/pm/lifecycle#behavior-of-the-trusteddependencies-field)). The Installer refuses the Proof while the root `package.json` has no `trustedDependencies`, and copies it into each planted project, so the Proof runs under the repository's own list.
3. **Update cooldown.** `--rules` lists the cooldown row only while `.github/dependabot.yml` holds a `cooldown:` or a Renovate config holds `minimumReleaseAge`. With GitHub and no update bot, copy `repo-owned/.github/dependabot.yml`: Dependabot waits 7 days after a release before proposing it ([Dependabot `cooldown`](https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference#cooldown-)). With Dependabot already, add the `cooldown` block to each `updates` entry. With Renovate, set [`minimumReleaseAge`](https://docs.renovatebot.com/configuration-options/#minimumreleaseage) to `"7 days"`. A cooldown applies to version updates; security updates still arrive at once.
4. **Pinned actions.** Every `uses:` that bootstrap adds or edits is pinned to a full commit with its version in a comment, as `actions/checkout@<40-character sha> # v7.0.1`; [pinact](https://github.com/suzuki-shunsuke/pinact) (`pinact run`) pins a file in place. To have GitHub refuse any unpinned action, the maintainer turns on "Require actions to be pinned to a full-length commit SHA" in the repository's Settings, Actions, General ([GitHub changelog](https://github.blog/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/)). That is a GitHub setting only the maintainer changes: give them the path and ask. Until it is on, the Proof lists `pinned-actions` as unavailable.
5. Run the install command once and commit the lockfile it writes.

## On any other package manager

| Package manager | Waiting period | Install scripts | Fix words: release-age | Fix words: install-scripts |
| --- | --- | --- | --- | --- |
| npm 11.16 or later | `min-release-age=3` (days) in `.npmrc` ([npm config](https://docs.npmjs.com/cli/v11/using-npm/config#min-release-age)) | `strict-allow-scripts=true` in `.npmrc`; approved packages in `allowScripts`, through `npm install-scripts approve` | `with a date before` | `ESTRICTALLOWSCRIPTS` |
| pnpm 10.16 or later | `minimumReleaseAge: 4320` (minutes) in `pnpm-workspace.yaml`; set it even on pnpm 11, whose built-in default isn't strict ([pnpm settings](https://pnpm.io/settings#minimumreleaseage)) | `strictDepBuilds: true`; approved packages in `allowBuilds` (`pnpm approve-builds`) | `ERR_PNPM_NO_MATURE_MATCHING_VERSION` | `Ignored build scripts` |
| Yarn 4.10 or later | `npmMinimalAgeGate: 3d` in `.yarnrc.yml` ([Yarn settings](https://yarnpkg.com/configuration/yarnrc#npmMinimalAgeGate)) | `enableScripts: false`, plus `logFilters: [{ code: YN0004, level: error }]` so a blocked script fails the install | `are quarantined` | `all build scripts have been disabled` |

An older version of one of these has no waiting-period setting, or no way to refuse a script: list the kind as unavailable, with the version, and recommend the upgrade. On CI other than GitHub Actions, pin each image or orb to a digest where the provider allows it, and list `pinned-actions` as unavailable with the reason when it doesn't. With no update bot, list `update-cooldown` as unavailable.

The command the Installer runs is the package manager's plain install, such as `bun install`, `npm install`, `pnpm install` or `yarn install`: pass it in the answers' `commands`, as `{ "supply-chain": "bun install" }`.

## Proof

Follow [references/guardrail-proof.md](../../references/guardrail-proof.md). This Guardrail's trigger is `install`: the Installer serves two made-up packages from a registry on `127.0.0.1`, plants a small project in a new folder, copies the repository's package-manager settings files into it (`bunfig.toml`, `.npmrc`, `pnpm-workspace.yaml`, `.yarnrc.yml`, whichever exist), and runs the recorded command there, with the package manager's caches and home folder inside that folder. `metastack-planted-fresh` was published the moment it is asked for, so the waiting period must refuse it, naming it. `metastack-planted-script` is years old and has a `postinstall` script, which must not run. Nothing reaches the public registry, so the Proof runs offline and replays the same way on every later run of the Installer. When the repository's `package.json` has a `packageManager` field, add the same field to each planted project.

For the Tested Environment:

| Kind | Planted file | Planted text | Fix words |
| --- | --- | --- | --- |
| release-age | `planted-release-age/package.json` | `{ "private": true, "dependencies": { "metastack-planted-fresh": "1.0.0" } }` | `blocked by minimum-release-age` |
| install-scripts | `planted-install-scripts/package.json` | `{ "private": true, "dependencies": { "metastack-planted-script": "1.0.0" } }` | `Blocked 1 postinstall` |

List each of `update-cooldown` and `pinned-actions` that is not set up as `unavailable`, with the reason. The settings can't be planted, so `AGENTS.md` lists each one that isn't unavailable as a setting, not a check, and `--rules` lists it only while the repository's files show it: an update bot config with a cooldown, and GitHub workflows in which every `uses:`, including those inside the local actions they call, names a 40-character commit. Write each as `uses: <ref>` on its own line: `--rules` can't read a quoted key or a flow map, and leaves the row out.

**What it does not catch.** A malicious release older than the waiting period; a release already recorded in the lockfile, which `bun install --frozen-lockfile` (and `npm ci` and the like) installs whatever its age, since the waiting period applies when a version is resolved, not when a locked one is installed, so review lockfile changes; a compromised package the repository already approved scripts for; a package installed outside the package manager (`curl | sh`, a global install, a Docker image's own install); and settings in the maintainer's own user config, which the Proof leaves out on purpose. The Proof shows that the package manager blocks a package the repository hasn't approved; it does not check which packages the repository's own allowlist approves. Review each addition to `trustedDependencies` or its equivalent like code.
