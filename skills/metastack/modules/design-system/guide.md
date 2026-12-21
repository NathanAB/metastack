# Closed Design System

**Principle.** The UI takes every color, spacing step, radius and font from one token source, and every control from a folder of shared components. Outside those two places there is no styling escape hatch: no hardcoded color, no inline style, no arbitrary value, no one-off copy of a component. A fast check in the quality gate refuses each one, and its message names the token or component to use instead. When nothing fits, the fix is a new token or a component variant, made once in the system and used everywhere.

**When it is offered.** Only when a package has a UI (`requires: ["ui"]`), and then on by default. In a monorepo, set it up in each package with a UI and nowhere else: the check's file globs name those packages only. Declined, nothing of it is written. Turned off later, the Installer names its leftovers: the check's config, the lines that load it, and the dev dependency it added.

**What it is made of.**

- The token source and the component folder the repository already has. Name both in `AGENTS.md`.
- The fitted check: lint rules the quality gate's linter runs. A Repo-owned File; the starter is `modules/design-system/repo-owned/eslint.design-system.js`, and the `package.json` lines are in `modules/design-system/package-fragment.json`.
- A section of the machine's workflow guide, which the Machine Setup writes and no repository holds. It applies wherever a Manifest lists `design-system`, says the Closed Design System wins over any design skill's own taste, and sends the reader to the repository's `AGENTS.md` for the token source, the components and the visual-restraint rules. Nothing of it is written here.
- The optional visual-restraint rules (each fact shown once, no decorative chrome). They are judgment calls, so no check enforces them; they take the `visual-restraint` choice's default, off, unless the maintainer asks for them. `AGENTS.md` says whether they are on, and states them when they are: [bootstrap.md](../../references/bootstrap.md) step 4.

The check runs inside the quality gate's command, so the Guardrail's command is that same command, `bun run check` on the Tested Environment: pass it in the answers' `commands` as `{ "design-system": "bun run check" }`. With the quality gate declined, the command is the linter alone with warnings as errors (`bunx eslint . --max-warnings=0`), and CI runs it by name.

## On the Tested Environment

The known-good setup is two lint rules on top of the ESLint the shadcn template ships. The token source is `src/index.css`, the Tailwind v4 theme shadcn writes; the components are `src/components/ui/`.

