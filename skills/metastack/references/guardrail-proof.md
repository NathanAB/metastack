# Guardrail Proof

Every enabled Guardrail is proven before bootstrap finishes. You choose what to plant. The Installer plants it, runs the Guardrail, checks that it refused with output naming the planted file (its path, or its file name when the check prints paths from a subfolder) and the fix, removes the plant, and records the result in the Manifest. Only a proven Guardrail goes in the table in `AGENTS.md`.

Trying a Guardrail's tools before the Proof: Never write to `$TMPDIR`, `/tmp` or any other folder outside the repository, not even through a shell redirect. A scratch file, such as one to try a tool, goes inside the repository and is removed before you show the diff.

The `guardrail` key of `modules/<m>/module.json` lists the `kinds` a Proof must cover, the `optionalKinds` it may cover, the `settings` (protections a tool's setting gives, which can't be planted but can be listed as unavailable; one with `evidence` gets its row in `AGENTS.md` only while one of the named files holds the named text), and the `trigger` the Installer runs:

- `commit` is a real `git commit` with only the planted file staged. Git runs the Hook Folder, which runs the check the Manifest's `checks` names for that Guardrail under `pre-commit`, then the repository's own hook. So it is proven only where the Machine Setup is in place and the Manifest names its check.
- `command` is the command the Manifest records for that Guardrail, from the answers' `commands`.
- `install` is the command the Manifest records too, an install, run inside the planted project's own new folder. The Installer serves two made-up packages from a registry on `127.0.0.1` and points every package manager at it: `metastack-planted-fresh`, published the moment it is asked for, and `metastack-planted-script`, years old, with an install script. The plant is `planted-<name>/package.json` holding only `private`, `name`, `version`, `packageManager` and `dependencies`, with one dependency: the made-up package the module's `fixtures` names for that kind, at exactly `1.0.0`. The Installer checks this on every Proof it is given and on every Proof it replays from the Manifest, so a plant can't carry a script or reach another host. It copies the root `package.json` fields the module's `packageFields` names for the repository's package manager (the packages' `packageManager` trait) into the plant, refusing the Proof while one is missing, and the repository's settings files the module's `config` names into that folder, keeps the package manager's home and caches inside it, and removes the whole folder afterwards. A plant depending on `metastack-planted-fresh` must be refused with output naming it and holding the fix; one depending on `metastack-planted-script` must leave its install script unrun, with output holding the fix.

## 1. Choose what to plant

Start from the module guide's plant table. For each kind in `kinds`, and each optional kind the maintainer turned on, write one violation:

