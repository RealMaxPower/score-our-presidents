// Constant-time string comparison for secrets.
//
// `crypto.timingSafeEqual` throws when its inputs differ in byte length, and
// a plain `a.length !== b.length` pre-check compares UTF-16 code units, not
// bytes: "é".length is 1 but it encodes to 2 bytes, so a non-ASCII guess of
// the right character count used to throw (a 500, and no audit entry).
// Hashing both sides first gives equal-length inputs whatever was submitted,
// and stops the comparison's timing from depending on the secret's length.

import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) =>
  createHash("sha256").update(value, "utf8").digest();

export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}
