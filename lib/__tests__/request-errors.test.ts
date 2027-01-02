import { describe, expect, it } from "vitest";
import { failureMessage, readFailure } from "../request-errors";

describe("failureMessage", () => {
  it("prefers what the server wrote for people", () => {
    expect(failureMessage(403, { error: "NOT_ELIGIBLE", reasons: ["Verify your email.", "Wait a day."] })).toBe(
      "Verify your email. Wait a day."
    );
    expect(failureMessage(400, { error: "VALIDATION_ERROR", message: "Sum of weights must be > 0" })).toBe(
      "Sum of weights must be > 0"
    );
  });

  it("rate limits say how long to wait", () => {
    expect(failureMessage(429, { error: "RATE_LIMITED", retryAfterMs: 12_300 })).toBe(
      "Too many requests. Try again in 13 seconds."
    );
    expect(failureMessage(429, { error: "RATE_LIMITED", retryAfterMs: 1000 })).toContain("1 second.");
    expect(failureMessage(429, { error: "RATE_LIMITED", retryAfterMs: 20 * 60_000 })).toContain("20 minutes");
    expect(failureMessage(429, {})).toBe("Too many requests. Try again in a little while.");
  });

  it("never shows a bare code or status", () => {
    const codes = [
      "UNAUTHORIZED", "ADMIN_LOCKED", "FORBIDDEN", "NOT_ELIGIBLE", "VALIDATION_ERROR", "INVALID_BODY",
      "NOT_FOUND", "TARGET_NOT_FOUND", "USER_NOT_FOUND", "CANNOT_DELETE_SELF", "CANNOT_REVOKE_OWN_ADMIN",
      "LAST_ADMIN", "RATE_LIMITED", "SOMETHING_NEW",
    ];
    for (const code of codes) {
      for (const status of [400, 401, 403, 404, 409, 429, 500, 503]) {
        const message = failureMessage(status, { error: code });
        expect(message, `${code} ${status}`).not.toMatch(/[A-Z]{2,}_[A-Z]/);
        expect(message).not.toMatch(/^HTTP \d/);
        expect(message.length).toBeGreaterThan(15);
      }
    }
  });

  it("falls back on the status when there is no usable body", () => {
    expect(failureMessage(401)).toContain("signed out");
    expect(failureMessage(403, null)).toContain("permission");
    expect(failureMessage(404, "nope")).toContain("no longer exists");
    expect(failureMessage(502, { error: 5 })).toContain("our side");
    expect(failureMessage(418)).toContain("418");
  });

  it("is not fooled by inherited property names as codes", () => {
    expect(failureMessage(400, { error: "constructor" })).toContain("400");
    expect(failureMessage(400, { error: "toString" })).toContain("400");
  });
});

describe("readFailure", () => {
  it("reads a JSON body", async () => {
    const res = new Response(JSON.stringify({ error: "RATE_LIMITED", retryAfterMs: 5000 }), { status: 429 });
    expect(await readFailure(res)).toBe("Too many requests. Try again in 5 seconds.");
  });

  it("copes with a body that is not JSON", async () => {
    expect(await readFailure(new Response("<html>bad gateway</html>", { status: 502 }))).toContain("our side");
  });
});
