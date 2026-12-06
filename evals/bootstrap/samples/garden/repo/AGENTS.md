# Garden

- Run `bun run check` before pushing.
- Shared types live in `packages/shared`; apps never redefine them.
- The API service is managed with uv; never call pip directly.
- Every database change goes through an Alembic migration.
