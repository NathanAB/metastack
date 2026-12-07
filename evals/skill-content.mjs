// The skill content an eval ran on, as one short hash every release line
// carries, so a release can't pass on a line from an earlier revision.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Whether the release gate holds a revision's lines to this checkout's skill
 * content: on a pull request into main, a push to main, or with METASTACK_RELEASE=1.
 * The default branch is what `npx skills add` installs, so a change ships when it reaches main.
 */
export const RELEASING =
  process.env.GITHUB_BASE_REF === "main" || process.env.GITHUB_REF === "refs/heads/main" || process.env.METASTACK_RELEASE === "1";

/** The skill's own folder in this checkout. */
export const SKILL = path.resolve(import.meta.dirname, "..", "skills", "metastack");

/**
 * A hash of every file under `dir`, each by its path and bytes, leaving out the
 * CHANGELOG (it holds the lines, so a line could never match) and Finder's `.DS_Store`.
 * @param {string} [dir] @returns {string} 12 hex digits
 */
export function skillContent(dir = SKILL) {
  const files = fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((rel) => rel.split(path.sep).join("/"))
    .filter((rel) => rel !== "CHANGELOG.md" && path.posix.basename(rel) !== ".DS_Store" && fs.lstatSync(path.join(dir, rel)).isFile())
    .sort();
  const h = createHash("sha256");
  for (const rel of files) h.update(`${rel}\0`).update(fs.readFileSync(path.join(dir, rel))).update("\0");
  return h.digest("hex").slice(0, 12);
}
