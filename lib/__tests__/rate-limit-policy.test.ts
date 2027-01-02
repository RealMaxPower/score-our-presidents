// What `enforce` does when Upstash is configured but not answering. Before,
// an error became a 500 on every rate-limited route, and a slow backend was
// reported by the library as "allowed" after five seconds.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enforceWith, type LimiterLike, type RateLimitConfig } from "../rate-limit";

const CONFIG: RateLimitConfig = { windowMs: 60_000, max: 2, name: "test" };

const limiter = (limit: LimiterLike["limit"]): LimiterLike => ({ limit });
const failing = limiter(async () => {
  throw new Error("ECONNRESET");
});
// What @upstash/ratelimit resolves with when its own timeout fires.
const timingOut = limiter(async () => ({
  success: true,
  remaining: 0,
  reset: 0,
  reason: "timeout",
}));

describe("enforceWith", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("passes a healthy backend's answer through", async () => {
    const ok = limiter(async () => ({ success: true, remaining: 4, reset: 0 }));
    await expect(enforceWith(ok, "healthy:a", CONFIG)).resolves.toEqual({
      ok: true,
      remaining: 4,
      retryAfterMs: undefined,
    });

    const reset = Date.now() + 5_000;
    const blocked = limiter(async () => ({ success: false, remaining: 0, reset }));
    const result = await enforceWith(blocked, "healthy:b", CONFIG);
    expect(result.ok).toBe(false);
    expect(result.retryAfterMs).toBeGreaterThan(0);
  });

  it("uses the in-process limiter when there is no backend", async () => {
    expect((await enforceWith(null, "memory:a", CONFIG)).ok).toBe(true);
    expect((await enforceWith(null, "memory:a", CONFIG)).ok).toBe(true);
    expect((await enforceWith(null, "memory:a", CONFIG)).ok).toBe(false);
  });

  it("falls back to the in-process limiter, and still limits, when the backend errors", async () => {
    expect((await enforceWith(failing, "down:a", CONFIG)).ok).toBe(true);
    expect((await enforceWith(failing, "down:a", CONFIG)).ok).toBe(true);
    // Not "allow everything": the third call in the window is refused.
    expect((await enforceWith(failing, "down:a", CONFIG)).ok).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });

  it("treats the library's timeout result as a failure, not as allowed", async () => {
    expect((await enforceWith(timingOut, "slow:a", CONFIG)).ok).toBe(true);
    expect((await enforceWith(timingOut, "slow:a", CONFIG)).ok).toBe(true);
    expect((await enforceWith(timingOut, "slow:a", CONFIG)).ok).toBe(false);
  });

  it("refuses outright with failClosed, on error and on timeout", async () => {
    for (const down of [failing, timingOut]) {
      const result = await enforceWith(down, "closed:a", CONFIG, {
        failClosed: true,
      });
      expect(result.ok).toBe(false);
      expect(result.retryAfterMs).toBeGreaterThan(0);
    }
  });
});
