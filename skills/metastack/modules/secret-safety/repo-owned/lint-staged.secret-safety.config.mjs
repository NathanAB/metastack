import fs from "node:fs"

// Secret safety's check, run by the secret-safety commit check in .metastack/manifest.json. Each path is quoted and
// --no-glob keeps secretlint from reading one with brackets, like app/[id]/page.ts, as a pattern.
export default {
  "*": (files) => [
    `secretlint --no-glob --maskSecrets ${files.map((f) => JSON.stringify(f)).join(" ")}`,
    ...(fs.existsSync(".env.schema") ? ["varlock scan --staged"] : []),
  ],
}
