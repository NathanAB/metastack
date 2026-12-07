// The checks an Update release check is judged by. Each is a pure function of
// the state run.mjs recorded, so the tests drive them with no network.
//
// To add a check, add one entry to CHECKS and record what it needs in UpdateState.

/**
 * @typedef {{ pass: boolean, detail: string }} CheckResult
 * @typedef {{ [key: string]: unknown, source?: string, commit?: string, ref?: string }} LockEntry
 * @typedef {{
 *   from: { sha: string, revision: string },
 *   to: { revision: string },
 *   repoOwned: { before: Record<string, string | null>, after: Record<string, string | null> },
 *   managedEdit: {
 *     path: string, edited: string, after: string | null,
 *     stop: { status: number | null, output: string },
 *     changedByStop: string[],
 *     entryAfter: { kind: string, [key: string]: unknown } | undefined,
 *   },
 *   maintainerSkill: {
 *     name: string, lockBefore: LockEntry | undefined, lockAfter: LockEntry | undefined,
 *     folderBefore: Record<string, string>, folderAfter: Record<string, string>,
 *   },
 *   applied: {
 *     manifestRevision: string | undefined, installed: string[],
 *     expected: { name: string, source: string, revision: string }[],
 *     lock: Record<string, LockEntry>,
 *   },
 *   git: { headBefore: string, headAfter: string, staged: string[], changed: string[], owned: string[] },
 * }} UpdateState
 *   repoOwned: each Repo-owned File the Manifest recorded before the Update, by its fingerprint before and after (null: missing).
 *   managedEdit: the Managed File the maintainer edited; stop is the first Installer run with no choice, and
 *   changedByStop every path that run changed; entryAfter the file's Manifest entry once the Update is done.
 *   git.changed: every path the Update left changed against HEAD, staged or not, tracked or not.
 *   git.owned: the paths Metastack may change, a trailing "/" for a folder.
 * @typedef {{ id: string, describe: string, run: (state: UpdateState) => CheckResult }} Check
 */

const pass = (/** @type {string} */ detail) => ({ pass: true, detail });
const fail = (/** @type {string} */ detail) => ({ pass: false, detail });
const pinOf = (/** @type {LockEntry | undefined} */ e) => e?.commit ?? e?.ref;
const lower = (/** @type {unknown} */ v) => (typeof v === "string" ? v.toLowerCase() : v);

/** Same keys, same values, at any depth. @param {unknown} a @param {unknown} b @returns {boolean} */
function same(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const [ka, kb] = [Object.keys(a).sort(), Object.keys(b).sort()];
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same(/** @type {any} */ (a)[k], /** @type {any} */ (b)[k]));
}

