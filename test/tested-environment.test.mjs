// test/fixtures/tested-environment was made with `bunx shadcn@4.24.1 init -t vite -b radix -p nova`.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { canonicalPlanted, cloneTestedRepo, fixWords, prepareTestedBase, runAsync, testedEnv } from "./tested-setup.mjs";

const on = process.env.METASTACK_TESTED_ENV === "1";
const CONCURRENCY = Math.max(2, Math.min(4, os.availableParallelism()));

/** Limits concurrent `bun run check` / `git commit` runs so tests don't oversubscribe CPU. */
function semaphore(/** @type {number} */ max) {
  let active = 0;
  /** @type {(() => void)[]} */
  const queue = [];
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  return async (fn) => {
    if (active >= max) await new Promise((resolve) => queue.push(/** @type {() => void} */ (resolve)));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

describe("Tested Environment: commit gate, quality gate and Closed Design System", { skip: !on && "set METASTACK_TESTED_ENV=1 to run", timeout: 600_000 }, () => {
  /** @type {Awaited<ReturnType<typeof prepareTestedBase>>} */ let base;
  const planted = canonicalPlanted();
  const limit = semaphore(CONCURRENCY);

  before(async () => {
    base = await prepareTestedBase();
  });

  after(() => base?.cleanup());

  // Fast and timing-sensitive checks run before the parallel heavy checks so CPU load never inflates commit time.
  test("git runs the machine's hooks: the repository holds no hook, and its own git settings name no hooks folder", async () => {
    const env = testedEnv(base.root);
    const git = (/** @type {string[]} */ args) => runAsync("git", args, { cwd: base.repo, env });
    assert.equal((await git(["config", "--local", "--get", "core.hooksPath"])).status, 1, "bun install set no hooks folder");
    assert.equal((await git(["config", "--get", "core.hooksPath"])).stdout.trim(), path.join(base.root, "home", ".metastack", "hooks"));
    const tracked = (await git(["ls-files", "-s"])).stdout;
    assert.doesNotMatch(tracked, /^120000 /m);
    assert.doesNotMatch(tracked, /\t\.githooks\//);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(base.repo, ".metastack/manifest.json"), "utf8")).checks), ["pre-commit"]);
  });

  test("CI runs the same command", () => {
    assert.match(fs.readFileSync(path.join(base.repo, ".github/workflows/quality-gate.yml"), "utf8"), /^\s*- run: bun run check$/m);
  });

  test("a commit touching only files the gate passes goes through", async (t) => {
    const r = await cloneTestedRepo(base, t);
    const before = await r.head();
    r.write("public/notes.txt", "notes\n");
    await r.ok("git", ["add", "public/notes.txt"]);
    const started = performance.now();
    await r.ok("git", ["commit", "-q", "-m", "notes"]);
    const ms = performance.now() - started;
    assert.notEqual(await r.head(), before);
    assert.ok(ms < 5000, `the commit took ${Math.round(ms)} ms`);
  });

  describe("gates and baselines", { concurrency: CONCURRENCY }, () => {
    test("the commit gate refuses a badly formatted or lint-failing staged file, naming the fix", async (t) => {
      const fix = fixWords("commit-gate");
      const [format, lint] = await Promise.all([
        limit(async () => {
          const r = await cloneTestedRepo(base, t);
          return r.plantAndCommit("src/planted-format.ts", "export const planted   =  1;\n");
        }),
        limit(async () => {
          const r = await cloneTestedRepo(base, t);
          return r.plantAndCommit("src/planted-lint.ts", "export function planted() {\n  debugger\n}\n");
        }),
      ]);
      assert.notEqual(format.status, 0, format.output);
      assert.equal(format.committed, false);
      assert.match(format.output, /Run Prettier with --write to fix/);
      assert.match(format.output, /commit refused by the commit-gate check/);
      assert.ok(format.output.includes(fix.format), format.output);

      assert.notEqual(lint.status, 0, lint.output);
      assert.equal(lint.committed, false);
      assert.match(lint.output, /no-debugger/);
      assert.ok(lint.output.includes(fix.lint), lint.output);
    });

    test("the quality gate refuses each kind of planted violation", async (t) => {
      const fix = fixWords("quality-gate");
      const cases = planted["quality-gate"];
      assert.deepEqual(Object.keys(fix).sort(), cases.map((c) => c.kind).sort());
      const results = await Promise.all(
        cases.map((c) =>
          limit(async () => {
            const r = await cloneTestedRepo(base, t);
            const res = await r.plantAndCheck(c.file, c.planted);
            return { c, res, r };
          }),
        ),
      );
      for (const { c, res } of results) {
        assert.notEqual(res.status, 0, `${c.kind} got through:\n${res.output}`);
        assert.ok(res.output.includes(fix[c.kind]), `${c.kind}: ${fix[c.kind]}\n${res.output}`);
      }
      await limit(() => results[0].r.ok("bun", ["run", "check"]));
    });

    test("the Closed Design System refuses each planted violation in the quality gate, naming the token or component to use", async (t) => {
      const fix = fixWords("design-system");
      const component = (/** @type {string} */ name, /** @type {string} */ body) => `export function ${name}() {\n  return ${body}\n}\n`;
      const cases = planted["design-system"];
      assert.deepEqual(Object.keys(fix).sort(), cases.map((c) => c.kind).sort());

      const extra = /** @type {[string, RegExp][]} */ ([
        [component("PlantedHex", '<p className="bg-[#ff0000] hover:text-blue-600/50">Saved</p>'), /Hardcoded color: [^\n]*bg-primary[\s\S]*Hardcoded color: [^\n]*text-primary/],
        ['export const plantedColor = "#ff0000"\n', /Hardcoded color: use a theme token/],
        ["export const plantedColor = `oklch(0.5 0.2 30)`\n", /Hardcoded color: use a theme token/],
        [component("Button", "null"), /Button already exists: import it from "@\/components\/ui\/button"/],
        ...["!text-red-500", "text-red-500!", "text-red-500/[0.3]", "hover:!bg-blue-600/50"].map((cls) => [component("PlantedV4", `<p className="${cls}">Saved</p>`), /Hardcoded color: use a theme token/]),
        ...["bg-(--my-color)", "w-(--w)", "text-primary/[0.3]", "!w-[3px]"].map((cls) => [component("PlantedV4", `<p className="${cls}">Saved</p>`), /Arbitrary value: use a step of the theme's scale/]),
        ['import { createElement } from "react"\n\nexport const planted = createElement("p", { style: { padding: 4 } })\n', /Inline style: style it with className/],
        [component("PlantedSpread", "<p {...{ style: { padding: 4 } }}>Saved</p>"), /Inline style: style it with className/],
      ]);

      const [canonicalResults, batch] = await Promise.all([
        Promise.all(
          cases.map((c) =>
            limit(async () => {
              const r = await cloneTestedRepo(base, t);
              const res = await r.plantAndCheck(c.file, c.planted);
              return { c, res };
            }),
          ),
        ),
        limit(async () => {
          const r = await cloneTestedRepo(base, t);
          const files = extra.map(([text], i) => {
            const rel = `src/planted-more-${i}.tsx`;
            r.write(rel, text);
            return rel;
          });
          const res = await r.run("bun", ["run", "check"]);
          for (const rel of files) fs.rmSync(path.join(r.repo, rel));
          await r.ok("bun", ["run", "check"]);
          return { files, res };
        }),
      ]);

      for (const { c, res } of canonicalResults) {
        assert.notEqual(res.status, 0, `${c.kind} got through:\n${res.output}`);
        assert.ok(res.output.includes(fix[c.kind]), `${c.kind}: ${fix[c.kind]}\n${res.output}`);
      }

      assert.notEqual(batch.res.status, 0, batch.res.output);
      /** @type {Map<string, string[]>} */
      const sections = new Map();
      /** @type {string | null} */
      let current = null;
      for (const line of batch.res.output.split("\n")) {
        const m = line.match(/(src[\\/]planted-more-\d+\.tsx)$/);
        if (m) {
          current = m[1].replaceAll("\\", "/");
          sections.set(current, []);
        } else if (current) {
          if (line.trim() === "") current = null;
          else sections.get(current)?.push(line);
        }
      }
      for (const [i, [text, words]] of extra.entries()) {
        const rel = batch.files[i];
        const section = sections.get(rel)?.join("\n") ?? "";
        assert.match(section, words, `got through:\n${text}\n${batch.res.output}`);
      }
    });

    test("with a lint baseline, old violations pass and a new one of the same kind fails", async (t) =>
      limit(async () => {
        const r = await cloneTestedRepo(base, t);
        const appTsx = r.read("src/App.tsx");
        const withOld = appTsx.replace("export function App() {\n", "export function App() {\n  debugger\n");
        assert.notEqual(withOld, appTsx);
        r.write("src/App.tsx", withOld);
        await r.ok("git", ["commit", "-q", "--no-verify", "-am", "legacy"]);
        assert.notEqual((await r.run("bun", ["run", "check"])).status, 0);

        await r.ok("bunx", ["eslint", ".", "--suppress-all"]);
        await r.ok("git", ["add", "eslint-suppressions.json"]);
        await r.ok("git", ["commit", "-q", "-m", "baseline"]);
        await r.ok("bun", ["run", "check"]);

        r.write("src/App.tsx", withOld.replace("  debugger\n", "  debugger\n  debugger\n"));
        const check = await r.run("bun", ["run", "check"]);
        assert.notEqual(check.status, 0, check.output);
        await r.ok("git", ["add", "src/App.tsx"]);
        const before = await r.head();
        const commit = await r.run("git", ["commit", "-m", "new violation"]);
        assert.notEqual(commit.status, 0, commit.output);
        assert.equal(await r.head(), before);
        await r.ok("git", ["checkout", "-q", "HEAD", "--", "src/App.tsx"]);
      }),
    );

    test("with a design-system baseline, the existing screen passes and a new violation in a new or changed file fails", async (t) =>
      limit(async () => {
        const r = await cloneTestedRepo(base, t);
        const appTsx = r.read("src/App.tsx");
        const edited = appTsx.replace('<h1 className="font-medium">', '<h1 className="font-medium text-red-500" style={{ padding: 4 }}>');
        assert.notEqual(edited, appTsx, "the template's App.tsx changed shape");
        r.write("src/App.tsx", edited);
        await r.ok("bunx", ["prettier", "--write", "src/App.tsx"]);
        const legacy = r.read("src/App.tsx");
        assert.ok(legacy.includes("<p>You may"), legacy);
        await r.ok("git", ["commit", "-q", "--no-verify", "-am", "legacy screen"]);
        assert.notEqual((await r.run("bun", ["run", "check"])).status, 0);
        await r.ok("bunx", ["eslint", ".", "--suppress-all"]);
        await r.ok("git", ["add", "eslint-suppressions.json"]);
        await r.ok("git", ["commit", "-q", "-m", "design-system baseline"]);
        await r.ok("bun", ["run", "check"]);

        r.write("src/App.tsx", legacy.replace("<p>You may", '<p className="text-blue-500">You may'));
        const changed = await r.run("bun", ["run", "check"]);
        assert.notEqual(changed.status, 0, changed.output);
        assert.match(changed.output, /Hardcoded color: use a theme token/);
        await r.ok("git", ["checkout", "-q", "HEAD", "--", "src/App.tsx"]);

        r.write("src/screen.tsx", 'export function Screen() {\n  return <p className="text-red-500">New</p>\n}\n');
        const added = await r.run("bun", ["run", "check"]);
        fs.rmSync(path.join(r.repo, "src/screen.tsx"));
        assert.notEqual(added.status, 0, added.output);
        assert.match(added.output, /src\/screen\.tsx[\s\S]*Hardcoded color: use a theme token/);
        await r.ok("bun", ["run", "check"]);
      }),
    );
  });
});
