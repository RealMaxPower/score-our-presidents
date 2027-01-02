// Where to send someone after they sign in.
//
// The value comes from the query string (`/sign-in?callbackUrl=…`), so anyone
// can put anything there and send the link to someone else. Only a path on
// this site is accepted. Anything else — another site, a `javascript:` URL,
// something a browser would read as another host — becomes the fallback.

const BASE = "https://this-site.invalid";

export function safeCallbackPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2000) {
    return fallback;
  }
  // One leading slash. "//host" and "/\host" name another site to a browser.
  if (!value.startsWith("/") || value.startsWith("//")) return fallback;
  // Browsers treat "\" as "/" and drop tabs and newlines inside URLs.
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return fallback;

  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;

  // Back to the sign-in page would loop; an API route is not a page.
  const path = url.pathname;
  if (path === "/sign-in" || path.startsWith("/sign-in/") || path.startsWith("/api/")) {
    return fallback;
  }

  // Check what is returned, not only what came in. Parsing removes dot
  // segments, so "/.//evil.example" has the pathname "//evil.example", which
  // a browser reads as another site although the input passed every test
  // above. The result must still be a single-slash path, and must parse back
  // to this site and to itself.
  const result = path + url.search + url.hash;
  if (!result.startsWith("/") || result.startsWith("//")) return fallback;
  let again: URL;
  try {
    again = new URL(result, BASE);
  } catch {
    return fallback;
  }
  if (again.origin !== BASE || again.pathname !== path) return fallback;
  return result;
}
