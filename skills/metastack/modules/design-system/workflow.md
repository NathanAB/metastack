## UI: the Closed Design System

The UI takes every color, spacing step, radius and font from one token source, and every control from the shared components. The root map names both. When nothing there fits, add a token or a component variant there first, then use it. Never reach past them with a hardcoded color, an inline style, an arbitrary value or a one-off copy of a component: the quality gate refuses each one and names the token or component to use instead.

The Closed Design System wins over any design skill's own taste. The UI skills installed with it, `frontend-design`, `copy-taste`, `motion-design` and, where the UI uses shadcn, `shadcn`, advise on layout, hierarchy, copy and motion. Take that advice inside the system: a color, type or spacing change a skill suggests is made in the token source, for every screen, or not at all.

`shadcn`'s skill runs `npx shadcn@latest`, which is not pinned to the version the repository uses. Run the version in `package.json` instead, through the repository's package runner: `bunx shadcn@<version> add <component>` with Bun, `npx shadcn@<version> add <component>` with npm.{{metastack:visual-restraint}}
