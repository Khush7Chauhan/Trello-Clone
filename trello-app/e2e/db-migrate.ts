/**
 * Applies the migrations to the throwaway E2E database (docker-compose.test.yml).
 *
 * A script rather than an inline `DATABASE_URL=… prisma migrate deploy` in
 * package.json: that form reads the URL from this file's sibling env.ts, the
 * one place the E2E ports and URL are defined, and passes it to Prisma the
 * same way on every shell — the inline assignment did not survive the .cmd
 * shim Prisma runs through on Windows.
 */
import { TEST_DATABASE_URL } from "./env";

const proc = Bun.spawn(["bunx", "prisma", "migrate", "deploy"], {
  cwd: new URL("../packages/db/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
  env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await proc.exited);
