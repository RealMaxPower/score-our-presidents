// Account deletion finds the sign-in identity with a case-insensitive filter,
// which Postgres evaluates as a pattern. These are the cases that filter gets
// wrong and withExactEmail() must get right.

import { describe, expect, it } from "vitest";
import { withExactEmail } from "../email-match";

const rows = (...emails: Array<string | null>) => emails.map((email, i) => ({ id: `u${i}`, email }));
const kept = (email: string, ...candidates: Array<string | null>) =>
  withExactEmail(rows(...candidates), email).map((r) => r.email);

describe("withExactEmail", () => {
  it("keeps the same address in any letter case", () => {
    expect(kept("alex@example.com", "alex@example.com", "Alex@Example.COM")).toEqual([
      "alex@example.com",
      "Alex@Example.COM",
    ]);
    expect(kept("Alex@Example.com", "alex@example.com")).toEqual(["alex@example.com"]);
  });

  it("does not treat _ as a wildcard", () => {
    // ILIKE 'a_b@example.com' matches all four.
    expect(
      kept("a_b@example.com", "a_b@example.com", "axb@example.com", "a.b@example.com", "A_B@example.com")
    ).toEqual(["a_b@example.com", "A_B@example.com"]);
  });

  it("does not treat % as a wildcard", () => {
    expect(kept("pct%x@example.com", "pct%x@example.com", "pctANYTHINGx@example.com")).toEqual([
      "pct%x@example.com",
    ]);
    expect(kept("%@example.com", "alex@example.com", "max@example.com")).toEqual([]);
  });

  it("ignores rows without an email", () => {
    expect(kept("alex@example.com", null, "alex@example.com")).toEqual(["alex@example.com"]);
  });

  it("returns nothing when nothing matches exactly", () => {
    expect(kept("alex@example.com", "alexa@example.com", "alex@example.org")).toEqual([]);
  });
});
