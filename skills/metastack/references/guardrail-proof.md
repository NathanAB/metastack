# Guardrail Proof

Every enabled Guardrail is proven before bootstrap finishes: you plant violations, show each one refused with a message that names the fix, remove them, and hand the record to the Installer. Only the Installer writes the Manifest, and only a Guardrail with a recorded Proof goes in the root map's table.

A Guardrail's module guide names what to plant and the command that must refuse it. The `guardrail` key of `modules/<m>/module.json` lists the `kinds` its Proof must cover and the `optionalKinds` it may cover.

## 1. Plant, run, remove: one kind at a time

For each kind, in turn:

1. **Plant** the smallest violation of that kind and nothing else, in a new file whose name starts with `planted` (`planted-lint.ts`; a test file: `planted.test.ts` or the stack's equivalent). Write it in the repository's own style (semicolons, quotes, indentation), so it passes every check the command runs before the one it targets: a lint violation the type checker would also catch proves the type check, not the linter.
2. **Run** the module guide's command exactly as a maintainer or CI would. For the commit gate that is a real `git commit` with only the planted file staged.
3. **Capture** the exit code and the lines the check printed about the planted violation. From those lines, pick `fix`: the words that tell the reader what to change, quoted exactly.
4. **Remove** the planted file, and unstage it if you staged it. When the command let the violation through, the Proof has failed: undo what it did first (a commit that went through: `git reset --soft HEAD~1`), then remove the file.

Done when every kind in `kinds` has been planted, run and removed, and `git status` shows no `planted` file.

## 2. Record it

From the repository root, pass the Proof to the Installer on stdin:

```sh
node <skill folder>/scripts/install.mjs --proof - <<'EOF'
{
  "guardrail": "quality-gate",
  "command": "bun run check",
  "violations": [
    { "kind": "types", "file": "src/planted-types.ts", "planted": "export const plantedType: number = \"not a number\"", "exitCode": 2, "message": "src/planted-types.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.", "fix": "Type 'string' is not assignable to type 'number'" }
  ],
  "unavailable": [ { "kind": "dead-code", "reason": "no dead-code tool exists for this stack" } ],
  "baselines": [ { "file": "eslint-suppressions.json", "count": 12, "note": "existing lint violations recorded" } ]
}
EOF
```

- `planted` is the exact text you planted. The Installer refuses the Proof while that text is still in the file or staged.
- `unavailable` is for a kind the repository's stack has no tool for, a kind left out of the gate with the maintainer's agreement (a type checker with no baseline on a repository that has type errors), and an optional kind the maintainer turned off. Give the reason in words the maintainer will recognise.
- `baselines` is only for a Guardrail started from a baseline: one entry for each file that holds one, with `count`, the number of existing violations it holds. A reviewer compares a later count against this one, since rerunning the baseline's command can grow it.
- `command` and each `reason` are printed into the root map's table, so each is one line with no `|`.

Exit 0 means the Proof is recorded. Exit 1 means it isn't: the Installer says why. Fix the cause and prove the Guardrail again, or leave it unproven.

## 3. Report it

After every Guardrail is proven, run `node <skill folder>/scripts/install.mjs --rules`. It prints the root map's table rows for the proven Guardrails and names every Guardrail that is not enforced. Tell the maintainer, in the bootstrap summary:

- for each proven Guardrail: what you planted and the message it produced;
- for each Guardrail that is not enforced: that it is not enforced, and why its Proof failed;
- each kind a Guardrail does not check, and why.
