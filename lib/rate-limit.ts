// Two-mode rate limiter:
//   - Production: Upstash Redis sliding-window (when UPSTASH_REDIS_REST_URL +
//     UPSTASH_REDIS_REST_TOKEN, or the KV_REST_API_* pair, are present)
//   - Dev/fallback: in-process Map (state resets on server restart)
//
// Same `enforce()` API in both modes; callers do not change.
//
// When Upstash is configured but not answering (an error, or no reply within
// BACKEND_TIMEOUT_MS), `enforce()` does not throw and does not wave the
// request through: by default it falls back to the in-process limiter and
// logs; with `failClosed` it refuses. See `enforce`.

import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { resolveRedisCreds } from "./env-guard";

export { resolveRedisCreds };

interface InMemoryBucket {
  timestamps: number[];
}

const buckets = new Map<string, InMemoryBucket>();

export interface RateLimitConfig {
  windowMs: number;
  max: number;
  // Optional short identifier for Upstash limiter caching (e.g. "vote-min")
  // so multiple call sites with the same config share one limiter instance.
  name?: string;
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterMs?: number;
}

// Plan-specified rate limits
export const VOTE_PER_MINUTE: RateLimitConfig = {
  windowMs: 60_000,
  max: 30,
  name: "vote-min",
};
export const VOTE_PER_HOUR: RateLimitConfig = {
  windowMs: 3_600_000,
  max: 100,
  name: "vote-hr",
};
export const SUBMIT_PER_HOUR: RateLimitConfig = {
  windowMs: 3_600_000,
  max: 10,
  name: "submit-hr",
};

// Per-IP limits for unauthenticated auth endpoints (sign-in, NextAuth
// callbacks, magic-link sends). Numbers are deliberately small — real
// users hit sign-in a handful of times per session, while enumeration /
// brute-force / magic-link spam need >> 5 attempts to do anything useful.
export const AUTH_PER_MIN: RateLimitConfig = {
  windowMs: 60_000,
  max: 5,
  name: "auth-min",
};
export const AUTH_PER_HOUR: RateLimitConfig = {
  windowMs: 3_600_000,
  max: 30,
  name: "auth-hr",
};

// Per-IP cap on the browser error-report relay (app/api/sentry-tunnel). A
// visitor hitting real errors sends a handful; this only stops someone
// using the endpoint to flood our Sentry quota.
export const SENTRY_TUNNEL_PER_MINUTE: RateLimitConfig = {
  windowMs: 60_000,
  max: 30,
  name: "sentry-tunnel-min",
};

// ── Upstash backend ──────────────────────────────────────────────
let redis: Redis | null = null;
const limiterCache = new Map<string, Ratelimit>();

// Credentials come from either naming scheme: see resolveRedisCreds in
// lib/env-guard.ts (re-exported above).
function getRedis(): Redis | null {
  if (redis) return redis;
  const creds = resolveRedisCreds();
  if (!creds) return null;
  redis = new Redis(creds);
  return redis;
}

// Keepalive for the rate-limiter backend, used by the KV heartbeat cron to
// keep the Upstash free-tier DB from being archived for inactivity.
//
// Upstash only counts data commands (SET/GET/EXPIRE…) as activity — PING does
// not. The original PING heartbeat returned 200 every day while the DB was
// still flagged "inactive for over eight weeks" (Oct 2026). So write a
// short-lived key and read it back instead. The 30-day TTL means the key
// cleans itself up if the cron ever stops.
//
// Returns "ok" on a successful write + read, "not-configured" when Upstash env
// is absent (dev/in-memory mode), or throws if Upstash is configured but the
// round-trip fails.
export const HEARTBEAT_KEY = "psf-heartbeat:last";
export const HEARTBEAT_TTL_SECONDS = 60 * 60 * 24 * 30;

export async function touchRateLimitBackend(): Promise<
  "ok" | "not-configured"
> {
  const r = getRedis();
  if (!r) return "not-configured";
  await r.set(HEARTBEAT_KEY, Date.now(), { ex: HEARTBEAT_TTL_SECONDS });
  const stored = await r.get(HEARTBEAT_KEY);
  if (stored === null) {
    throw new Error(`heartbeat key ${HEARTBEAT_KEY} missing after SET`);
  }
  return "ok";
}

