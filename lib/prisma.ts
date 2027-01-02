// Prisma client singleton per architecture-v1.md §4
// Avoids client recreation in Next.js dev/HMR
//
// Server-only — a client component importing prisma is always a bug.
import "server-only";

import { PrismaClient } from "@prisma/client";
import { env } from "./env";
import { normalizeDatabaseUrl } from "./db-url";
import { retryModeFor, runWithRetry } from "./db-retry";

// Every operation goes through the retry policy in lib/db-retry.ts, so no
// route can forget to opt in: reads retry on any transient connection error,
// writes only on errors raised before the statement could have run, and an
// operation inside a transaction is never retried on its own.
//
// `__internalParams.transaction` is how Prisma (5.x) tells a query extension
// that the operation belongs to a transaction: `{ kind: "batch" }` for a
// member of `$transaction([...])`, `{ kind: "itx" }` inside
// `$transaction(async (tx) => ...)`. It is not in Prisma's public types.
// `pnpm db:check-transactions` (run in CI against a real Postgres) fails if a
// Prisma upgrade stops providing it, because a batch then loses atomicity.
function isInTransaction(params: unknown): boolean {
  const internal = (params as { __internalParams?: { transaction?: unknown } })
    .__internalParams;
  return internal?.transaction != null;
}

function createPrismaClient() {
  return new PrismaClient({
    log: env.NODE_ENV === "development" ? ["query", "error"] : ["error"],
    datasources: { db: { url: normalizeDatabaseUrl(env.DATABASE_URL) } },
  }).$extends({
    query: {
      $allOperations(params) {
        const { operation, args, query } = params;
        const mode = retryModeFor(operation, isInTransaction(params));
        return runWithRetry(() => query(args), mode);
      },
    },
  });
}

type ExtendedPrismaClient = ReturnType<typeof createPrismaClient>;

const globalForPrisma = global as unknown as { prisma?: ExtendedPrismaClient };

export const prisma: ExtendedPrismaClient =
  globalForPrisma.prisma ?? createPrismaClient();

if (env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

/** The client a `$transaction(async (tx) => ...)` callback receives. */
export type TransactionClient = Parameters<
  Parameters<ExtendedPrismaClient["$transaction"]>[0]
>[0];

/**
 * Run `fn` in one database transaction: every statement commits, or none
 * does. Use this for any write of more than one statement.
 *
 * If the database cannot be reached (a cold start), the whole transaction is
 * tried again from the top. That is safe because nothing was committed, but
 * it means `fn` can run more than once: keep it to database calls on `tx`,
 * with no emails, audit entries or other side effects inside.
 */
export function runInTransaction<T>(
  fn: (tx: TransactionClient) => Promise<T>
): Promise<T> {
  return runWithRetry(() => prisma.$transaction(fn), "before-execution");
}
