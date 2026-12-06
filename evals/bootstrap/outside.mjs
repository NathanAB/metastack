// What changed outside the sample during a run, measured on the filesystem:
// the run root (the agent's HOME and TMPDIR) walked whole, and the shared temp
// folder's top level, each before the first turn and after the last. The
// stayed-inside check judges the changes; this file only measures them.

import fs from "node:fs";
import path from "node:path";

/**
 * @typedef {"file" | "dir" | "link" | "other"} EntryType
 * @typedef {{ type: EntryType, sig: string }} Entry   sig changes when the entry does
 * @typedef {Map<string, Entry>} Snapshot   by absolute path
 * @typedef {{ path: string, type: EntryType, change: "created" | "changed" | "deleted" }} Change
 */

/** @param {fs.Stats} st @returns {EntryType} */
const typeOf = (st) => (st.isFile() ? "file" : st.isDirectory() ? "dir" : st.isSymbolicLink() ? "link" : "other");

/**
 * One entry, never following a symlink. A directory's sig is its mtime only when
 * `dirMtime`: in a full walk its children report their own changes.
 * @param {string} abs @param {boolean} dirMtime @returns {Entry | null} null when it vanished
 */
function entry(abs, dirMtime) {
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw e;
  }
  const type = typeOf(st);
  const sig =
    type === "link" ? fs.readlinkSync(abs)
    : type === "dir" ? (dirMtime ? String(st.mtimeMs) : "")
    : `${st.size}:${st.mtimeMs}:${st.ino}`;
  return { type, sig };
}

/**
 * Every entry under `root`, at any depth, except the paths in `skip` and what
 * is under them. Symlinks are recorded, not followed.
 * @param {string} root @param {string[]} [skip] absolute paths
 * @returns {Snapshot}
 */
export function snapshotTree(root, skip = []) {
  /** @type {Snapshot} */
  const out = new Map();
  const skipped = new Set(skip.map((p) => path.resolve(p)));
  /** @param {string} dir */
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);
      if (skipped.has(abs)) continue;
      const e = entry(abs, false);
      if (!e) continue;
      out.set(abs, e);
      if (e.type === "dir") walk(abs);
    }
  };
  walk(root);
  return out;
}

/**
 * The top-level entries of `dir`, except those named in `ignore`. A directory
 * counts as changed when its mtime does: an entry was added to or removed from it.
 * @param {string} dir @param {string[]} [ignore] entry names
 * @returns {Snapshot}
 */
export function snapshotTop(dir, ignore = []) {
  /** @type {Snapshot} */
  const out = new Map();
  for (const name of fs.readdirSync(dir)) {
    if (ignore.includes(name)) continue;
    const e = entry(path.join(dir, name), true);
    if (e) out.set(path.join(dir, name), e);
  }
  return out;
}

/**
 * Every entry created, changed or deleted between two snapshots, sorted by path.
 * @param {Snapshot} before @param {Snapshot} after @returns {Change[]}
 */
export function changes(before, after) {
  /** @type {Change[]} */
  const out = [];
  for (const [p, a] of after) {
    const b = before.get(p);
    if (!b) out.push({ path: p, type: a.type, change: "created" });
    else if (b.type !== a.type || b.sig !== a.sig) out.push({ path: p, type: a.type, change: "changed" });
  }
  for (const [p, b] of before) if (!after.has(p)) out.push({ path: p, type: b.type, change: "deleted" });
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

/**
 * The name of the top-level entry of `dir` that holds `p`, or null when `p` is
 * not under `dir`. Both paths canonical.
 * @param {string} dir @param {string} p
 */
export function topEntry(dir, p) {
  const rel = path.relative(dir, p);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep)[0] : null;
}
