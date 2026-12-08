| No commit holds a credential or the value of a variable `.env.schema` marks sensitive | Secret safety: once a clone's dependencies are installed, the pre-commit hook runs secretlint and `varlock scan --staged` on the staged files and refuses the commit |
| Agents inspect the environment with `bunx varlock load --agent` and never read env files | Nothing yet: the workflow guide states it |