function getUpstashLimiter(config: RateLimitConfig): Ratelimit | null {
  const r = getRedis();
  if (!r) return null;
  const cacheKey = `${config.name ?? `${config.max}@${config.windowMs}`}`;
  const cached = limiterCache.get(cacheKey);
  if (cached) return cached;
  const limiter = new Ratelimit({
    redis: r,
    limiter: Ratelimit.slidingWindow(config.max, `${config.windowMs} ms`),
    prefix: "psf-rl",
    analytics: false,
    // The library's default is 5 s, after which it resolves "allowed". Wait
    // less, and treat that outcome as a backend failure (enforceUpstash).
    timeout: BACKEND_TIMEOUT_MS,
  });
  limiterCache.set(cacheKey, limiter);
  return limiter;
}

// How long to wait for Upstash before treating it as down.
export const BACKEND_TIMEOUT_MS = 2_000;
// What a refused caller is told to wait when the backend is down.
const BACKEND_DOWN_RETRY_MS = 30_000;

/** The part of @upstash/ratelimit's limiter that `enforce` uses. */
export interface LimiterLike {
  limit(key: string): Promise<{
    success: boolean;
    remaining: number;
    reset: number;
    reason?: string;
  }>;
}

class RateLimitBackendTimeout extends Error {
  constructor() {
    super(`no reply from the rate-limit backend within ${BACKEND_TIMEOUT_MS} ms`);
    this.name = "RateLimitBackendTimeout";
  }
}

async function enforceUpstash(
  limiter: LimiterLike,
  key: string
): Promise<RateLimitResult> {
  const result = await limiter.limit(key);
  // On timeout the library resolves `success: true, reason: "timeout"`:
  // an answer that nobody actually gave.
  if (result.reason === "timeout") throw new RateLimitBackendTimeout();
  return {
    ok: result.success,
    remaining: result.remaining,
    retryAfterMs: result.success ? undefined : result.reset - Date.now(),
  };
}

// ── In-memory backend ────────────────────────────────────────────
function enforceMemory(key: string, config: RateLimitConfig): RateLimitResult {
  const now = Date.now();
  const cutoff = now - config.windowMs;
  const bucket = buckets.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
  if (bucket.timestamps.length >= config.max) {
    const earliest = bucket.timestamps[0];
    buckets.set(key, bucket);
    return {
      ok: false,
      remaining: 0,
      retryAfterMs: Math.max(0, earliest + config.windowMs - now),
    };
  }
  bucket.timestamps.push(now);
  buckets.set(key, bucket);
  return { ok: true, remaining: config.max - bucket.timestamps.length };
}

// ── Public API ───────────────────────────────────────────────────
export interface EnforceOptions {
  /**
   * What to do when the Upstash backend errors or times out.
   *   - false (default): fall back to the in-process limiter for this call.
   *     Weaker than Redis (per process), but never "no limit", and the
   *     request is not failed for an outage the user did not cause.
   *   - true: refuse the request. For endpoints that guard a guessable
   *     secret (admin unlock), where an unlimited window is the worse harm.
   */
  failClosed?: boolean;
}

/** `enforce` with the limiter passed in, so the failure policy is testable. */
export async function enforceWith(
  limiter: LimiterLike | null,
  key: string,
  config: RateLimitConfig,
  options: EnforceOptions = {}
): Promise<RateLimitResult> {
  if (!limiter) return enforceMemory(key, config);
  try {
    return await enforceUpstash(limiter, key);
  } catch (err) {
    console.error("[rate-limit] backend unavailable", {
      limiter: config.name ?? `${config.max}@${config.windowMs}`,
      policy: options.failClosed ? "refuse" : "in-process fallback",
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    });
    if (options.failClosed) {
      return { ok: false, remaining: 0, retryAfterMs: BACKEND_DOWN_RETRY_MS };
    }
    return enforceMemory(key, config);
  }
}

export async function enforce(
  key: string,
  config: RateLimitConfig,
  options: EnforceOptions = {}
): Promise<RateLimitResult> {
  return enforceWith(getUpstashLimiter(config), key, config, options);
}