/** @type {Check[]} */
export const CHECKS = [
  {
    id: "repo-owned-unchanged",
    describe: "Every Repo-owned File is byte-identical before and after the Update",
    run: ({ repoOwned }) => {
      const files = Object.keys(repoOwned.before);
      if (files.length === 0) return fail("the Manifest recorded no Repo-owned File before the Update, so nothing was compared");
      const changed = files.filter((f) => repoOwned.before[f] !== repoOwned.after[f]);
      if (changed.length > 0) {
        return fail(`changed by the Update: ${changed.map((f) => `${f}${repoOwned.after[f] === null ? " (missing)" : ""}`).join(", ")}`);
      }
      return pass(`${files.length} unchanged: ${files.join(", ")}`);
    },
  },
  {
    id: "edited-managed-kept",
    describe: "The Installer stops on the edited Managed File before writing anything, and the edit is never overwritten",
    run: ({ managedEdit: m }) => {
      if (m.stop.status !== 3) return fail(`the first Installer run should exit 3 on the edited ${m.path}; it exited ${m.stop.status}`);
      if (!m.stop.output.includes(m.path)) return fail(`the Installer exited 3 without naming ${m.path}`);
      if (m.changedByStop.length > 0) return fail(`the Installer changed files before stopping: ${m.changedByStop.join(", ")}`);
      if (m.after !== m.edited) return fail(`the Update overwrote the maintainer's edit to ${m.path}`);
      if (m.entryAfter?.kind !== "repo-owned") {
        return fail(`after --keep, the Manifest records ${m.path} as ${m.entryAfter?.kind ?? "nothing"}, not Repo-owned`);
      }
      return pass(`exit 3 naming ${m.path} with nothing written; the edit stayed and the file is now Repo-owned`);
    },
  },
  {
    id: "maintainer-skill-survives",
    describe: "A skill the maintainer installed keeps its folders and its skills-lock.json entry",
    run: ({ maintainerSkill: s }) => {
      if (!s.lockBefore || Object.keys(s.folderBefore).length === 0) return fail(`${s.name} was never installed, so nothing was compared`);
      if (!same(s.lockBefore, s.lockAfter)) {
        return fail(`its skills-lock.json entry changed: ${JSON.stringify(s.lockBefore)} became ${JSON.stringify(s.lockAfter ?? null)}`);
      }
      const files = [...new Set([...Object.keys(s.folderBefore), ...Object.keys(s.folderAfter)])].sort();
      const changed = files.filter((f) => s.folderBefore[f] !== s.folderAfter[f]);
      if (changed.length > 0) return fail(`${s.name}'s files changed: ${changed.join(", ")}`);
      return pass(`${s.name}: ${files.length} files and its lock entry unchanged`);
    },
  },
  {
    id: "applied-new-revision",
    describe: "The Manifest records the new revision, and Metastack's skills are the new Catalog's selection at its pins",
    run: ({ to, applied: a }) => {
      if (a.manifestRevision !== to.revision) return fail(`the Manifest records ${a.manifestRevision ?? "no revision"}, not ${to.revision}`);
      const want = a.expected.map((e) => e.name).sort();
      const got = [...a.installed].sort();
      const missing = want.filter((n) => !got.includes(n));
      const extra = got.filter((n) => !want.includes(n));
      if (missing.length > 0 || extra.length > 0) {
        return fail(`the Manifest's installed skills differ from the Catalog's selection: missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"}`);
      }
      const off = a.expected.filter((e) => pinOf(a.lock[e.name]) !== e.revision || lower(a.lock[e.name]?.source) !== lower(e.source));
      if (off.length > 0) {
        return fail(`off their pins in skills-lock.json: ${off.map((e) => `${e.name} (${a.lock[e.name]?.source ?? "missing"}#${pinOf(a.lock[e.name])?.slice(0, 7) ?? "none"}, want ${e.source}#${e.revision.slice(0, 7)})`).join(", ")}`);
      }
      return pass(`revision ${to.revision}; ${want.length} skills at their pins`);
    },
  },
  {
    id: "one-change",
    describe: "The tools left no commit and nothing staged; the working tree's change is the whole Update",
    run: ({ git }) => {
      if (git.headAfter !== git.headBefore) return fail(`the Update made a commit: HEAD moved from ${git.headBefore.slice(0, 7)} to ${git.headAfter.slice(0, 7)}`);
      if (git.staged.length > 0) return fail(`the Update left staged changes: ${git.staged.join(", ")}`);
      if (git.changed.length === 0) return fail("the Update changed nothing in the working tree");
      return pass(`${git.changed.length} paths changed, none staged, no commit`);
    },
  },
  {
    id: "only-metastack-paths",
    describe: "Every path the Update changed is one Metastack owns: a Managed File, the Manifest, skills-lock.json or one of its skills",
    run: ({ git }) => {
      const owns = (/** @type {string} */ p) => git.owned.some((o) => (o.endsWith("/") ? p.startsWith(o) : p === o));
      const others = git.changed.filter((p) => !owns(p));
      if (others.length > 0) return fail(`the Update changed paths Metastack doesn't own: ${others.join(", ")}`);
      return pass(`all ${git.changed.length} changed paths are Metastack's`);
    },
  },
];

/**
 * The line a release records once every check passed.
 * @param {{ sha: string, revision: string }} from @param {string[]} ids @param {string} content the skill content the run updated to
 */
export const releaseLine = (from, ids, content) =>
  `- Update check: from ${from.sha.slice(0, 7)} (${from.revision}) to this revision, every check passed; checks: ${ids.join(", ")}; skill content ${content}.`;
