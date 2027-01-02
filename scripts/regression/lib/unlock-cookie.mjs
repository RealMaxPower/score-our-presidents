// Mints the admin unlock cookie value for a ref under test.
//
// Mirrors lib/admin-unlock-token.ts (a signed, expiring value bound to one
// account). Kept free of imports from the rest of the harness so a unit test
// can check it against the app's own verifier: if the two ever disagree, the
// admin pages would all capture as the unlock form on both sides and the
// comparison would pass without having looked at them.
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

export function signedUnlockValue({ secret, userId, expiresAtMs }) {
  const payload = `v1.${Math.floor(expiresAtMs / 1000)}.${userId}`;
  const mac = createHmac("sha256", secret)
    .update(`psf-admin-unlock:${payload}`, "utf8")
    .digest("base64url");
  return `${payload}.${mac}`;
}

// A ref from before lib/admin-unlock-token.ts existed expects the raw token.
export function unlockValueForRef({ dir, secret, userId }) {
  if (!existsSync(join(dir, "lib", "admin-unlock-token.ts"))) return secret;
  return signedUnlockValue({ secret, userId, expiresAtMs: Date.now() + 60 * 60 * 1000 });
}
