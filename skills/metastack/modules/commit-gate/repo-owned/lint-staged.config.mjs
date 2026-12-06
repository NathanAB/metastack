export default {
  "*": "prettier --check --ignore-unknown",
  "*.{js,jsx,ts,tsx,mjs,cjs}":
    "eslint --max-warnings=0 --no-warn-ignored --pass-on-unpruned-suppressions",
}
