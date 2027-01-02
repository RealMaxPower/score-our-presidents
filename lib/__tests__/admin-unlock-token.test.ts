import { describe, expect, it } from "vitest";
import { constantTimeEqual } from "../constant-time";
import {
  mintAdminUnlockValue,
  verifyAdminUnlockValue,
} from "../admin-unlock-token";
import { signedUnlockValue } from "../../scripts/regression/lib/unlock-cookie.mjs";

const SECRET = "test-only-admin-token-0123456789abcdef";
const ALICE = "00000000-0000-4000-8000-000000000001";
const BOB = "00000000-0000-4000-8000-000000000002";
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const mint = (over: Partial<Parameters<typeof mintAdminUnlockValue>[0]> = {}) =>
  mintAdminUnlockValue({
    secret: SECRET,
    userId: ALICE,
    expiresAtMs: NOW + 8 * HOUR,
    ...over,
  });

const verify = (
  value: string,
  over: Partial<Parameters<typeof verifyAdminUnlockValue>[0]> = {}
) =>
  verifyAdminUnlockValue({
    secret: SECRET,
    userId: ALICE,
    value,
    nowMs: NOW,
    ...over,
  });

describe("constantTimeEqual", () => {
  it("compares equal and unequal strings", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
  });

  it("returns false, not an exception, for different lengths and non-ASCII input", () => {
    // Same UTF-16 length as "abcd", different byte length: the old helper
    // passed its length check and then threw inside timingSafeEqual.
    expect(constantTimeEqual("abcd", "abcé")).toBe(false);
    expect(constantTimeEqual("abcd", "ab")).toBe(false);
    expect(constantTimeEqual("é", "é")).toBe(true);
  });
});

describe("admin unlock cookie value", () => {
  it("round-trips for the account it was minted for", () => {
    expect(verify(mint())).toBe(true);
  });

  it("does not contain the admin token", () => {
    expect(mint()).not.toContain(SECRET);
  });

  it("is rejected for a different account", () => {
    expect(verify(mint(), { userId: BOB })).toBe(false);
    expect(verify(mint({ userId: BOB }))).toBe(false);
  });

  it("is rejected once expired, on the server's clock", () => {
    const value = mint({ expiresAtMs: NOW + HOUR });
    expect(verify(value, { nowMs: NOW + HOUR - 1000 })).toBe(true);
    expect(verify(value, { nowMs: NOW + HOUR })).toBe(false);
    expect(verify(value, { nowMs: NOW + 9 * HOUR })).toBe(false);
  });

  it("is rejected after the admin token is rotated", () => {
    expect(verify(mint(), { secret: SECRET + "-rotated" })).toBe(false);
  });

  it("is rejected when any field is edited", () => {
    const [version, expiry, userId, mac] = mint().split(".");
    const later = String(Number(expiry) + 86_400);
    expect(verify([version, later, userId, mac].join("."))).toBe(false);
    expect(verify([version, expiry, BOB, mac].join("."), { userId: BOB })).toBe(
      false
    );
    expect(verify(["v2", expiry, userId, mac].join("."))).toBe(false);
    expect(verify([version, expiry, userId, mac + "A"].join("."))).toBe(false);
  });

  it("accepts the value the regression harness mints", () => {
    // The harness re-implements minting in plain JS. If it drifted from the
    // app, every admin page would be captured as the unlock form on both
    // sides and the comparison would pass without having looked at them.
    const args = { secret: SECRET, userId: ALICE, expiresAtMs: NOW + HOUR };
    expect(signedUnlockValue(args)).toBe(mintAdminUnlockValue(args));
    expect(verify(signedUnlockValue(args))).toBe(true);
  });

  it("rejects the old format (the raw token) and malformed values", () => {
    expect(verify(SECRET)).toBe(false);
    expect(verify("")).toBe(false);
    expect(verify("v1..")).toBe(false);
    expect(verify("v1.notanumber." + ALICE + ".x")).toBe(false);
    expect(verify("a.b.c.d.e")).toBe(false);
    expect(verify("é".repeat(40))).toBe(false);
  });
});
