## UI: the closed design system

This applies in a repository whose `.metastack/manifest.json` lists `design-system`.

The UI takes every color, spacing step, radius and font from one token source, and every control from the shared components. The repository's `AGENTS.md` names both. When nothing there fits, add a token or a component variant there first, then use it. Never reach past them with a hardcoded color, an inline style, an arbitrary value or a one-off copy of a component: the quality gate refuses each one and names the token or component to use instead.

The closed design system wins over any design skill's own taste: a color, type or spacing change a skill suggests is made in the token source, for every screen, or not at all. The repository's `AGENTS.md` says whether the visual-restraint rules are on, and states them when they are.{{metastack:shadcn-pin}}
