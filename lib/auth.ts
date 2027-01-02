// Auth surface for the rest of the app. `currentUser()` reads NextAuth's
// session first, then falls back to the dev cookie if no NextAuth session
// exists. The fallback keeps existing E2E + smoke flows working in dev mode
// without any OAuth credentials configured.
//
// The dev cookie is an unsigned email address, so honouring it means anyone
// can be anyone. It is ignored whenever NODE_ENV is "production", and also
// whenever `AUTH_DISABLE_DEV_COOKIE=1` (see `devCookieEnabled`).
//
// Server-only — never bundle into a client component (would expose the
// session-cookie reading path to the browser).
import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { auth as nextAuth } from "@/auth";
import { devCookieEnabled } from "./env-guard";
import { prisma } from "./prisma";

const SESSION_COOKIE = "psf_session";
// 24h — short enough that a leaked cookie expires before most exploitation
// is noticed. NextAuth sessions are independent (30d JWT by default).
const SESSION_MAX_AGE_S = 60 * 60 * 24;

export interface SessionUser {
  id: string;
  email: string;
  displayName: string | null;
  reputationScore: number;
  emailVerified: boolean;
  accountAgeDays: number;
  isAdmin: boolean;
}

function toSessionUser(
  u: NonNullable<Awaited<ReturnType<typeof prisma.userProfile.findUnique>>>
): SessionUser {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    reputationScore: Number(u.reputationScore),
    emailVerified: u.emailVerified,
    accountAgeDays: Math.floor(
      (Date.now() - u.accountCreatedAt.getTime()) / 86400000
    ),
    isAdmin: u.isAdmin,
  };
}

// Wrapped in React `cache()` so the root layout and the page it renders
// share one lookup per request. Outside a React render (route handlers) it
// is a plain call.
export const currentUser = cache(async (): Promise<SessionUser | null> => {
  // 1. Preferred: NextAuth.js v5 session
  try {
    const session = await nextAuth();
    if (session?.user?.email) {
      const profile = await prisma.userProfile.findUnique({
        where: { email: session.user.email },
      });
      if (profile && !profile.deletedAt) return toSessionUser(profile);
    }
  } catch (err) {
    // Let Next's own control-flow errors through (a request-time API used
    // during prerender, redirects).
    unstable_rethrow(err);
    // Anything else (NextAuth not configured in dev, the database briefly
    // unreachable) is treated as signed out, which fails closed. Say so:
    // silently, this looked like every user being signed out for no reason.
    console.error("[auth] session lookup failed; treating as signed out", {
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    });
  }

  // 2. Dev fallback: psf_session cookie storing UserProfile.email
  if (!devCookieEnabled()) return null;
  const c = await cookies();
  const email = c.get(SESSION_COOKIE)?.value;
  if (!email) return null;
  const profile = await prisma.userProfile.findUnique({ where: { email } });
  if (!profile || profile.deletedAt) return null;
  return toSessionUser(profile);
});

export async function requireUser(): Promise<SessionUser> {
  const u = await currentUser();
  if (!u) throw new Error("UNAUTHORIZED");
  return u;
}

export async function setSessionCookie(email: string) {
  const c = await cookies();
  c.set(SESSION_COOKIE, email, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_S,
  });
}

export async function clearSessionCookie() {
  const c = await cookies();
  c.delete(SESSION_COOKIE);
}
