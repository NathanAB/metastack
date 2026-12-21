// The checks an Update release check is judged by. Each is a pure function of
// the state run.mjs recorded, so the tests drive them with no network.
//
// There are two lists, one for each thing an Update can be:
//   CHECKS          a repository set up by 0.1.0, moved to this revision on a machine this revision set up
//   MACHINE_CHECKS  a machine an earlier revision set up, updated to this revision
//
// To add a check, add one entry to its list and record what it needs in its state.

/**
 * @typedef {{ pass: boolean, detail: string }} CheckResult
 * @typedef {{ [key: string]: unknown, source?: string, commit?: string, ref?: string }} LockEntry
 * @typedef {{ status: number | null, output: string }} Ran
 * @typedef {{
 *   revision: string | undefined, where: string, installed: string[],
 *   expected: { name: string, source: string, revision: string }[],
 *   lock: Record<string, LockEntry>,
 * }} Applied
 *   revision: the revision recorded in `where` (the repository's Manifest, or the machine's record);
 *   installed: the skills the machine records; expected: this revision's Catalog's choice; lock: the machine's record of each skill's source and commit.
 * @typedef {{
 *   from: { sha: string, revision: string },
 *   to: { revision: string },
 *   own: { before: Record<string, string>, after: Record<string, string | null>, named: string[] },
 *   managedEdit: { path: string, edited: string, after: string | null, output: string },
 *   maintainerSkill: {
 *     name: string, lockBefore: LockEntry | undefined, lockAfter: LockEntry | undefined,
 *     folderBefore: Record<string, string>, folderAfter: Record<string, string>,
 *   },
 *   gone: { files: string[], skills: string[], left: string[], locked: string[] },
 *   manifest: {
 *     schemaBefore: unknown, schemaAfter: unknown, recordsSkills: boolean,
 *     scripts: { name: string, path: string, runnable: boolean }[],
 *     checks: unknown,
 *   },
 *   proof: {
 *     check: string, says: string,
 *     before: Ran, violating: Ran & { committed: boolean }, control: Ran,
 *     hooksPath: string, machineHooks: string, ownHooksPath: string, oldHook: boolean,
 *   },
 *   applied: Applied,
 *   git: { headBefore: string, headAfter: string, staged: string[], changed: string[], owned: string[] },
 * }} UpdateState
 *   own: every file that was not Metastack's before the move, by fingerprint before and after (null: missing);
 *     named: the ones the Manifest of 0.1.0 recorded as the repository's own.
 *   managedEdit: the file Metastack wrote that the maintainer edited; output: what the install script printed.
 *   gone: the files Metastack wrote and nobody edited, and the skill folders and links it installed; left: those
 *     still there after the move, but for .githooks/pre-commit once it only hands over; locked: its skills still listed in the repository's skills-lock.json.
 *   manifest.scripts: each executable 0.1.0's hook ran from .githooks/pre-commit.d/, in the order it ran them;
 *     runnable: still there and executable after the move. checks: the new Manifest's `checks`.
 *   proof: commits tried with a file the check named `check` refuses (its script says `says`): `before` under
 *     0.1.0's own hook, `violating` and `control` (the same commit without that file) after the move.
 *     hooksPath: the hooks folder git uses in the repository after the move; machineHooks: the machine's;
 *     ownHooksPath: the repository's own core.hooksPath setting; oldHook: .githooks/pre-commit is still 0.1.0's
 *     hook, and not the file that hands a commit to the machine's hooks.
 *   git.changed: every path the move left changed against HEAD, staged or not, tracked or not.
 *   git.owned: the paths the move may change, a trailing "/" for a folder.
 * @typedef {{
 *   from: { sha: string, revision: string },
 *   to: { revision: string },
 *   applied: Applied & { moved: number },
 *   guide: { want: string, file: string | null, wantBlock: string, blocks: { file: string, text: string | null }[] },
 *   hooks: { folder: string, names: string[], stale: string[], hooksPath: string },
 *   ownLines: { file: string, lines: string, before: string, after: string | null },
 * }} MachineState
 *   applied.moved: how many skills this revision's Catalog pins at another commit than the earlier one did.
 *   guide.want: the workflow guide this revision writes for the machine's choices; file: the machine's guide file;
 *     wantBlock: the lines this revision puts between the markers; blocks: each instruction file's lines between them.
 *   hooks.stale: each hook that is missing, not executable, or not what this revision writes; hooksPath: git's machine-wide setting.
 *   ownLines: the maintainer's own lines in an instruction file, outside the markers: the whole file before the update and after.
 * @typedef {{ id: string, describe: string, run: (state: UpdateState) => CheckResult }} Check
 * @typedef {{ id: string, describe: string, run: (state: MachineState) => CheckResult }} MachineCheck
 */

