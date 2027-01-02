// Admin auth + helpers.
//
// Two layers gate /admin/*:
//   1. Authentication + authorization: the signed-in user must have
//      `isAdmin === true` (requireAdminAuthn).
//   2. Second factor: a per-browser unlock cookie. The user proves they
//      hold the ADMIN_TOKEN shared secret once via /admin/unlock, then gets
//      a httpOnly + SameSite=Strict cookie holding a signed, expiring value
//      bound to their account (lib/admin-unlock-token.ts), never the token
//      itself. Subsequent admin requests check both layers.
//
// `requireAdmin()` is the full gate (both layers). It redirects to
// /admin/unlock if the user is admin-authed but not unlocked. Non-admins
// get notFound() — we deliberately return 404 (not 403) so the existence
// of the /admin tree is not leaked to unauthenticated probes.
//
// In dev, leaving ADMIN_TOKEN unset turns the second-factor check into a
// no-op (returns true) so local dev doesn't require an extra step. In
// production an unset ADMIN_TOKEN means locked, not open: the check must not
// depend on the startup validation in lib/env-guard.ts having run.

import "server-only";

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { env } from "./env";
import { currentUser, type SessionUser } from "./auth";
import { constantTimeEqual } from "./constant-time";
import {
  mintAdminUnlockValue,
  verifyAdminUnlockValue,
} from "./admin-unlock-token";

const ADMIN_UNLOCK_COOKIE = "psf_admin_unlock";
// 8 hours from the moment of unlocking (not from last use) — short enough to
// require daily re-unlock, long enough to be usable across a working session.
// Enforced on the server by the expiry inside the cookie value.
const ADMIN_UNLOCK_MAX_AGE_S = 60 * 60 * 8;

type AdminIdentity = Pick<SessionUser, "id">;

/** Layer 1 only: signed in AND isAdmin. Used by the unlock page itself. */
export async function requireAdminAuthn(): Promise<SessionUser> {
  const user = await currentUser();
  if (!user || !user.isAdmin) notFound();
  return user;
}

/** Both layers: signed in + isAdmin + valid unlock cookie. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireAdminAuthn();
  if (!(await isAdminUnlocked(user))) redirect("/admin/unlock");
  return user;
}

/** API-route variant: returns the user if both layers pass, else null. */
export async function getAdminOrNull(): Promise<SessionUser | null> {
  const user = await currentUser();
  if (!user || !user.isAdmin) return null;
  if (!(await isAdminUnlocked(user))) return null;
  return user;
}

/** False when this deployment has no ADMIN_TOKEN, so nobody can unlock. */
export function isAdminTokenConfigured(): boolean {
  return Boolean(env.ADMIN_TOKEN);
}

/**
 * Whether `user`'s browser holds a valid unlock cookie. Takes the user
 * because the cookie is bound to one account.
 */
export async function isAdminUnlocked(user: AdminIdentity): Promise<boolean> {
  if (!env.ADMIN_TOKEN) {
    // Dev convenience only: with no ADMIN_TOKEN configured the second factor
    // is a no-op. In production, no token means nobody is unlocked.
    return process.env.NODE_ENV !== "production";
  }
  const c = await cookies();
  const raw = c.get(ADMIN_UNLOCK_COOKIE)?.value;
  if (!raw) return false;
  return verifyAdminUnlockValue({
    secret: env.ADMIN_TOKEN,
    userId: user.id,
    value: raw,
    nowMs: Date.now(),
  });
}

/** Verify a submitted token against ADMIN_TOKEN in constant time. */
export function verifyAdminToken(submitted: string): boolean {
  if (!env.ADMIN_TOKEN) return false;
  return constantTimeEqual(submitted, env.ADMIN_TOKEN);
}

export async function setAdminUnlockCookie(user: AdminIdentity): Promise<void> {
  if (!env.ADMIN_TOKEN) return;
  const value = mintAdminUnlockValue({
    secret: env.ADMIN_TOKEN,
    userId: user.id,
    expiresAtMs: Date.now() + ADMIN_UNLOCK_MAX_AGE_S * 1000,
  });
  const c = await cookies();
  c.set(ADMIN_UNLOCK_COOKIE, value, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    // Path "/" so the cookie is sent to both /admin/* (pages) AND
    // /api/admin/* (admin API) AND any other route that re-uses the
    // unlock check (e.g. cross-user delete in /api/user-scores). That
    // means every request to the site carries it, which is why the value
    // is a signed, expiring, per-account token and not ADMIN_TOKEN.
    path: "/",
    maxAge: ADMIN_UNLOCK_MAX_AGE_S,
  });
}

export async function clearAdminUnlockCookie(): Promise<void> {
  const c = await cookies();
  c.delete({ name: ADMIN_UNLOCK_COOKIE, path: "/" });
}
