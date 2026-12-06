# Shop

- Use pnpm, never npm or yarn.
- Run `pnpm test` before you say a change works.
- Ask before adding a new dependency.
- Prefer server components; add "use client" only when a component needs state or effects.
- Keep database access in `lib/db/`; components never import Prisma directly.
- Name things after the shop's domain (Order, Cart, Product), not after the screen that shows them.
