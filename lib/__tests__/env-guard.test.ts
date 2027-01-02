// The production configuration checks used to sit behind a condition that was
// never true on a deployed server, so nothing here ran. These tests pin both
// halves: when the checks apply, and what they reject.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertProductionEnv,
  devCookieEnabled,
  productionEnvIssues,
  productionGuardMode,
} from "../env-guard";

const LONG = "x".repeat(40);

/** A configuration that passes every check. */
function goodEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: "production",
    AUTH_SECRET: LONG,
    AUTH_DISABLE_DEV_COOKIE: "1",
    AUTH_DISABLE_DEV_CREDENTIALS: "1",
    ADMIN_TOKEN: LONG,
    KV_REST_API_URL: "https://kv.example",
    KV_REST_API_TOKEN: "kvtok",
    CRON_SECRET: LONG,
    ...overrides,
  };
}

const names = (env: Record<string, string | undefined>) =>
  productionEnvIssues(env).map((i) => i.name);

describe("productionGuardMode", () => {
  it("skips outside production", () => {
    expect(productionGuardMode({ NODE_ENV: "development" })).toBe("skip");
    expect(productionGuardMode({ NODE_ENV: "test" })).toBe("skip");
    expect(productionGuardMode({})).toBe("skip");
  });

  it("enforces on a running production server, which sets no NEXT_PHASE", () => {
    // The old condition required NEXT_PHASE === "phase-production-server",
    // which a deployed server never has.
    expect(productionGuardMode({ NODE_ENV: "production" })).toBe("enforce");
    expect(
      productionGuardMode({ NODE_ENV: "production", VERCEL_ENV: "production" })
    ).toBe("enforce");
  });

  it("skips a local or CI build, but enforces a Vercel production build", () => {
    const build = { NODE_ENV: "production", NEXT_PHASE: "phase-production-build" };
    expect(productionGuardMode(build)).toBe("skip");
    expect(productionGuardMode({ ...build, VERCEL_ENV: "production" })).toBe(
      "enforce"
    );
  });

  it("only warns on Vercel preview deployments, at build and at runtime", () => {
    expect(
      productionGuardMode({ NODE_ENV: "production", VERCEL_ENV: "preview" })
    ).toBe("warn");
    expect(
      productionGuardMode({
        NODE_ENV: "production",
        VERCEL_ENV: "preview",
        NEXT_PHASE: "phase-production-build",
      })
    ).toBe("warn");
  });
});

describe("productionEnvIssues", () => {
  it("accepts a complete configuration", () => {
    expect(productionEnvIssues(goodEnv())).toEqual([]);
  });

  it("accepts either Redis naming scheme, or the explicit in-memory opt-out", () => {
    const noKv = { KV_REST_API_URL: undefined, KV_REST_API_TOKEN: undefined };
    expect(
      names(
        goodEnv({
          ...noKv,
          UPSTASH_REDIS_REST_URL: "https://u.example",
          UPSTASH_REDIS_REST_TOKEN: "utok",
        })
      )
    ).toEqual([]);
    expect(names(goodEnv(noKv))).toEqual(["UPSTASH_REDIS_REST_URL"]);
    expect(names(goodEnv({ ...noKv, RATE_LIMIT_IN_MEMORY_OK: "1" }))).toEqual([]);
  });

  it("requires both dev sign-in switches to be exactly 1", () => {
    expect(names(goodEnv({ AUTH_DISABLE_DEV_COOKIE: undefined }))).toEqual([
      "AUTH_DISABLE_DEV_COOKIE",
    ]);
    expect(names(goodEnv({ AUTH_DISABLE_DEV_COOKIE: "true" }))).toEqual([
      "AUTH_DISABLE_DEV_COOKIE",
    ]);
    expect(names(goodEnv({ AUTH_DISABLE_DEV_CREDENTIALS: "" }))).toEqual([
      "AUTH_DISABLE_DEV_CREDENTIALS",
    ]);
  });

  it("requires ADMIN_TOKEN and CRON_SECRET, with minimum lengths", () => {
    expect(names(goodEnv({ ADMIN_TOKEN: undefined }))).toEqual(["ADMIN_TOKEN"]);
    expect(names(goodEnv({ ADMIN_TOKEN: "short" }))).toEqual(["ADMIN_TOKEN"]);
    expect(names(goodEnv({ CRON_SECRET: undefined }))).toEqual(["CRON_SECRET"]);
    expect(names(goodEnv({ CRON_SECRET: "short" }))).toEqual(["CRON_SECRET"]);
  });

  it("rejects a placeholder or short auth secret under either name", () => {
    expect(
      names(goodEnv({ AUTH_SECRET: "dev-secret-replace-before-deploy" }))
    ).toEqual(["AUTH_SECRET"]);
    expect(names(goodEnv({ AUTH_SECRET: "tooshort" }))).toEqual(["AUTH_SECRET"]);
    expect(
      names(
        goodEnv({
          AUTH_SECRET: undefined,
          NEXTAUTH_SECRET: "dev-secret-anything-long-enough-to-pass-length",
        })
      )
    ).toEqual(["NEXTAUTH_SECRET"]);
    // AUTH_SECRET is the one Auth.js uses when both are set.
    expect(
      names(goodEnv({ AUTH_SECRET: LONG, NEXTAUTH_SECRET: "tooshort" }))
    ).toEqual([]);
  });

  it("reports every problem at once", () => {
    expect(names({ NODE_ENV: "production" })).toEqual([
      "AUTH_DISABLE_DEV_COOKIE",
      "AUTH_DISABLE_DEV_CREDENTIALS",
      "ADMIN_TOKEN",
      "UPSTASH_REDIS_REST_URL",
      "CRON_SECRET",
    ]);
  });
});

describe("assertProductionEnv", () => {
  afterEach(() => vi.restoreAllMocks());

  it("throws on a production server with an unsafe configuration", () => {
    expect(() => assertProductionEnv({ NODE_ENV: "production" })).toThrow(
      /refusing to start[\s\S]*AUTH_DISABLE_DEV_COOKIE[\s\S]*ADMIN_TOKEN/
    );
  });

  it("passes a complete configuration, and anything outside production", () => {
    expect(() => assertProductionEnv(goodEnv())).not.toThrow();
    expect(() => assertProductionEnv({ NODE_ENV: "development" })).not.toThrow();
  });

  it("warns instead of throwing on a preview deployment", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() =>
      assertProductionEnv({ NODE_ENV: "production", VERCEL_ENV: "preview" })
    ).not.toThrow();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain("ADMIN_TOKEN");
  });

  it("does not echo secret values in the message", () => {
    const secret = "tooshort-secret";
    let message = "";
    try {
      assertProductionEnv(goodEnv({ ADMIN_TOKEN: secret, CRON_SECRET: secret }));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("ADMIN_TOKEN");
    expect(message).not.toContain(secret);
  });
});

describe("devCookieEnabled", () => {
  it("is never on in production, whatever the flag says", () => {
    // The reported hole: production with the flag missing honoured an
    // unsigned cookie naming any user's email.
    expect(devCookieEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(
      devCookieEnabled({ NODE_ENV: "production", AUTH_DISABLE_DEV_COOKIE: "0" })
    ).toBe(false);
  });

  it("is on in development unless switched off", () => {
    expect(devCookieEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(
      devCookieEnabled({ NODE_ENV: "development", AUTH_DISABLE_DEV_COOKIE: "1" })
    ).toBe(false);
  });
});
