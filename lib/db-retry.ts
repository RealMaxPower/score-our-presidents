// Retry policy for database operations. Pure: no client, no `server-only`,
// so it is unit-testable and usable from CLI scripts.
//
// Why retry at all: Neon (and serverless Postgres generally) scales an idle
// database to zero, so the first query after a quiet period can fail before
// the database is reachable. A retry a few hundred ms later usually succeeds.
//
// What must not be retried, and why:
//
//  - Anything inside a transaction. Prisma sends the members of
//    `$transaction([a, b])` to the database as one batch. If the wrapper
//    retries a member on its own, that member is re-sent alone, outside any
//    transaction, after a random delay. Measured against a real Postgres with
//    the first connection refused: a batch whose second statement fails still
//    committed its first statement (5 of 5 runs), and delete-then-insert ran
//    in either order (5 of 20 runs ended wrong, one of them reporting success
//    with nothing stored). A transaction is retried as a whole or not at all
//    (see `runInTransaction` in lib/prisma.ts).
//
//  - A write, on an error that can arrive after the statement ran. "Server
//    has closed the connection" (P1017) and the timeouts (P1002, P1008) do
//    not say whether the write was applied, so repeating it could apply it
//    twice. Reads are safe to repeat on any of them.

/** How an operation may be retried. */
export type RetryMode =
  /** Never: the operation is part of a transaction. */
  | "none"
  /** Only on errors raised before the statement could have run. */
  | "before-execution"
  /** On any transient connection error: the operation only reads. */
  | "transient";

// Raised while opening a connection or waiting for one from the pool, so the
// statement was never sent. P1001: "Can't reach database server". P2024:
// "Timed out fetching a new connection from the connection pool".
const BEFORE_EXECUTION_CODES = new Set(["P1001", "P2024"]);

// Raised with a connection in hand; the statement may or may not have run.
// P1002: server reached but timed out. P1008: operation timed out.
// P1017: server has closed the connection.
const AMBIGUOUS_CODES = new Set(["P1002", "P1008", "P1017"]);

const READ_OPERATIONS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
]);

/**
 * The retry mode for one Prisma operation. Raw queries count as writes: the
 * wrapper cannot tell what the SQL does.
 */
export function retryModeFor(operation: string, inTransaction: boolean): RetryMode {
  if (inTransaction) return "none";
  return READ_OPERATIONS.has(operation) ? "transient" : "before-execution";
}

// Structural checks (not `instanceof`), so this module does not import the
// Prisma runtime and tests can use plain objects. The names are Prisma's own.
function errorName(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const name = (err as { name?: unknown }).name;
  if (typeof name === "string") return name;
  return (err as { constructor?: { name?: string } }).constructor?.name;
}

function errorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function isRetryable(err: unknown, mode: RetryMode): boolean {
  if (mode === "none") return false;
  const name = errorName(err);
  // The engine could not start or make its first connection.
  if (name === "PrismaClientInitializationError") return true;
  if (name !== "PrismaClientKnownRequestError") return false;
  const code = errorCode(err);
  if (code === undefined) return false;
  if (BEFORE_EXECUTION_CODES.has(code)) return true;
  return mode === "transient" && AMBIGUOUS_CODES.has(code);
}

// A resume from scale-to-zero usually completes in 1-5s, but a fully cold
// branch can take longer, so the budget must cover the worst case while
// staying under the ~10s SSR function timeout. 6 attempts with a 250ms base
// and exponential back-off capped at 2s span up to ~5.75s before the final
// attempt.
export const RETRY_ATTEMPTS = 6;
const RETRY_BASE_DELAY_MS = 250;
const RETRY_MAX_DELAY_MS = 2000;

// A cold page render fires several queries at once. With a fixed back-off
// they would all retry at the same instants; "equal jitter" (half fixed, half
// random) spreads them out as the database comes back.
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt, RETRY_MAX_DELAY_MS);
  return exp / 2 + random() * (exp / 2);
}

export interface RetryOptions {
  /** Test seam: replaces the real delay. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runWithRetry<T>(
  op: () => Promise<T>,
  mode: RetryMode,
  { sleep = realSleep }: RetryOptions = {}
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await op();
    } catch (err) {
      if (attempt >= RETRY_ATTEMPTS - 1 || !isRetryable(err, mode)) throw err;
      await sleep(backoffDelay(attempt));
    }
  }
}
