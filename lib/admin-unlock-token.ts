// Value stored in the admin unlock cookie.
//
// The cookie used to hold ADMIN_TOKEN itself: one value shared by every admin
// and every session, valid for as long as the token was, with the 8-hour
// limit enforced only by the browser's cookie expiry. Anyone who saw the
// cookie once (a log, an error report, a shared machine) held the second
// factor permanently.
//
// Now the cookie holds `v1.<expiry>.<userId>.<mac>`, where
// mac = HMAC-SHA256(ADMIN_TOKEN, "psf-admin-unlock:v1.<expiry>.<userId>").
//   - It does not reveal ADMIN_TOKEN.
//   - It is bound to one account: another admin's cookie is rejected.
//   - The expiry is checked on the server on every request.
//   - Rotating ADMIN_TOKEN invalidates every outstanding cookie.
// It is still stateless: "Lock" clears the cookie in that browser, but a copy
// taken earlier stays valid until its expiry (at most 8 hours) for someone who
// also holds that admin's session.
//
// Pure module (no Next imports) so it can be unit-tested and reused by the
// regression harness.

import { createHmac } from "node:crypto";
import { constantTimeEqual } from "./constant-time";

const VERSION = "v1";
const CONTEXT = "psf-admin-unlock:";

function mac(secret: string, payload: string): string {
  return createHmac("sha256", secret)
    .update(CONTEXT + payload, "utf8")
    .digest("base64url");
}

export function mintAdminUnlockValue(args: {
  secret: string;
  userId: string;
  expiresAtMs: number;
}): string {
  const expiry = Math.floor(args.expiresAtMs / 1000);
  const payload = `${VERSION}.${expiry}.${args.userId}`;
  return `${payload}.${mac(args.secret, payload)}`;
}

export function verifyAdminUnlockValue(args: {
  secret: string;
  userId: string;
  value: string;
  nowMs: number;
}): boolean {
  const parts = args.value.split(".");
  if (parts.length !== 4) return false;
  const [version, expiry, userId, submittedMac] = parts;
  if (version !== VERSION || !/^\d{1,12}$/.test(expiry)) return false;

  // Check the MAC before trusting any field it covers.
  const payload = `${version}.${expiry}.${userId}`;
  if (!constantTimeEqual(submittedMac, mac(args.secret, payload))) return false;

  if (userId !== args.userId) return false;
  return Number(expiry) * 1000 > args.nowMs;
}
