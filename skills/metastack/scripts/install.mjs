#!/usr/bin/env node
// The metastack Installer: writes the metastack Managed Files into this
// repository, records them in the Manifest, and on an Update replaces them,
// but never overwrites a file someone edited. It holds no judgment: the same
// inputs always produce the same files. It never commits or stages, and never
// touches a path outside the repository.
//
//   node <skill folder>/scripts/install.mjs [--take <path>]... [--keep <path>]...
//
// Exit codes: 0 done, 1 error, 2 uncommitted changes, 3 edited files need a choice.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MANIFEST = ".metastack/manifest.json";
const DEFAULT_MODULES = ["core"];

/**
 * @typedef {{ kind: "managed", module: string, fingerprint: string } | { kind: "repo-owned", module: string }} Entry
 * @typedef {{ schema: 1, revision: string, modules: string[], files: Record<string, Entry>, [key: string]: unknown }} Manifest
 * @typedef {{ path: string, module: string, source: string }} Desired   one file a module ships
 * @typedef {"write" | "replace" | "unchanged" | "keep" | "left-alone" | "conflict"} Action
 * @typedef {Desired & { action: Action }} Step
 */

class Exit extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** @param {Buffer} bytes */
const fingerprint = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

/** @param {string[]} args @param {string} cwd */
function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.error) throw new Exit(1, `could not run git: ${r.error.message}`);
  return r;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {{ take: Set<string>, keep: Set<string> }} */
  const opts = { take: new Set(), keep: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if ((flag !== "--take" && flag !== "--keep") || !value) {
      throw new Exit(1, `usage: install.mjs [--take <path>]... [--keep <path>]...  (got ${JSON.stringify(flag)})`);
    }
    opts[flag === "--take" ? "take" : "keep"].add(path.posix.normalize(value.replaceAll("\\", "/")));
    i++;
  }
  for (const p of opts.take) {
    if (opts.keep.has(p)) throw new Exit(1, `${p} is named in both --take and --keep; choose one.`);
  }
  return opts;
}

/** Revisions in CHANGELOG order (newest first) and the text of each section. */
function readChangelog(/** @type {string} */ pkg) {
  const text = fs.readFileSync(path.join(pkg, "CHANGELOG.md"), "utf8");
  /** @type {{ revision: string, text: string }[]} */
  const sections = [];
  for (const part of text.split(/^(?=## )/m).slice(1)) {
    sections.push({ revision: part.slice(3, part.indexOf("\n")).trim(), text: part.trimEnd() });
  }
  if (sections.length === 0) throw new Exit(1, `${pkg}/CHANGELOG.md has no "## <revision>" heading.`);
  return sections;
}

/** @param {string} repo @returns {Manifest | null} */
function readManifest(repo) {
  const file = path.join(repo, MANIFEST);
  if (!fs.existsSync(file)) return null;
  let m;
  try {
    m = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Exit(1, `${MANIFEST} is not valid JSON: ${/** @type {Error} */ (e).message}`);
  }
  if (m?.schema !== 1) throw new Exit(1, `${MANIFEST} has schema ${JSON.stringify(m?.schema)}; this Installer reads schema 1.`);
  return m;
}

/** Dirty paths, minus the skills CLI's own install of this package. */
function dirtyPaths(/** @type {string} */ repo, /** @type {string} */ pkgName) {
  const r = git(["status", "--porcelain=v1", "-z", "--untracked-files=all"], repo);
  if (r.status !== 0) throw new Exit(1, `git status failed: ${r.stderr.trim()}`);
  const ownInstall = new RegExp(`(^|/)skills/${pkgName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/|$)`);
  const fields = r.stdout.split("\0");
  const dirty = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i];
    if (!entry) continue;
    const file = entry.slice(3);
    if (/^[RC]/.test(entry)) i++; // renames and copies carry the old path next
    if (file !== "skills-lock.json" && !ownInstall.test(file)) dirty.push(file);
  }
  return dirty;
}