- [`no-restricted-syntax`](https://eslint.org/docs/latest/rules/no-restricted-syntax), built into ESLint, refuses an inline `style` (as an attribute, or a `style` key in an object literal such as spread props or `createElement`'s), a string that is only a color (`"#ff0000"`, `` `oklch(…)` ``), a raw element a shared component replaces (`<button>` while `src/components/ui/button.tsx` exists), and a new component named like a shared one. Each selector carries the message that names the fix.
- [`better-tailwindcss/no-restricted-classes`](https://github.com/schoero/eslint-plugin-better-tailwindcss/blob/main/docs/rules/no-restricted-classes.md) refuses Tailwind's palette colors (`text-red-500`, with any variant, `!` important or `/` opacity), arbitrary colors (`bg-[#ff0000]`), arbitrary values (`w-[37px]`, `bg-(--my-color)`, `text-primary/[0.3]`) and arbitrary properties, in `className`, `cn()` and `cva()` alike. Its messages name the token class to use, such as `text-primary`.

The starter reads `src/components/ui/` when ESLint loads, so a component added with `shadcn add` closes its native element at once. `REPLACES` maps each component file to the element it replaces; add a line when a new one replaces a native element. The files in `src/components/ui/` are the system's own source and are exempt: their arbitrary values and raw elements are how the system is built.

1. Copy `repo-owned/eslint.design-system.js` as it is.
2. Merge `package-fragment.json` into `package.json`: add its dev dependency.
3. In `eslint.config.js`, import it (`import designSystem from './eslint.design-system.js'`) and add `...designSystem` as the last entry of `defineConfig([...])`. `no-restricted-syntax` is one rule: when the config already sets it for the same files, the later setting replaces the earlier one, so merge both lists of selectors into one entry.
4. Run `bun install`, then `bun run check`. On a fresh scaffold it passes. On a repository with screens of its own, handle what fails as "Existing screens" says.

### What it does not catch

The rules match the shapes agents usually write, not every way to reach past the system. These get through on the Tested Environment, so the row in `AGENTS.md` claims only what is refused, and review catches the rest:

- a color in a string with anything around it (`"#FF0000 "`, `"1px solid #000"`), a named CSS color (`"red"`), or a color reaching a prop through a variable (`<rect fill={c}>`);
- a styled element given a control's role (`<div role="button">`), and a copy of a shared component under a new name;
- an inline style passed some other way than a `style` attribute or a `style` key in an object literal, such as a variable holding the props.

When the UI uses another token source or component folder, change `TOKENS`, `COMPONENTS` and `IMPORT_FROM` at the top of the starter.

## On any other UI stack

Fit the same four refusals to the repository's own tools, and label the setup an Adapted Engineering System, as the Manifest already does. Use the linter the quality gate runs: for React or another JSX stack, the same two rules; for Vue, Svelte or Astro, their ESLint plugin's equivalent of `no-restricted-syntax` on the template, and `better-tailwindcss` where the stack uses Tailwind (it parses those templates too). With no Tailwind, restrict color literals and the stack's style attribute or `:style` binding, and point the messages at the stack's own token source (CSS custom properties, a theme file). Only when no lint rule can express a refusal, write a small check of your own that runs in the quality gate's command.

The fitted check is a Repo-owned File: list its path in the answers' `repoOwned`. Every message names the token or component to use, never just the rule. The Guardrail Proof covers the same kinds as on the Tested Environment; when a kind can't happen on the stack (no arbitrary values without a utility-class framework), list it as `unavailable` with the reason.

## Existing screens: the baseline

Run the check once before proving it. When existing screens fail, don't rewrite them in this bootstrap. With ESLint, record each existing violation with [bulk suppressions](https://eslint.org/docs/latest/use/suppressions): `bunx eslint . --suppress-all` writes `eslint-suppressions.json`. Existing screens then pass, and a new violation fails at once, in a new file or a changed one, even in a file that already has suppressed ones. Record its path and the number of suppressed violations in the Proof's `baselines`. When the quality gate's lint baseline already exists, it is the same file: run `--suppress-all` once, after both sets of rules are in.

A screen that is reworked has its old violations fixed and pruned (`bunx eslint . --prune-suppressions`), never re-suppressed. The quality gate's guide says how a baseline can still grow, and what to tell the maintainer about it.

## Proof

Follow [references/guardrail-proof.md](../../references/guardrail-proof.md). The Installer runs the command the Manifest records, `bun run check` on the Tested Environment. Each plant is a small React component that type-checks, so `tsc -b` passes and ESLint refuses it. For the Tested Environment, whose Prettier config has no semicolons:

| Kind | Planted file | Planted text | Fix words |
| --- | --- | --- | --- |
| hardcoded color | `src/planted-color.tsx` | an exported component returning `<p className="text-red-500">Saved</p>` | `Hardcoded color: use a theme token` |
| inline style | `src/planted-style.tsx` | an exported component returning `<p style={{ padding: 16 }}>Saved</p>` | `Inline style: style it with className` |
| one-off component | `src/planted-component.tsx` | an exported component returning `<button>Save</button>` | `One-off <button>: use <Button>` |
| arbitrary value | `src/planted-arbitrary.tsx` | an exported component returning `<p className="w-[37px]">Saved</p>` | `Arbitrary value: use a step of the theme's scale` |

The one-off component plant needs a shared component that replaces the element; on a repository without `button.tsx`, plant a raw element that one of its components replaces. With a baseline, the Installer still plants each violation in a new file, so the Proof shows a new violation failing while the baseline holds the old ones.
