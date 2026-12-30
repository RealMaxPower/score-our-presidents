// Production configuration checks.
//
// Pure module: no Next imports and no "server-only", so it can be called from
// instrumentation.ts (before anything else runs) and unit-tested.
//
// These checks used to sit behind `NEXT_PHASE === "phase-production-server"`.
// Next.js never sets that value outside its own CLI process, so on a deployed
// server the checks did not run at all. `productionGuardMode` replaces that
// test.

type Env = Record<string, string | undefined>;

export type GuardMode = "enforce" | "warn" | "skip";

export interface EnvIssue {
  name: string;
  message: string;
}

// Placeholder values that have shipped in .env / .env.example over time, and
// the pattern future "dev-secret-..." placeholders would follow.
const KNOWN_PLACEHOLDER_SECRETS = new Set([
  "dev-secret-replace-before-sprint-3",
  "dev-secret-replace-before-deploy",
]);
const PLACEHOLDER_PATTERN = /^dev-secret-/i;

/**
 * Whether the unsigned `psf_session` dev cookie is honoured (lib/auth.ts).
 * Off in production no matter what the flag says, matching the dev
 * Credentials provider in auth.ts: a forgotten environment variable must not
 * be enough to let anyone sign in as anyone.
 */
export function devCookieEnabled(env: Env = process.env): boolean {
  return env.NODE_ENV !== "production" && env.AUTH_DISABLE_DEV_COOKIE !== "1";
}

/**
 * Upstash REST credentials reach us under two naming schemes:
 *   - UPSTASH_REDIS_REST_URL / _TOKEN: manual setup; what @upstash/redis's
 *     fromEnv() and .env.example use.
 *   - KV_REST_API_URL / _TOKEN: what the Upstash Vercel Marketplace
 *     integration (and legacy Vercel KV) inject.
 * Vercel's integration sets only the KV_* names, so reading just UPSTASH_*
 * yields no client in production, silently disabling the rate limiter and the
 * keepalive cron. Resolve from either, one complete pair at a time: an empty
 * UPSTASH_* value (a blank line copied from .env.example) must not hide a
 * valid KV_* pair, and a URL is never combined with the other pair's token.
 */
export function resolveRedisCreds(
  env: Env = process.env
): { url: string; token: string } | null {
  const pairs: Array<[string | undefined, string | undefined]> = [
    [env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN],
    [env.KV_REST_API_URL, env.KV_REST_API_TOKEN],
  ];
  for (const [url, token] of pairs) {
    if (url && token) return { url, token };
  }
  return null;
}

/**
 * When the checks apply.
 *
 *   - Not production: never.
 *   - A Vercel preview deployment: report, but do not block. DEPLOYMENT.md
 *     only asks for the full variable set in the Production scope, and the
 *     code paths these variables protect now fail closed on their own
 *     (lib/auth.ts, lib/admin.ts, the cron route).
 *   - `next build`: only for a Vercel production build, which has the
 *     deployment's real variables. Failing there stops a misconfigured deploy
 *     before it replaces the live one. Local and CI builds run with a dev
 *     .env and are skipped.
 *   - Any other production process (`next start`, a Vercel function): enforce.
 */
export function productionGuardMode(env: Env = process.env): GuardMode {
  if (env.NODE_ENV !== "production") return "skip";
  if (env.VERCEL_ENV && env.VERCEL_ENV !== "production") return "warn";
  if (env.NEXT_PHASE === "phase-production-build") {
    return env.VERCEL_ENV === "production" ? "enforce" : "skip";
  }
  return "enforce";
}

/** Everything wrong with a production configuration, all at once. */
export function productionEnvIssues(env: Env = process.env): EnvIssue[] {
  const issues: EnvIssue[] = [];

  // Auth.js v5 reads AUTH_SECRET first and falls back to NEXTAUTH_SECRET.
  // Checked only when set: a deployment with no secret at all has no working
  // sign-in, which Auth.js reports on its own.
  const secretName = env.AUTH_SECRET ? "AUTH_SECRET" : "NEXTAUTH_SECRET";
  const secret = env[secretName];
  if (
    secret &&
    (KNOWN_PLACEHOLDER_SECRETS.has(secret) ||
      PLACEHOLDER_PATTERN.test(secret) ||
      secret.length < 32)
  ) {
    issues.push({
      name: secretName,
      message: `${secretName} must be a real value of at least 32 characters in production (generate one with \`openssl rand -base64 32\`), not the .env.example placeholder.`,
    });
  }

  // Both dev sign-in paths are already ignored when NODE_ENV is "production"
  // (auth.ts, lib/auth.ts). The flags stay required as a second, explicit
  // switch that does not depend on NODE_ENV being set correctly.
  if (env.AUTH_DISABLE_DEV_COOKIE !== "1") {
    issues.push({
      name: "AUTH_DISABLE_DEV_COOKIE",
      message:
        'AUTH_DISABLE_DEV_COOKIE must be "1" in production. It switches off the unsigned psf_session dev cookie in lib/auth.ts.',
    });
  }
  if (env.AUTH_DISABLE_DEV_CREDENTIALS !== "1") {
    issues.push({
      name: "AUTH_DISABLE_DEV_CREDENTIALS",
      message:
        'AUTH_DISABLE_DEV_CREDENTIALS must be "1" in production. It switches off the email-only dev sign-in provider in auth.ts.',
    });
  }

  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 32) {
    issues.push({
      name: "ADMIN_TOKEN",
      message:
        "ADMIN_TOKEN must be set to at least 32 characters in production (generate one with `openssl rand -base64 32`). It is the second factor for /admin; without it the admin area stays locked.",
    });
  }

  if (!resolveRedisCreds(env) && env.RATE_LIMIT_IN_MEMORY_OK !== "1") {
    issues.push({
      name: "UPSTASH_REDIS_REST_URL",
      message:
        "Upstash REST credentials are required in production: set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN, or the KV_REST_API_URL and KV_REST_API_TOKEN pair the Vercel Marketplace integration injects. Without them rate limits are kept per process, which does not hold on serverless. A single long-lived server can accept that by setting RATE_LIMIT_IN_MEMORY_OK=1.",
    });
  }

  if (!env.CRON_SECRET || env.CRON_SECRET.length < 16) {
    issues.push({
      name: "CRON_SECRET",
      message:
        "CRON_SECRET must be set to at least 16 characters in production (generate one with `openssl rand -base64 32`). Vercel Cron sends it to /api/cron/kv-heartbeat, which rejects every call without it; the heartbeat is what keeps the rate-limit database from being archived.",
    });
  }

  return issues;
}

export function formatEnvIssues(issues: EnvIssue[]): string {
  return issues.map((i) => `  - ${i.name}: ${i.message}`).join("\n");
}

/**
 * Throw (enforce) or log (warn) when the production configuration is unsafe.
 * Called from instrumentation.ts so a misconfigured server stops at startup
 * with one message listing everything to fix.
 */
export function assertProductionEnv(env: Env = process.env): void {
  const mode = productionGuardMode(env);
  if (mode === "skip") return;
  const issues = productionEnvIssues(env);
  if (issues.length === 0) return;
  const detail = formatEnvIssues(issues);
  if (mode === "warn") {
    console.warn(
      `[env] This preview deployment is missing production settings (not blocking):\n${detail}`
    );
    return;
  }
  throw new Error(
    `Unsafe production configuration; refusing to start:\n${detail}\n\nSee DEPLOYMENT.md, "Set environment variables".`
  );
}
