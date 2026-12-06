// The commit gate's checks, run by lint-staged on the staged files only.
// They check and never fix, so a refused commit leaves the files as they were.
export default {
  "*": "prettier --check --ignore-unknown",
  "*.{js,jsx,ts,tsx,mjs,cjs}":
    "eslint --max-warnings=0 --no-warn-ignored --pass-on-unpruned-suppressions",
}
