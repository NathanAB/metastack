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
 * A hash of every file and symlink under `dir`, at any depth: each by its path,
 * then its bytes or, for a symlink, its link text. It leaves out the CHANGELOG
 * (it holds the lines, so a line could never match) and Finder's `.DS_Store`.
 * @param {string} [dir] @returns {string} 12 hex digits
 */
export function skillContent(dir = SKILL) {
  const entries = fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((rel) => ({ rel: rel.split(path.sep).join("/"), stat: fs.lstatSync(path.join(dir, rel)) }))
    .filter(({ rel, stat }) => rel !== "CHANGELOG.md" && path.posix.basename(rel) !== ".DS_Store" && (stat.isFile() || stat.isSymbolicLink()))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const h = createHash("sha256");
  for (const { rel, stat } of entries) {
    const body = stat.isSymbolicLink() ? Buffer.from(`link:${fs.readlinkSync(path.join(dir, rel))}`) : fs.readFileSync(path.join(dir, rel));
    h.update(`${stat.isSymbolicLink() ? "l" : "f"} ${rel}\0`).update(body).update("\0");
  }
  return h.digest("hex").slice(0, 12);
}
