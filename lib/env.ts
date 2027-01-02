// Server-only: importing this module from a client component throws at
// build time. Prevents the "DATABASE_URL: Required" runtime crash in the
// browser when a client component transitively pulls server config.
import "server-only";

import { z } from "zod";
import { productionEnvIssues, productionGuardMode } from "./env-guard";

// Vercel's Neon integration provisions the pooled URL as POSTGRES_PRISMA_URL
// (with ?pgbouncer=true&connect_timeout=15) and the direct URL as
// POSTGRES_URL_NON_POOLING. It usually also sets DATABASE_URL directly, but
// older setups only set POSTGRES_PRISMA_URL — so alias it to DATABASE_URL (the
// name our Prisma schema's `url` expects) when DATABASE_URL is unset, so the
// integration "just works" without hand-copying values in the Vercel dashboard.
//
// The direct URL needs no alias here: the Prisma schema reads
// `directUrl = env("POSTGRES_URL_NON_POOLING")` and the Prisma CLI resolves
// that straight from the environment (it never imports this module), while app
// runtime never uses directUrl.
//
// Must run BEFORE zod parses process.env below. Idempotent: only aliases when
// DATABASE_URL is unset, so dev/local .env values win when explicitly set.
if (!process.env.DATABASE_URL && process.env.POSTGRES_PRISMA_URL) {
  process.env.DATABASE_URL = process.env.POSTGRES_PRISMA_URL;
}

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),

    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL is required")
      .refine((v) => v.startsWith("postgresql://") || v.startsWith("postgres://"), {
        message: "DATABASE_URL must be a postgres connection string",
      }),
    POSTGRES_URL_NON_POOLING: z.string().optional(),

    NEXTAUTH_URL: z.string().url().optional(),
    // Auth.js v5 reads AUTH_SECRET first, then NEXTAUTH_SECRET.
    AUTH_SECRET: z.string().optional(),
    NEXTAUTH_SECRET: z.string().optional(),
    NEXT_PUBLIC_SITE_URL: z.string().url().optional(),

    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),

    AUTH_RESEND_KEY: z.string().optional(),
    EMAIL_FROM: z.string().optional(),

    // Explicit switches for the two dev sign-in paths. Both paths are also
    // ignored whenever NODE_ENV is "production"; production requires these to
    // be "1" as well (lib/env-guard.ts).
    AUTH_DISABLE_DEV_CREDENTIALS: z.string().optional(),
    AUTH_DISABLE_DEV_COOKIE: z.string().optional(),

    // Second-factor shared secret for /admin/* access. Required in
    // production. Generate via `openssl rand -base64 32`.
    ADMIN_TOKEN: z.string().optional(),

    UPSTASH_REDIS_REST_URL: z.string().optional(),
    UPSTASH_REDIS_REST_TOKEN: z.string().optional(),

    // Alternate names the Upstash Vercel Marketplace integration injects for
    // the SAME credentials. lib/rate-limit.ts resolveRedisCreds() falls back
    // to these when the UPSTASH_* names are absent (the usual case on Vercel).
    KV_REST_API_URL: z.string().optional(),
    KV_REST_API_TOKEN: z.string().optional(),
    // "1" accepts per-process rate limits in production when no Redis is
    // configured. Only sound for a single long-lived server (and the
    // regression harness); never set it on serverless.
    RATE_LIMIT_IN_MEMORY_OK: z.string().optional(),

    // Shared secret Vercel Cron sends as `Authorization: Bearer <secret>`.
    // /api/cron/kv-heartbeat rejects callers without it, and rejects everyone
    // in production while it is unset. Required in production.
    // Generate via `openssl rand -base64 32`.
    CRON_SECRET: z.string().optional(),

    SENTRY_DSN: z.string().optional(),
    NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),

    LOG_LEVEL: z
      .enum(["debug", "info", "warn", "error"])
      .default("info"),
  })
  .superRefine((env, ctx) => {
    // Production-only checks live in lib/env-guard.ts, which also decides
    // when they apply (not for local builds; report-only on Vercel previews).
    // instrumentation.ts runs the same checks at server start; this copy
    // covers any process that imports this module without going through it.
    if (productionGuardMode(process.env) !== "enforce") return;
    for (const issue of productionEnvIssues(env)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [issue.name],
        message: issue.message,
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const lines = parsed.error.issues.map(
    (i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`
  );
  throw new Error(
    `Invalid environment configuration:\n${lines.join("\n")}\n\nCheck .env against .env.example.`
  );
}

export const env = parsed.data;
