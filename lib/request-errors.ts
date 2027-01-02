// What to tell someone when a request made from the browser fails.
//
// Safe to import from client components: no server code.

/** fetch() threw: no response at all (offline, DNS, connection dropped). */
export const NETWORK_ERROR =
  "Couldn't reach the server. Check your connection and try again.";

function wait(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 90) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minutes`;
}

const BY_CODE: Record<string, string> = {
  UNAUTHORIZED: "You're signed out. Sign in again to continue.",
  ADMIN_LOCKED: "Admin is locked in this browser. Unlock it and try again.",
  FORBIDDEN: "You don't have permission to do that.",
  NOT_ELIGIBLE: "Your account can't do this yet.",
  VALIDATION_ERROR: "That wasn't accepted. Check what you entered and try again.",
  INVALID_BODY: "That wasn't accepted. Check what you entered and try again.",
  NOT_FOUND: "That no longer exists. Refresh the page and try again.",
  TARGET_NOT_FOUND: "That no longer exists. Refresh the page and try again.",
  USER_NOT_FOUND: "That account no longer exists. Refresh the page.",
  CANNOT_DELETE_SELF: "You can't suspend your own account.",
  CANNOT_REVOKE_OWN_ADMIN: "You can't remove your own admin role.",
  LAST_ADMIN: "This is the only admin account. Make someone else an admin first.",
};

/**
 * A sentence for a failed response. `body` is the parsed JSON body if there
 * was one. Text the server wrote for people (`reasons`, `message`) wins;
 * otherwise the error code or the status decides. Never returns a bare code
 * such as "RATE_LIMITED" or "HTTP 500".
 */
export function failureMessage(status: number, body?: unknown): string {
  const b = (typeof body === "object" && body !== null ? body : {}) as {
    error?: unknown;
    message?: unknown;
    reasons?: unknown;
    retryAfterMs?: unknown;
  };

  if (Array.isArray(b.reasons)) {
    const reasons = b.reasons.filter((r): r is string => typeof r === "string" && r.length > 0);
    if (reasons.length > 0) return reasons.join(" ");
  }
  if (typeof b.message === "string" && b.message.length > 0) return b.message;

  const code = typeof b.error === "string" ? b.error : "";
  if (code === "RATE_LIMITED" || status === 429) {
    const ms = typeof b.retryAfterMs === "number" && b.retryAfterMs > 0 ? b.retryAfterMs : 0;
    return ms > 0
      ? `Too many requests. Try again in ${wait(ms)}.`
      : "Too many requests. Try again in a little while.";
  }
  if (Object.hasOwn(BY_CODE, code)) return BY_CODE[code];

  if (status === 401) return BY_CODE.UNAUTHORIZED;
  if (status === 403) return BY_CODE.FORBIDDEN;
  if (status === 404) return BY_CODE.NOT_FOUND;
  if (status >= 500) return "Something went wrong on our side. Try again in a moment.";
  return `That didn't work (error ${status}). Try again.`;
}

/** failureMessage for a Response whose body may or may not be JSON. */
export async function readFailure(res: Response): Promise<string> {
  const body: unknown = await res.json().catch(() => null);
  return failureMessage(res.status, body);
}