- `file`: a new path whose name starts with `planted` (`src/planted-lint.ts`; a test: `src/planted.test.ts` or the stack's equivalent). It must not exist yet, and must sit in the working tree, not inside a `.git` folder.
- `planted`: the whole text of that file. Make it the smallest violation of that kind and nothing else, in the repository's own style (semicolons, quotes, indentation), so it passes every check the Guardrail runs before the one it targets: a lint violation the type checker would also catch proves the type check, not the linter.
- `fix`: words the Guardrail's output must contain, naming what to change: at least 8 characters of the refusing tool's own message for that violation, not part of the planted path, and never a line the Guardrail prints on every failure. The plant table gives them for the Tested Environment.

The Installer can't tell which of a Guardrail's steps refused a plant. It checks only that the run failed and that the output names the file and holds the `fix` words, so the `kind` you write is your claim. A `format` plant the linter refuses first still records as proving `format`. Keep each plant clean for every step but its own, and take the `fix` words from a message only the targeted tool prints.

## 2. Hand it to the Installer

Commit or unstage any staged changes first. Then, from the repository root, pass the plan on stdin. When your shell refuses a heredoc or a redirect, write the plan, or the list of plans, to `.metastack/proofs.json` with your file tool and run `metastack repo --proof .metastack/proofs.json`: the script reads that file and deletes it.

```sh
metastack repo --proof - <<'EOF'
{
  "guardrail": "quality-gate",
  "violations": [
    { "kind": "types", "file": "src/planted-types.ts", "planted": "export const plantedType: number = \"not a number\"", "fix": "is not assignable to type" }
  ],
  "unavailable": [ { "kind": "dead-code", "reason": "no dead-code tool exists for this stack" } ],
  "baselines": [ { "file": "eslint-suppressions.json", "count": 12, "note": "existing lint violations recorded" } ]
}
EOF
```

- Exit 0 means every planted violation was refused. The Proof is recorded with each exit code and the lines the Guardrail printed.
- Exit 1 means nothing was recorded, and the Installer says why. When the output didn't hold the `fix` words, it prints that output: take the words from it and run again. When the Guardrail let a violation through, or its output didn't name the planted file, fix the Guardrail, not the plan.
- "Can't be proven on this machine", for a commit Guardrail, means git here doesn't run the Hook Folder, so nothing was planted and an earlier Proof stays. Run `metastack check`. When it names something wrong, SKILL.md step 1 puts it right. When the message says the repository's own git settings name the hooks folder, follow the commit gate's guide, "With a hook of the repository's own": what sets the folder comes out, and `metastack doctor --fix` puts git back on the Hook Folder. Never get past it by unsetting `core.hooksPath` or pointing a hook at Metastack yourself.
- "Names no commit check", for a commit Guardrail, means the answers gave no `checks` entry named as its module: add it and run the Installer again ([bootstrap.md](bootstrap.md) step 3).
- `unavailable` is for a kind or setting the repository's stack has no tool for, a kind left out of the gate with the maintainer's agreement (a type checker with no baseline on a repository that has type errors), and an optional kind the maintainer turned off. Give the reason in words the maintainer will recognise, on one line with no `|`.
- `baselines` is only for a Guardrail started from a baseline: one entry for each file that holds one, with `count`, the number of existing violations it holds. A reviewer compares a later count against this one, since rerunning the baseline's command can grow it.

**Every Guardrail in one call.** Set up every Guardrail first, then pass a JSON list of their plans, one entry per Guardrail, each the object above:

```sh
metastack repo --proof - <<'EOF'
[
  { "guardrail": "commit-gate", "violations": [ ... ] },
  { "guardrail": "quality-gate", "violations": [ ... ] }
]
EOF
```

The Installer proves them in order and records each one as it lands. A refused entry doesn't stop the rest. It prints each Guardrail's result and the seconds it took, and exits 0 only when every one was proven; otherwise 1, with each refusal's reason. A list naming a Guardrail twice is refused before anything is planted. Prove again only the refused ones, as a list or one object.

**The harmless commit.** For a `commit` Guardrail, once every plant was refused, the Installer stages `planted-pass.txt` at the repository root, holding one plain line, and makes a real commit the hook must let through. It undoes that commit like a plant's, records how long it took in the Proof's `pass`, and prints it in the success line: report that time. A hook that refuses it is refused as broken rather than strict, with the last lines it printed: a step that fails on every commit, such as a scanner that crashes after an earlier one refused the plant, or a hook of the repository's own that fails. Fix the check or the hook, not the plan. Keep `planted-pass.txt` free for it.

The Installer removes each planted file, unstages it and undoes any commit it made. Ctrl-C or a `kill` stops the Guardrail run too, cleans up, and exits non-zero with nothing recorded. Each run gets 600 seconds; for a slower Guardrail, set `METASTACK_PROOF_TIMEOUT` to more seconds. A run killed outright is finished by the next Installer run other than `--rules`, once the Guardrail run it started has ended.

## 3. Report it

After every Guardrail is proven, run `metastack repo --rules`. It prints the rows of the table in `AGENTS.md` for the proven Guardrails and names every Guardrail that is not enforced. Your closing report (SKILL.md step 6) gives the proven guardrails one line between them, by name. What was planted and what each tool printed stays in the Manifest's `proofs`: give it only when the maintainer asks. It gives one line to each of these:

- a Guardrail that is not enforced: why, and the one thing the maintainer does to finish it;
- a kind a Guardrail does not check here: which, and why.

A Proof goes stale when its Guardrail changes. A run of the Installer that changes a Guardrail's command, or a commit Guardrail's check, drops its Proof: prove it again. `metastack repo --proof` with nothing after it replays every recorded Proof and drops each one that no longer blocks, or whose hook refuses the harmless commit. The run that moves a repository off 0.1.0 does the same at its end. Any other run of `metastack repo` keeps the recorded Proofs without running them and says how many, since a replay runs each Guardrail once per planted violation. A replay that can't reach the Guardrail, because git here doesn't run the Hook Folder or the check failed before it judged the plant, keeps the recorded Proof and says so. `--rules` runs no Guardrail. It leaves out a commit Guardrail when the Manifest names no check for it, or when git in this checkout doesn't run the Hook Folder. Any other break, such as a check that no longer refuses, shows only when the Proof is replayed. Both check the Manifest's recorded command and Proofs as a fresh one is checked, and treat a record that fails as no Proof.
