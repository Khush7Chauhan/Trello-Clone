# Trello Clone

A Bun/TypeScript monorepo containing the React client, Express API, WebSocket
relay, shared Prisma database package, and Playwright end-to-end tests.

## Local development

1. Install dependencies with `bun install`.
2. Configure the database and backend environment using the variable names in
   `.env.example`; the backend requires `DATABASE_URL` and `JWT_SECRET`.
3. Generate the Prisma client from the repository root with
   `cd packages/db && bunx prisma generate`.
4. Copy `apps/frontend/.env.example` to `apps/frontend/.env` for the local API
   and WebSocket URLs.
5. Run `bun run dev` from the repository root.

The frontend listens on port `5173`, the backend on `3001`, and the WebSocket
relay on `3002` (internal broadcasts use `3003`). GitHub App and mail
integrations are optional; configure their environment variables to enable
those features.

## Checks and end-to-end tests

- `bun run check-types` type-checks all workspaces.
- `bun test` runs Bun unit tests.
- `bun run e2e:db:up` starts the disposable Postgres test database and applies
  migrations; `bun run e2e` runs Playwright; `bun run e2e:db:down` stops it.

The Playwright stack uses dedicated ports and its own disposable database. Do
not point E2E tests at a development or production database.
