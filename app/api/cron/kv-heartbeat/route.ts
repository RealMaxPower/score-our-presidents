// GET /api/cron/kv-heartbeat — keeps the Upstash Redis rate-limiter DB
// from being archived for inactivity.
//
// The limiter (lib/rate-limit.ts) only issues commands on rate-limited traffic;
// pre-launch that's near-zero, so the idle DB gets flagged and archived. This
// route writes and reads back a heartbeat key on a schedule (see `crons` in
// vercel.json) to reset Upstash's inactivity clock. It must be a data command:
// Upstash doesn't count PING as activity (see touchRateLimitBackend). It reuses
// the Upstash env already present in Vercel — no new secret store, unlike an
// external CI heartbeat.
//
// Auth: Vercel Cron sends `Authorization: Bearer $CRON_SECRET` when CRON_SECRET
// is set. We require it so the endpoint isn't a public, unauthenticated way to
// drive Upstash/Vercel usage. In production an unset CRON_SECRET means the
// endpoint is closed, not open; only local development may call it without.

import { NextResponse } from "next/server";
import { constantTimeEqual } from "@/lib/constant-time";
import { touchRateLimitBackend } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = request.headers.get("authorization") ?? "";
    if (!constantTimeEqual(auth, `Bearer ${secret}`)) {
      return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
    }
  } else if (process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { ok: false, error: "CRON_SECRET_NOT_CONFIGURED" },
      { status: 503 }
    );
  }

  try {
    const status = await touchRateLimitBackend();

    // A production cron that can't reach Redis must NOT report success — a
    // green 200 here is exactly what masked the rate limiter being disabled.
    // If CRON_SECRET is set, this env expects Redis, so fail loud (503).
    // Without it (local/preview), a skip is fine.
    if (status === "not-configured") {
      if (process.env.CRON_SECRET) {
        return NextResponse.json(
          { ok: false, error: "REDIS_NOT_CONFIGURED" },
          { status: 503 }
        );
      }
      return NextResponse.json({ ok: true, skipped: "upstash_not_configured" });
    }

    return NextResponse.json({
      ok: true,
      status, // "ok" — heartbeat key written to Upstash and read back
      touchedAt: new Date().toISOString(),
    });
  } catch (err) {
    // The detail goes to the server log, not to the caller: Upstash error
    // text can include the database host.
    console.error("[cron] kv-heartbeat failed", {
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    });
    return NextResponse.json(
      { ok: false, error: "HEARTBEAT_FAILED" },
      { status: 502 }
    );
  }
}
