## Secrets

This applies in a repository whose `.metastack/manifest.json` lists `secret-safety`.

The environment the repository needs is declared in `.env.schema`. Values live in `.env.local` and other git-ignored env files, or in the secret store the schema names, never in a committed file.

To see what the environment holds, run `varlock load --agent` through the package manager: `bunx varlock load --agent` with Bun, `npx varlock load --agent` with npm. It prints each variable as JSON with sensitive values redacted. Never read `.env`, `.env.local` or any other env file directly, and never print a variable with `env`, `printenv`, `echo`, `varlock printenv` or `varlock load --format json`: each shows the raw value, and whatever you read can end up in a log, a transcript or a commit.

A new variable goes into `.env.schema` first, marked `@sensitive` when its value is secret, then its value into `.env.local`. The commit hook refuses a staged file that holds a credential; when it does, move the value out of the file as its message says, and never skip the hook.
