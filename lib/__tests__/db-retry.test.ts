// The retry policy decides which database operations may be repeated after a
// connection failure. Getting it wrong either loses writes (a transaction
// member re-sent on its own) or applies one twice.

import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  RETRY_ATTEMPTS,
  backoffDelay,
  isRetryable,
  retryModeFor,
  runWithRetry,
  type RetryMode,
} from "../db-retry";

const known = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(`simulated ${code}`, {
    code,
    clientVersion: "test",
  });
const initError = () =>
  new Prisma.PrismaClientInitializationError("Can't reach database server", "test");

const noSleep = { sleep: async () => {} };

describe("retryModeFor", () => {
  it("never retries an operation that belongs to a transaction", () => {
    for (const op of ["findMany", "count", "create", "deleteMany", "upsert", "$queryRaw"]) {
      expect(retryModeFor(op, true), op).toBe("none");
    }
  });

  it("treats the read operations as freely retryable", () => {
    for (const op of [
      "findUnique",
      "findUniqueOrThrow",
      "findFirst",
      "findFirstOrThrow",
      "findMany",
      "count",
      "aggregate",
      "groupBy",
    ]) {
      expect(retryModeFor(op, false), op).toBe("transient");
    }
  });

  it("treats writes, raw queries and anything unknown as writes", () => {
    for (const op of [
      "create",
      "createMany",
      "update",
      "updateMany",
      "upsert",
      "delete",
      "deleteMany",
      "$queryRaw",
      "$executeRaw",
      "$queryRawUnsafe",
      "someFutureOperation",
    ]) {
      expect(retryModeFor(op, false), op).toBe("before-execution");
    }
  });
});

describe("isRetryable", () => {
  const cases: Array<[string, unknown, Record<RetryMode, boolean>]> = [
    ["engine could not connect", initError(), { none: false, "before-execution": true, transient: true }],
    ["P1001 can't reach server", known("P1001"), { none: false, "before-execution": true, transient: true }],
    ["P2024 pool timeout", known("P2024"), { none: false, "before-execution": true, transient: true }],
    // May arrive after the statement ran: reads only.
    ["P1017 connection closed", known("P1017"), { none: false, "before-execution": false, transient: true }],
    ["P1008 operation timed out", known("P1008"), { none: false, "before-execution": false, transient: true }],
    ["P1002 server timed out", known("P1002"), { none: false, "before-execution": false, transient: true }],
    // Real answers from the database: never.
    ["P2002 unique violation", known("P2002"), { none: false, "before-execution": false, transient: false }],
    ["P2003 foreign key", known("P2003"), { none: false, "before-execution": false, transient: false }],
    ["P2025 not found", known("P2025"), { none: false, "before-execution": false, transient: false }],
    ["a plain Error", new Error("boom"), { none: false, "before-execution": false, transient: false }],
    ["a lookalike with only a code", { code: "P1001" }, { none: false, "before-execution": false, transient: false }],
    ["null", null, { none: false, "before-execution": false, transient: false }],
  ];

  it.each(cases)("%s", (_name, err, expected) => {
    for (const mode of ["none", "before-execution", "transient"] as const) {
      expect(isRetryable(err, mode), mode).toBe(expected[mode]);
    }
  });
});

describe("runWithRetry", () => {
  const failing = (errors: unknown[], value = "ok") => {
    let calls = 0;
    const op = async () => {
      const err = errors[calls];
      calls += 1;
      if (err !== undefined) throw err;
      return value;
    };
    return { op, calls: () => calls };
  };

  it("returns at once when the operation succeeds", async () => {
    const { op, calls } = failing([]);
    await expect(runWithRetry(op, "transient", noSleep)).resolves.toBe("ok");
    expect(calls()).toBe(1);
  });

  it("retries a read through transient failures", async () => {
    const { op, calls } = failing([initError(), known("P1001"), known("P1017")]);
    await expect(runWithRetry(op, "transient", noSleep)).resolves.toBe("ok");
    expect(calls()).toBe(4);
  });

  it("retries a write only on errors raised before it could run", async () => {
    const cold = failing([initError(), known("P1001"), known("P2024")]);
    await expect(runWithRetry(cold.op, "before-execution", noSleep)).resolves.toBe("ok");
    expect(cold.calls()).toBe(4);

    // "Server has closed the connection": the write may have been applied.
    const ambiguous = failing([known("P1017")]);
    await expect(runWithRetry(ambiguous.op, "before-execution", noSleep)).rejects.toMatchObject({
      code: "P1017",
    });
    expect(ambiguous.calls()).toBe(1);
  });

  it("never retries inside a transaction, whatever the error", async () => {
    for (const err of [initError(), known("P1001"), known("P1017")]) {
      const { op, calls } = failing([err]);
      await expect(runWithRetry(op, "none", noSleep)).rejects.toBe(err);
      expect(calls()).toBe(1);
    }
  });

  it("does not retry a real database error", async () => {
    const { op, calls } = failing([known("P2002")]);
    await expect(runWithRetry(op, "transient", noSleep)).rejects.toMatchObject({ code: "P2002" });
    expect(calls()).toBe(1);
  });

  it(`gives up after ${RETRY_ATTEMPTS} attempts and throws the last error`, async () => {
    const errors = Array.from({ length: 20 }, () => known("P1001"));
    const { op, calls } = failing(errors);
    await expect(runWithRetry(op, "transient", noSleep)).rejects.toBe(errors[RETRY_ATTEMPTS - 1]);
    expect(calls()).toBe(RETRY_ATTEMPTS);
  });

  it("waits between attempts, with a growing back-off", async () => {
    const delays: number[] = [];
    const { op } = failing([known("P1001"), known("P1001"), known("P1001")]);
    await runWithRetry(op, "transient", { sleep: async (ms) => void delays.push(ms) });
    expect(delays).toHaveLength(3);
    expect(delays[0]).toBeGreaterThanOrEqual(125);
    expect(delays[0]).toBeLessThanOrEqual(250);
    expect(delays[2]).toBeGreaterThanOrEqual(500);
    expect(delays[2]).toBeLessThanOrEqual(1000);
  });
});

describe("backoffDelay", () => {
  it("is half fixed, half random, doubling up to a 2s cap", () => {
    expect(backoffDelay(0, () => 0)).toBe(125);
    expect(backoffDelay(0, () => 1)).toBe(250);
    expect(backoffDelay(3, () => 0)).toBe(1000);
    expect(backoffDelay(3, () => 1)).toBe(2000);
    expect(backoffDelay(10, () => 1)).toBe(2000);
  });

  it("keeps the whole retry budget under the ~10s request limit", () => {
    let worst = 0;
    for (let attempt = 0; attempt < RETRY_ATTEMPTS - 1; attempt++) worst += backoffDelay(attempt, () => 1);
    expect(worst).toBeLessThanOrEqual(6000);
  });
});