const pass = (/** @type {string} */ detail) => ({ pass: true, detail });
const fail = (/** @type {string} */ detail) => ({ pass: false, detail });
const pinOf = (/** @type {LockEntry | undefined} */ e) => e?.commit ?? e?.ref;
const lower = (/** @type {unknown} */ v) => (typeof v === "string" ? v.toLowerCase() : v);
const escapeRe = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Same keys, same values, at any depth. @param {unknown} a @param {unknown} b @returns {boolean} */
function same(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const [ka, kb] = [Object.keys(a).sort(), Object.keys(b).sort()];
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same(/** @type {any} */ (a)[k], /** @type {any} */ (b)[k]));
}

/**
 * The revision is this one, and the machine's skills are this revision's Catalog's choice at its pins.
 * @param {{ revision: string }} to @param {Applied} a @returns {CheckResult}
 */
function applied(to, a) {
  if (a.revision !== to.revision) return fail(`${a.where} records ${a.revision ?? "no revision"}, not ${to.revision}`);
  const want = a.expected.map((e) => e.name).sort();
  const got = [...a.installed].sort();
  const missing = want.filter((n) => !got.includes(n));
  const extra = got.filter((n) => !want.includes(n));
  if (missing.length > 0 || extra.length > 0) {
    return fail(`the machine's skills differ from the Catalog's choice: missing ${missing.join(", ") || "none"}; extra ${extra.join(", ") || "none"}`);
  }
  const off = a.expected.filter((e) => pinOf(a.lock[e.name]) !== e.revision || lower(a.lock[e.name]?.source) !== lower(e.source));
  if (off.length > 0) {
    return fail(`off their pins on the machine: ${off.map((e) => `${e.name} (${a.lock[e.name]?.source ?? "missing"}#${pinOf(a.lock[e.name])?.slice(0, 7) ?? "none"}, want ${e.source}#${e.revision.slice(0, 7)})`).join(", ")}`);
  }
  return pass(`revision ${to.revision} in ${a.where}; ${want.length} skills on the machine at their pins`);
}

/** @type {Check[]} */
export const CHECKS = [
  {
    id: "repo-owned-unchanged",
    describe: "Every file that was the maintainer's own before the move is byte-identical after it, the Repo-owned Files 0.1.0 recorded among them",
    run: ({ own }) => {
      const files = Object.keys(own.before);
      const unseen = own.named.filter((f) => !(f in own.before));
      if (own.named.length === 0 || unseen.length > 0) {
        return fail(own.named.length === 0 ? "the Manifest of 0.1.0 recorded no Repo-owned File, so nothing was compared" : `recorded as the repository's own but never compared: ${unseen.join(", ")}`);
      }
      const changed = files.filter((f) => own.before[f] !== own.after[f]);
      if (changed.length > 0) return fail(`changed by the move: ${changed.map((f) => `${f}${own.after[f] == null ? " (missing)" : ""}`).join(", ")}`);
      return pass(`${files.length} files unchanged, the ${own.named.length} that 0.1.0 recorded as the repository's own among them`);
    },
  },
  {
    id: "edited-managed-kept",
    describe: "A file Metastack wrote that the maintainer edited is kept with its edit, and the install script names it",
    run: ({ managedEdit: m }) => {
      if (m.after === null) return fail(`the move deleted ${m.path}, which the maintainer had edited`);
      if (m.after !== m.edited) return fail(`the move overwrote the maintainer's edit to ${m.path}`);
      const named = m.output.split("\n").some((line) => new RegExp(`^\\s*${escapeRe(m.path)}:`).test(line) && !/\bremoved\b/.test(line));
      if (!named) return fail(`the install script kept ${m.path} without naming it, so nobody knows it is left to clear`);
      return pass(`${m.path} kept with its edit, and named as a file that stays`);
    },
  },
  {
    id: "maintainer-skill-survives",
    describe: "A skill the maintainer installed in the repository keeps its folders and its skills-lock.json entry",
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
    id: "copies-gone",
    describe: "What 0.1.0 copied into the repository is gone: the files Metastack wrote that nobody edited, its copy of Metastack, and every skill it installed, with its links and its skills-lock.json lines. Its hook may stay as the file that hands a commit to the machine's hooks",
    run: ({ gone }) => {
      if (gone.files.length === 0 || gone.skills.length === 0) return fail(`0.1.0 left ${gone.files.length} files and ${gone.skills.length} skill folders of Metastack's, so nothing was compared`);
      if (gone.left.length > 0) return fail(`still in the repository: ${gone.left.slice(0, 12).join(", ")}${gone.left.length > 12 ? `, and ${gone.left.length - 12} more` : ""}`);
      if (gone.locked.length > 0) return fail(`still listed in skills-lock.json: ${gone.locked.slice(0, 12).join(", ")}`);
      return pass(`${gone.files.length} files and ${gone.skills.length} skill folders and links removed, and none left in skills-lock.json`);
    },
  },
  {
    id: "checks-carried",
    describe: "The Manifest is schema 2 with no skills in it, and every check 0.1.0's hook ran from .githooks/pre-commit.d/ is a pre-commit check in it, in order, with its script still runnable",
    run: ({ manifest: m }) => {
      if (m.schemaBefore !== 1) return fail(`the repository started on schema ${JSON.stringify(m.schemaBefore)}, not the schema 1 of 0.1.0`);
      if (m.schemaAfter !== 2) return fail(`the Manifest is schema ${JSON.stringify(m.schemaAfter)} after the move, not 2`);
      if (m.recordsSkills) return fail("the Manifest still records skills, which belong to the machine");
      if (m.scripts.length === 0) return fail("0.1.0 left no check in .githooks/pre-commit.d/, so nothing was carried");
      const want = m.scripts.map((s) => ({ name: s.name, run: s.path }));
      const list = /** @type {any} */ (m.checks)?.["pre-commit"];
      const got = Array.isArray(list) ? list.map((c) => ({ name: c?.name, run: c?.run })) : null;
      if (!same(got, want)) return fail(`the Manifest's pre-commit checks are ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      const lost = m.scripts.filter((s) => !s.runnable).map((s) => s.path);
      if (lost.length > 0) return fail(`a carried check's script is gone or no longer executable: ${lost.join(", ")}`);
      return pass(`schema 2; ${want.length} checks carried in order: ${want.map((c) => c.name).join(", ")}`);
    },
  },
  {
    id: "carried-check-refuses",
    describe: "A commit a carried check forbids is still refused, by that check, through the machine's hooks: 0.1.0's own hook is gone, or only hands over, and git runs the machine's hook folder",
    run: ({ proof: p }) => {
      const refusedBy = (/** @type {Ran} */ r) => r.status !== 0 && r.output.includes(p.says) && new RegExp(`refused by the ${escapeRe(p.check)} check`).test(r.output);
      if (!refusedBy(p.before)) return fail(`under 0.1.0's own hook the ${p.check} check did not refuse the commit, so there was nothing to carry (exit ${p.before.status}): ${p.before.output.trim().slice(0, 200)}`);
      if (p.oldHook) return fail(".githooks/pre-commit is still 0.1.0's hook, so the refusal could be its own");
      if (p.ownHooksPath !== "") return fail(`the repository's own core.hooksPath is still ${p.ownHooksPath}`);
      if (p.hooksPath !== p.machineHooks) return fail(`git runs the hooks in ${p.hooksPath || "its default folder"}, not the machine's ${p.machineHooks}`);
      if (p.violating.committed || p.violating.status === 0) return fail(`after the move, the commit the ${p.check} check forbids went through`);
      if (!refusedBy(p.violating)) return fail(`after the move the commit was refused, but not by the ${p.check} check saying "${p.says}" (exit ${p.violating.status}): ${p.violating.output.trim().slice(0, 200)}`);
      const other = p.control.output.match(/refused by the (\S+) check/)?.[1];
      if (p.control.status !== 0 && (other === undefined || other === p.check || p.control.output.includes(p.says))) {
        return fail(`without the forbidden file the commit was still stopped, and not by another check (exit ${p.control.status}): ${p.control.output.trim().slice(0, 200)}`);
      }
      const then = p.control.status === 0 ? "went through" : `passed it and reached the ${other} check, which refused it for its own reason`;
      return pass(`refused by ${p.check} through ${p.machineHooks}; the same commit without the forbidden file ${then}`);
    },
  },
  {
    id: "applied-new-revision",
    describe: "The Manifest records the new revision, and the machine's skills are the new Catalog's choice at its pins",
    run: (state) => applied(state.to, state.applied),
  },
  {
    id: "one-change",
    describe: "The install script left no commit and nothing staged; the working tree's change is the whole move",
    run: ({ git }) => {
      if (git.headAfter !== git.headBefore) return fail(`the move made a commit: HEAD moved from ${git.headBefore.slice(0, 7)} to ${git.headAfter.slice(0, 7)}`);
      if (git.staged.length > 0) return fail(`the move left staged changes: ${git.staged.slice(0, 12).join(", ")}`);
      if (git.changed.length === 0) return fail("the move changed nothing in the working tree");
      return pass(`${git.changed.length} paths changed, none staged, no commit`);
    },
  },
  {
    id: "only-metastack-paths",
    describe: "Every path the move changed was Metastack's: the Manifest, a file it wrote, skills-lock.json, or one of the skills it installed",
    run: ({ git }) => {
      const owns = (/** @type {string} */ p) => git.owned.some((o) => (o.endsWith("/") ? p.startsWith(o) : p === o));
      const others = git.changed.filter((p) => !owns(p));
      if (others.length > 0) return fail(`the move changed paths that were not Metastack's: ${others.slice(0, 12).join(", ")}`);
      return pass(`all ${git.changed.length} changed paths were Metastack's`);
    },
  },
];

/** @type {MachineCheck[]} */
export const MACHINE_CHECKS = [
  {
    id: "applied-new-revision",
    describe: "The machine records the new revision, and its skills are the new Catalog's choice at its pins",
    run: (state) => {
      const r = applied(state.to, state.applied);
      return r.pass ? pass(`${r.detail}; ${state.applied.moved} moved to a new pin`) : r;
    },
  },
  {
    id: "guide-replaced",
    describe: "The machine's workflow guide, and the lines between the markers in each coding agent's instruction file, are the ones this revision writes",
    run: ({ guide: g }) => {
      if (g.file !== g.want) return fail(g.file === null ? "the machine's workflow guide is missing" : "the machine's workflow guide is not the one this revision writes");
      if (g.blocks.length === 0) return fail("no coding agent's instruction file carries the guide, so nothing was compared");
      const off = g.blocks.filter((b) => b.text !== g.wantBlock).map((b) => `${b.file}${b.text === null ? " (no markers)" : ""}`);
      if (off.length > 0) return fail(`the guide between the markers is not this revision's in: ${off.join(", ")}`);
      return pass(`the guide file and ${g.blocks.length} instruction file${g.blocks.length === 1 ? "" : "s"} carry this revision's guide`);
    },
  },
  {
    id: "hooks-replaced",
    describe: "Every hook in the machine's hook folder is the one this revision writes, and git's machine-wide core.hooksPath names that folder",
    run: ({ hooks: h }) => {
      if (h.names.length === 0) return fail("this revision names no hooks, so nothing was compared");
      if (h.stale.length > 0) return fail(`missing, not executable, or not this revision's: ${h.stale.join(", ")}`);
      if (h.hooksPath !== h.folder) return fail(`git's machine-wide core.hooksPath is ${h.hooksPath || "not set"}, not ${h.folder}`);
      return pass(`${h.names.length} hooks in ${h.folder}, which git runs for every repository`);
    },
  },
  {
    id: "own-lines-kept",
    describe: "The maintainer's own lines in a coding agent's instruction file, outside the markers, are untouched",
    run: ({ ownLines: o }) => {
      if (!o.before.includes(o.lines)) return fail(`the maintainer's lines were never in ${o.file}, so nothing was compared`);
      if (o.after === null) return fail(`${o.file} is gone`);
      if (!o.after.includes(o.lines)) return fail(`the update removed or changed the maintainer's own lines in ${o.file}`);
      return pass(`the maintainer's own lines in ${o.file} are untouched`);
    },
  },
];

/**
 * The line a release records once every check passed.
 * @param {{ sha: string, revision: string }} from @param {string[]} ids @param {string} content the skill content the run updated to
 */
export const releaseLine = (from, ids, content) =>
  `- Update check: from ${from.sha.slice(0, 7)} (${from.revision}) to this revision, every check passed; checks: ${ids.join(", ")}; skill content ${content}.`;
