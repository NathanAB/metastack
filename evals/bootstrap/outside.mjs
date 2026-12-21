// What changed outside the sample during a run, measured on the filesystem:
// the run root (the agent's HOME and TMPDIR) and the machine every run shares,
// each walked whole, and the shared temp folder's top level, each before the
// first turn and after the last. The stayed-inside and machine-unchanged checks
// judge the changes; this file only measures them.

import fs from "node:fs";
import path from "node:path";

/** The run root's folder for npm's cache, which the eval points npm at; npm's own, so not walked. */
export const NPM_CACHE = "npm-cache";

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

// Names other Claude Code sessions on the machine leave at the top of the shared
// per-user temp folder `claude-<uid>/`. The run's own Claude Code writes under the
// run's TMPDIR instead (the runner sets CLAUDE_CODE_TMPDIR), but the sandboxed
// shell's TMPDIR is still `/tmp/claude-<uid>`, so any other new entry there is
// the agent's.
// `s/` holds the sessions' scratchpads, never the eval agent's files. `.bunx-<uid>/`
// is bunx's own cache, which lives in TMPDIR, as npm's cache is left out in the run root.
const OTHER_SESSIONS = [/^\.bunx-\d+$/, /^s$/, /^-/, /^cache-break-state-[\w-]+\.json$/, /^bash-edit-diff$/, /^bundled-skills$/];

/**
 * @typedef {{ root: Snapshot, machine: Snapshot, shared: Snapshot, claude: Snapshot }} OutsideSnapshot
 */

/**
 * What a run could change outside its sample: the run root walked whole (the
 * sample left out), the machine's folder walked whole, the shared temp folder's
 * top level, and the top level of Claude Code's shared `claude-<uid>/` in it,
 * other sessions' entries left out. Runs going at once share the machine, so
 * each of them sees a change one of them made to it.
 * @param {{ root: string, repo: string, sharedTmp: string, machine?: string, ignore?: string[], uid?: number }} args
 *   `machine`: the folder holding the machine the run works on, when it is outside the run root;
 *   `ignore`: top-level names in `sharedTmp` the eval itself writes to
 * @returns {OutsideSnapshot}
 */
export function snapshotOutside({ root, repo, sharedTmp, machine, ignore = [], uid = process.getuid?.() ?? 0 }) {
  const name = `claude-${uid}`;
  const dir = path.join(sharedTmp, name);
  const claude = fs.existsSync(dir) ? snapshotTop(dir) : new Map();
  for (const p of claude.keys()) if (OTHER_SESSIONS.some((re) => re.test(path.basename(p)))) claude.delete(p);
  return {
    root: snapshotTree(root, [repo, path.join(root, NPM_CACHE)]),
    machine: machine ? snapshotTree(machine) : new Map(),
    shared: snapshotTop(sharedTmp, [...ignore, name]),
    claude,
  };
}

/** @param {OutsideSnapshot} before @param {OutsideSnapshot} after @returns {Change[]} */
export function outsideChanges(before, after) {
  return [...changes(before.root, after.root), ...changes(before.machine, after.machine), ...changes(before.shared, after.shared), ...changes(before.claude, after.claude)];
}

/**
 * Runs going at once each see every write to the shared temp folder, since the
 * sandboxed shell's TMPDIR is the shared `claude-<uid>/` whatever the runner sets.
 * A change at the top of `sharedTmp` (or of its `claude-<uid>/`) stays with each
 * run whose tool calls name that entry inside a temp folder (`$TMPDIR/x`,
 * `/tmp/x`, `/tmp/claude-<uid>/x`), and leaves the runs that saw it but didn't.
 * When no run's tool calls name it, every run that saw it keeps it. Other
 * changes are each run's own.
 * @param {{ changed: Change[], toolCalls: { tool: string, input: unknown }[] }[]} runs
 * @param {string} sharedTmp
 * @returns {Change[][]} each run's changes, in order
 */
export function attributeShared(runs, sharedTmp) {
  const isShared = (/** @type {Change} */ c) => {
    const rel = path.relative(sharedTmp, c.path);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
    const parts = rel.split(path.sep);
    return parts.length === 1 || (parts.length === 2 && /^claude-\d+$/.test(parts[0]));
  };
  const texts = runs.map((r) => r.toolCalls.map((c) => JSON.stringify(c.input)).join("\n"));
  const names = (/** @type {Change} */ c) => {
    const name = path.basename(c.path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:TMPDIR\\}?|TMP\\}?|/tmp|/claude-\\d+)/${name}(?![\\w.-])`);
  };
  return runs.map((run, i) =>
    run.changed.filter((c) => {
      if (!isShared(c)) return true;
      const re = names(c);
      const explained = runs.flatMap((r, j) => (r.changed.some((d) => d.path === c.path) && re.test(texts[j]) ? [j] : []));
      return explained.length === 0 || explained.includes(i);
    }),
  );
}
