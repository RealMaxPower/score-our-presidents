// Checks, against a real Postgres, that multi-statement writes stay
// all-or-nothing when the database is unreachable at first (what a Neon cold
// start looks like to the app), and that reads and single writes ride it out.
//
// Why this exists: lib/prisma.ts retries failed operations. Retrying one
// member of a transaction on its own re-sends it outside the transaction, so
// the wrapper must know when an operation belongs to one. It learns that from
// a field Prisma does not document (`__internalParams.transaction`). If a
// Prisma upgrade removes it, unit tests still pass and writes silently lose
// atomicity; this check fails instead.
//
// Usage (the database must be migrated and seeded):
//   DATABASE_URL=postgresql://postgres:postgres@localhost:5435/<db> pnpm db:check-transactions
//
// It creates one throwaway user and deletes it again, and it refuses to run
// against anything but a local database.

import * as net from "node:net";
import { randomUUID } from "node:crypto";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

interface Proxy {
  port: number;
  dropped: number;
  /** Kill every open connection and drop the next `attempts` new ones. */
  goCold(attempts: number): void;
  close(): Promise<void>;
}

// A loopback TCP proxy in front of the database. While "cold" it accepts a
// connection and drops it, which the Prisma engine reports as "Can't reach
// database server".
function startProxy(targetHost: string, targetPort: number): Promise<Proxy> {
  const sockets = new Set<net.Socket>();
  let coldRemaining = 0;
  const proxy: Proxy = {
    port: 0,
    dropped: 0,
    goCold(attempts) {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      coldRemaining = attempts;
    },
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
  const server = net.createServer((client) => {
    if (coldRemaining > 0) {
      coldRemaining -= 1;
      proxy.dropped += 1;
      client.destroy();
      return;
    }
    const upstream = net.connect(targetPort, targetHost);
    sockets.add(client);
    sockets.add(upstream);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    for (const socket of [client, upstream]) {
      socket.on("error", drop);
      socket.on("close", drop);
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      proxy.port = (server.address() as net.AddressInfo).port;
      resolve(proxy);
    });
  });
}