/**
 * Refuses a destination that resolves, through a symlink anywhere on its path,
 * to a place outside the repository. Runs before the destination is read or written.
 * @param {string} repo realpath of the repository @param {string} rel posix path inside it
 */
function assertInside(repo, rel) {
  let p = path.join(repo, rel);
  for (;;) {
    try {
      fs.lstatSync(p);
      break;
    } catch {
      p = path.dirname(p);
    }
  }
  let real = null;
  try {
    real = fs.realpathSync(p);
  } catch {} // a broken symlink
  if (real !== repo && !real?.startsWith(repo + path.sep)) {
    throw new Exit(
      1,
      `${rel} resolves to ${real ?? "a broken symlink"}, outside the repository ${repo}.\n` +
        "metastack writes only inside the repository. Replace the symlink with a real folder or file, then run again.",
    );
  }
}

/** Every file the enabled modules ship, by repo path. */
function desiredFiles(/** @type {string} */ pkg, /** @type {string[]} */ modules) {
  /** @type {Map<string, Desired>} */
  const out = new Map();
  for (const module of modules) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(module)) {
      throw new Exit(1, `the Manifest enables module ${JSON.stringify(module)}, which isn't a plain module name.`);
    }
    const root = path.join(pkg, "modules", module, "files");
    if (!fs.existsSync(root)) throw new Exit(1, `the Manifest enables module "${module}", which this metastack revision doesn't ship.`);
    for (const rel of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
      const source = path.join(root, rel);
      if (!fs.statSync(source).isFile()) continue;
      const p = rel.split(path.sep).join("/");
      const other = out.get(p);
      if (other) throw new Exit(1, `modules "${other.module}" and "${module}" both ship ${p}.`);
      out.set(p, { path: p, module, source });
    }
  }
  return [...out.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * Decides every action before anything is written.
 * @param {string} repo @param {Desired[]} desired @param {Record<string, Entry>} recorded
 * @param {{ take: Set<string>, keep: Set<string> }} opts
 */
function plan(repo, desired, recorded, opts) {
  /** @type {Set<string>} */
  const resolved = new Set();
  /** @type {Step[]} */
  const steps = desired.map((d) => {
    const e = recorded[d.path];
    const disk = path.join(repo, d.path);
    if (e?.kind === "repo-owned") return { ...d, action: "left-alone" };
    if (!fs.existsSync(disk)) return { ...d, action: "write" };
    const current = fs.readFileSync(disk);
    if (current.equals(fs.readFileSync(d.source))) return { ...d, action: "unchanged" };
    if (e?.kind === "managed" && fingerprint(current) === e.fingerprint) return { ...d, action: "replace" };
    // Edited since recorded, or a file metastack never recorded.
    const choice = opts.take.has(d.path) ? "replace" : opts.keep.has(d.path) ? "keep" : "conflict";
    if (choice !== "conflict") resolved.add(d.path);
    return { ...d, action: choice };
  });
  for (const p of [...opts.take, ...opts.keep]) {
    if (!resolved.has(p)) throw new Exit(1, `${p} has no conflict to resolve, so --take/--keep doesn't apply to it. Check the path.`);
  }
  return steps;
}

/** @param {Manifest | null} old @param {string} revision @param {string[]} modules @param {Record<string, Entry>} files */
function serializeManifest(old, revision, modules, files) {
  const sorted = Object.fromEntries(Object.keys(files).sort().map((k) => [k, files[k]]));
  const { schema: _s, revision: _r, modules: _m, files: _f, ...rest } = old ?? {};
  return JSON.stringify({ schema: 1, revision, modules, files: sorted, ...rest }, null, 2) + "\n";
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  const top = git(["rev-parse", "--show-toplevel"], process.cwd());
  if (top.status !== 0) throw new Exit(1, "run the Installer from inside a git repository.");
  const repo = fs.realpathSync(top.stdout.trim());

  const pkg = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
  if (!pkg.startsWith(repo + path.sep)) {
    throw new Exit(
      1,
      `this copy of metastack is at ${pkg}, outside the repository ${repo}.\n` +
        "metastack never reads a global agent folder. Install it into this repository from its root with\n" +
        "  npx skills add NathanAB/metastack\n" +
        "(without -g), then run the Installer from that copy.",
    );
  }

  const changelog = readChangelog(pkg);
  const revision = changelog[0].revision;
  assertInside(repo, MANIFEST);
  const manifest = readManifest(repo);
  const applied = manifest?.revision;
  const appliedAt = changelog.findIndex((s) => s.revision === applied);
  if (manifest && appliedAt === -1) {
    throw new Exit(
      1,
      `this copy of metastack doesn't know revision ${applied}, which ${MANIFEST} records; ` +
        "update the metastack skill first: npx skills update metastack",
    );
  }

  const dirty = dirtyPaths(repo, path.basename(pkg));
  if (dirty.length > 0) {
    throw new Exit(
      2,
      "the repository has uncommitted changes:\n" +
        dirty.map((p) => `  ${p}\n`).join("") +
        "Commit or stash them first, so the metastack change lands as one commit you can review and revert.",
    );
  }

  if (manifest && applied !== revision) {
    console.log(`What changed since ${applied}:\n`);
    console.log(changelog.slice(0, appliedAt).map((s) => s.text).join("\n\n") + "\n");
  }

  const modules = manifest?.modules ?? DEFAULT_MODULES;
  const files = { ...(manifest?.files ?? {}) };
  const desired = desiredFiles(pkg, modules);
  for (const d of desired) assertInside(repo, d.path);
  const steps = plan(repo, desired, files, opts);

  const conflicts = steps.filter((s) => s.action === "conflict");
  if (conflicts.length > 0) {
    console.log(
      "Nothing was written. These files were edited since metastack recorded them, or metastack never recorded them.\n" +
        "Each diff goes from your file to metastack's version:\n",
    );
    for (const c of conflicts) {
      const source = path.relative(repo, c.source).split(path.sep).join("/");
      const d = git(["diff", "--no-index", "--no-color", "--no-ext-diff", "--", c.path, source], repo);
      console.log(d.stdout);
    }
    console.log("For each file, run the Installer again with one of:");
    for (const c of conflicts) {
      console.log(`  --take ${c.path}   take metastack's version`);
      console.log(`  --keep ${c.path}   keep yours; it becomes a Repo-owned File and later Updates leave it alone`);
    }
    return 3;
  }

  for (const s of steps) {
    if (s.action === "write" || s.action === "replace") {
      const dest = path.join(repo, s.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(s.source, dest);
    }
    if (s.action === "keep") files[s.path] = { kind: "repo-owned", module: s.module };
    else if (s.action !== "left-alone") {
      files[s.path] = { kind: "managed", module: s.module, fingerprint: fingerprint(fs.readFileSync(s.source)) };
    }
  }

  const manifestPath = path.join(repo, MANIFEST);
  const text = serializeManifest(manifest, revision, modules, files);
  if (!fs.existsSync(manifestPath) || fs.readFileSync(manifestPath, "utf8") !== text) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, text);
  }

  /** @type {Record<Action, string>} */
  const labels = {
    write: "written",
    replace: "replaced",
    unchanged: "unchanged",
    keep: "kept as Repo-owned",
    "left-alone": "left alone, Repo-owned",
    conflict: "conflict",
  };
  console.log(`metastack ${revision} applied.`);
  for (const s of steps) console.log(`  ${s.path}: ${labels[s.action]}`);
  return 0;
}

try {
  process.exitCode = main();
} catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`metastack: ${e.message}`);
  process.exitCode = e.code;
}
