import { describe, expect, it } from "vitest";
import { safeCallbackPath } from "../safe-redirect";

describe("safeCallbackPath", () => {
  it.each([
    ["/", "/"],
    ["/me/weights", "/me/weights"],
    ["/president/gerald_ford?tab=1#cat-3", "/president/gerald_ford?tab=1#cat-3"],
    ["/?lens=progressive", "/?lens=progressive"],
    // Encoded slashes stay inside the path.
    ["/%2F%2Fevil.example", "/%2F%2Fevil.example"],
  ])("keeps a path on this site: %s", (input, expected) => {
    expect(safeCallbackPath(input)).toBe(expected);
  });

  it.each([
    ["another site", "https://evil.example/"],
    ["another site, no scheme", "//evil.example/x"],
    ["backslash host", "/\\evil.example"],
    ["backslash later", "/a\\..\\evil"],
    ["script URL", "javascript:alert(1)"],
    ["data URL", "data:text/html,<script>alert(1)</script>"],
    ["tab hiding a second slash", "/\t/evil.example"],
    ["newline", "/a\nb"],
    ["dot segment hiding a second slash", "/.//evil.example"],
    ["parent segment hiding a second slash", "/a/..//evil.example"],
    ["encoded dot segment hiding a second slash", "/%2e//evil.example"],
    ["encoded parent segment hiding a second slash", "/a/%2e%2e//evil.example/x?y=1#z"],
    ["several dot segments", "/././/evil.example"],
    ["no leading slash", "me/weights"],
    ["empty", ""],
    ["the sign-in page itself", "/sign-in?callbackUrl=/me"],
    ["under the sign-in page", "/sign-in/x"],
    ["an API route", "/api/auth/signout"],
    ["very long", "/" + "a".repeat(3000)],
  ])("falls back for %s", (_label, input) => {
    expect(safeCallbackPath(input)).toBe("/");
  });

  it("falls back for values that are not a string", () => {
    for (const value of [undefined, null, 5, ["/a", "/b"], { path: "/a" }]) {
      expect(safeCallbackPath(value)).toBe("/");
    }
  });

  it("dot segments cannot leave the site", () => {
    expect(safeCallbackPath("/a/../../b")).toBe("/b");
  });

  it("whatever it returns is a path on this site", () => {
    const pieces = ["/", "//", ".", "..", "%2e", "%2E%2e", "a", "evil.example", "\\", "?", "#", "@", ":", "%2f", " "];
    let state = 7;
    const next = () => (state = (state * 1103515245 + 12345) % 2147483648);
    for (let i = 0; i < 20000; i++) {
      let input = "/";
      const length = 1 + (next() % 7);
      for (let j = 0; j < length; j++) input += pieces[next() % pieces.length];
      const out = safeCallbackPath(input);
      expect(out.startsWith("/") && !out.startsWith("//"), `${input} → ${out}`).toBe(true);
      expect(out.includes("\\"), `${input} → ${out}`).toBe(false);
      expect(new URL(out, "https://here.example").origin, `${input} → ${out}`).toBe("https://here.example");
    }
  });

  it("uses the fallback it is given", () => {
    expect(safeCallbackPath("https://evil.example", "/me")).toBe("/me");
  });
});