async function main(): Promise<number> {
  const original = process.env.DATABASE_URL;
  if (!original) {
    console.error("DATABASE_URL is not set. See the usage note at the top of this file.");
    return 2;
  }
  const target = new URL(original);
  if (!LOCAL_HOSTS.has(target.hostname)) {
    console.error(
      `Refusing to run: DATABASE_URL points at "${target.hostname}", not a local database. This check writes rows.`
    );
    return 2;
  }

  const proxy = await startProxy(
    target.hostname.replace(/^\[|\]$/g, ""),
    Number(target.port || 5432)
  );
  const proxied = new URL(original);
  proxied.hostname = "127.0.0.1";
  proxied.port = String(proxy.port);
  // Must be set before lib/prisma.ts is loaded: it reads the URL on import.
  process.env.DATABASE_URL = proxied.toString();
  const { prisma, runInTransaction } = await import("../lib/prisma");

  console.log(
    "Simulating an unreachable database. Prisma error lines below (\"Can't reach database server\", foreign-key errors) are expected.\n"
  );
  const failures: string[] = [];
  const check = (name: string, ok: boolean, detail: string) => {
    console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${detail}`}`);
    if (!ok) failures.push(name);
  };

  const tag = randomUUID();
  const user = await prisma.userProfile.create({
    data: { authId: `txcheck:${tag}`, email: `txcheck-${tag}@example.invalid` },
  });

  try {
    const categories = await prisma.category.findMany({
      select: { id: true },
      orderBy: { number: "asc" },
      take: 3,
    });
    if (categories.length < 3) {
      console.error("The database has no categories. Run `pnpm db:seed` first.");
      return 2;
    }
    const rows = (weight: number) =>
      categories.map((c) => ({ userId: user.id, categoryId: c.id, weight }));
    const reset = async () => {
      await prisma.userWeight.deleteMany({ where: { userId: user.id } });
      await prisma.userWeight.createMany({ data: rows(1) });
    };
    const stored = async () => {
      const found = await prisma.userWeight.findMany({ where: { userId: user.id } });
      return found.map((w) => Number(w.weight)).sort();
    };
    const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
    const OLD = [1, 1, 1];
    const NEW = [7, 7, 7];
    // Disconnect, then make the next connection attempt fail.
    const coldStart = async () => {
      await prisma.$disconnect();
      const before = proxy.dropped;
      proxy.goCold(1);
      return () => proxy.dropped > before;
    };
    const outcome = async (run: () => Promise<unknown>) => {
      try {
        await run();
        return "resolved";
      } catch {
        return "rejected";
      }
    };

    // 1. A batch whose second statement fails must not keep its first.
    for (let i = 0; i < 3; i++) {
      await reset();
      const wasCold = await coldStart();
      const result = await outcome(() =>
        prisma.$transaction([
          prisma.userWeight.deleteMany({ where: { userId: user.id } }),
          prisma.userWeight.create({
            // No such category: a foreign-key error.
            data: { userId: user.id, categoryId: randomUUID(), weight: 1 },
          }),
        ])
      );
      const after = await stored();
      check(
        `batch transaction with a failing statement leaves the rows alone (run ${i + 1})`,
        wasCold() && result === "rejected" && same(after, OLD),
        `cold start seen: ${wasCold()}, call ${result}, rows now [${after}] (expected [${OLD}])`
      );
    }

    // 2. A batch of valid statements either happens or does not.
    for (let i = 0; i < 5; i++) {
      await reset();
      const wasCold = await coldStart();
      const result = await outcome(() =>
        prisma.$transaction([
          prisma.userWeight.deleteMany({ where: { userId: user.id } }),
          prisma.userWeight.createMany({ data: rows(7) }),
        ])
      );
      const after = await stored();
      const consistent =
        (result === "resolved" && same(after, NEW)) || (result === "rejected" && same(after, OLD));
      check(
        `batch transaction is all-or-nothing after a cold start (run ${i + 1})`,
        wasCold() && consistent,
        `cold start seen: ${wasCold()}, call ${result}, rows now [${after}]`
      );
    }

    // 3. runInTransaction retries the whole transaction and succeeds.
    for (let i = 0; i < 5; i++) {
      await reset();
      const wasCold = await coldStart();
      const result = await outcome(() =>
        runInTransaction(async (tx) => {
          await tx.userWeight.deleteMany({ where: { userId: user.id } });
          await tx.userWeight.createMany({ data: rows(7) });
        })
      );
      const after = await stored();
      check(
        `runInTransaction survives a cold start with the new rows stored (run ${i + 1})`,
        wasCold() && result === "resolved" && same(after, NEW),
        `cold start seen: ${wasCold()}, call ${result}, rows now [${after}] (expected [${NEW}])`
      );
    }

    // 4. A failure inside runInTransaction rolls back everything before it.
    {
      await reset();
      const result = await outcome(() =>
        runInTransaction(async (tx) => {
          await tx.userWeight.deleteMany({ where: { userId: user.id } });
          await tx.userWeight.create({
            data: { userId: user.id, categoryId: randomUUID(), weight: 1 },
          });
        })
      );
      const after = await stored();
      check(
        "runInTransaction rolls back when a statement fails",
        result === "rejected" && same(after, OLD),
        `call ${result}, rows now [${after}] (expected [${OLD}])`
      );
    }

    // 5. A single read and a single write still ride out a cold start.
    {
      const wasCold = await coldStart();
      const result = await outcome(() => prisma.category.count());
      check("a read survives a cold start", wasCold() && result === "resolved", `cold start seen: ${wasCold()}, call ${result}`);
    }
    {
      await reset();
      const wasCold = await coldStart();
      const result = await outcome(() => prisma.userWeight.deleteMany({ where: { userId: user.id } }));
      const after = await stored();
      check(
        "a single write survives a cold start",
        wasCold() && result === "resolved" && after.length === 0,
        `cold start seen: ${wasCold()}, call ${result}, rows now [${after}]`
      );
    }
  } finally {
    // Cascades to the throwaway user's weights.
    await prisma.userProfile.delete({ where: { id: user.id } }).catch(() => {});
    await prisma.$disconnect();
    await proxy.close();
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed. Multi-statement writes are not safe.`);
    return 1;
  }
  console.log("\nAll transaction-safety checks passed.");
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
