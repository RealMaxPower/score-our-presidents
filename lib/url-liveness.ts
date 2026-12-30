// Pure URL-liveness checking — no database dependency.
//
// Extracted from lib/url-verification.ts so a YAML-native tool (scripts/
// verify-urls.ts) can reuse the exact fetch/escalation/SSRF logic WITHOUT
// importing the Prisma client that url-verification.ts instantiates at module
// load. lib/url-verification.ts re-exports these symbols, so existing importers
// are unaffected.
//
// "Liveness" here means only: does the URL resolve to a 2xx response? It says
// nothing about whether the page supports any particular claim. Treat a 2xx on
// a bare origin (e.g. https://www.congress.gov/) with suspicion — see
// `urlDepth()` and the `shallow` classification in scripts/verify-urls.ts.

import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { isPublicHttpUrl, isPublicIpAddress } from "./user-scores";

// Default identifying UA — preferred so server logs can attribute traffic.
export const IDENTIFIED_UA =
  "ScoreOurPresidents-URLVerifier/1.0 (+https://www.scoreourpresidents.org/methodology)";
// Browser-spoof UA used only as last-ditch retry when an anti-bot WAF
// (Cloudflare, Akamai, federal sites with strict UA filters) returns
// 403/406/429/503 to our identified bot.
export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
export const REQUEST_TIMEOUT_MS = 10_000;
export const MAX_REDIRECTS = 5;

// HTTP statuses that smell like "your bot was blocked, not your URL was bad."
// Worth retrying with a browser-like UA before declaring failure.
export const ANTIBOT_STATUSES = new Set([401, 403, 406, 429, 503]);

export type VerificationOutcome = "verified" | "failed";

export interface VerifyResult {
  outcome: VerificationOutcome;
  httpStatus?: number;
  errorKind?:
    | "timeout"
    | "dns"
    | "tls"
    | "ssrf-blocked"
    | "too-many-redirects"
    | "client-error"
    | "server-error"
    | "fetch-error";
  errorMessage?: string;
}

/**
 * Verify one URL. Three-stage escalation:
 *   1. HEAD with identifying UA (cheap, attributable)
 *   2. GET with identifying UA + Range header (some servers 405 on HEAD)
 *   3. GET with browser UA (last-ditch for anti-bot WAFs returning 403/429/etc)
 *
 * Each stage has its own timeout. SSRF-blocked URLs short-circuit, whether
 * the URL itself, a hostname's resolved address, or a redirect hop is the
 * problem (see fetchOnce).
 */
export async function verifyOne(
  url: string,
  deps?: FetchDeps
): Promise<VerifyResult> {
  if (!isPublicHttpUrl(url)) {
    return {
      outcome: "failed",
      errorKind: "ssrf-blocked",
      errorMessage: "URL targets a non-public or non-http(s) host",
    };
  }

  const head = await fetchOnce(url, "HEAD", IDENTIFIED_UA, deps);
  if (head.outcome === "verified") return head;

  // HEAD-method rejection or network error → escalate to GET with same UA
  const retryAsGet =
    head.errorKind === "client-error" || head.errorKind === "fetch-error";
  if (retryAsGet) {
    const getIdentified = await fetchOnce(url, "GET", IDENTIFIED_UA, deps);
    if (getIdentified.outcome === "verified") return getIdentified;
    // Anti-bot block → escalate UA. Otherwise return the GET result as-is.
    if (
      getIdentified.httpStatus &&
      ANTIBOT_STATUSES.has(getIdentified.httpStatus)
    ) {
      const getBrowser = await fetchOnce(url, "GET", BROWSER_UA, deps);
      return getBrowser;
    }
    return getIdentified;
  }

  // HEAD returned a real server response (e.g. 500) — try browser UA only
  // if it smells like anti-bot. Otherwise stop here.
  if (head.httpStatus && ANTIBOT_STATUSES.has(head.httpStatus)) {
    const getBrowser = await fetchOnce(url, "GET", BROWSER_UA, deps);
    return getBrowser;
  }
  return head;
}

/** The part of a response the verifier uses. */
export interface HopResponse {
  status: number;
  location: string | null;
}

/** What fetchOnce needs from the outside world; replaceable in tests. */
export interface FetchDeps {
  request: (
    url: string,
    init: { method: "HEAD" | "GET"; headers: Record<string, string>; signal: AbortSignal }
  ) => Promise<HopResponse>;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Error code used when a hostname resolves to an address we will not connect to. */
export const NON_PUBLIC_ADDRESS = "ERR_NON_PUBLIC_ADDRESS";

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number
) => void;

/**
 * DNS lookup for the verifier's connections: resolves the hostname and
 * refuses unless every address it resolves to is public.
 *
 * It is passed to the HTTP client as its `lookup`, so the addresses that are
 * checked are the addresses that are connected to. A separate "resolve, check,
 * then let the client resolve again" leaves a gap in which the hostname can
 * change its answer (DNS rebinding); here there is one resolution.
 */
export function publicOnlyLookup(
  hostname: string,
  options: LookupOptions,
  callback: LookupCallback
): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) {
      callback(err, [], 0);
      return;
    }
    if (addresses.length === 0 || addresses.some((a) => !isPublicIpAddress(a.address))) {
      const blocked: NodeJS.ErrnoException = new Error(
        `${hostname} resolves to a non-public address`
      );
      blocked.code = NON_PUBLIC_ADDRESS;
      callback(blocked, [], 0);
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

function abortError(): Error {
  return Object.assign(new Error("The operation was aborted"), {
    name: "AbortError",
    code: "ABORT_ERR",
  });
}

/**
 * One HTTP(S) request over a fresh connection made through publicOnlyLookup.
 *
 * The promise settles on every way a request can end: a response, a protocol
 * upgrade, an error, the connection closing with no response, or the caller's
 * abort. The verifier's timeout is that abort, so it must not depend on the
 * request still being in a state that reports errors.
 *
 * `lookup` is a parameter only so tests can reach a server on loopback.
 */
export function nodeRequest(
  url: string,
  init: { method: "HEAD" | "GET"; headers: Record<string, string>; signal: AbortSignal },
  lookup: typeof publicOnlyLookup = publicOnlyLookup
): Promise<HopResponse> {
  return new Promise((resolve, reject) => {
    if (init.signal.aborted) {
      reject(abortError());
      return;
    }
    const target = new URL(url);
    const client = target.protocol === "https:" ? https : http;

    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      init.signal.removeEventListener("abort", onAbort);
      finish();
    };

    const req = client.request(
      target,
      {
        method: init.method,
        headers: init.headers,
        lookup,
        // No connection reuse: every request resolves and checks again.
        agent: false,
      },
      (res) => {
        const location = res.headers.location ?? null;
        // Only the status line and headers are needed.
        res.destroy();
        settle(() => resolve({ status: res.statusCode ?? 0, location }));
      }
    );

    function onAbort() {
      req.destroy();
      settle(() => reject(abortError()));
    }
    init.signal.addEventListener("abort", onAbort, { once: true });

    // A 101 never reaches the response callback.
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      settle(() => resolve({ status: res.statusCode ?? 101, location: null }));
    });
    req.on("error", (err) => settle(() => reject(err)));
    req.on("close", () =>
      settle(() => reject(new Error("connection closed without a response")))
    );
    req.end();
  });
}

const defaultDeps: FetchDeps = { request: nodeRequest };

/**
 * Classify a thrown request error. The reason code is on the error itself
 * (node:http) or on `err.cause` (fetch).
 */
export function classifyFetchError(err: unknown): VerifyResult {
  const name = err instanceof Error ? err.name : "";
  const cause = (err as { cause?: unknown } | null)?.cause;
  const causeObj = typeof cause === "object" && cause !== null ? cause : undefined;
  const code = String(
    (err as { code?: unknown } | null)?.code ??
      (causeObj as { code?: unknown } | undefined)?.code ??
      ""
  );
  const causeMessage = String((causeObj as { message?: unknown } | undefined)?.message ?? "");
  const message = [err instanceof Error ? err.message : String(err), causeMessage]
    .filter(Boolean)
    .join(": ");
  const lower = message.toLowerCase();

  if (code === NON_PUBLIC_ADDRESS) {
    return { outcome: "failed", errorKind: "ssrf-blocked", errorMessage: message };
  }
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    code === "ABORT_ERR" ||
    lower.includes("aborted")
  ) {
    return {
      outcome: "failed",
      errorKind: "timeout",
      errorMessage: `Timed out after ${REQUEST_TIMEOUT_MS}ms`,
    };
  }
  if (
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    lower.includes("enotfound") ||
    lower.includes("getaddrinfo")
  ) {
    return { outcome: "failed", errorKind: "dns", errorMessage: message };
  }
  if (
    /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|UNABLE_TO_|SELF_SIGNED_)/.test(code) ||
    /\b(tls|ssl|certificate)\b/.test(lower)
  ) {
    return { outcome: "failed", errorKind: "tls", errorMessage: message };
  }
  return {
    outcome: "failed",
    errorKind: "fetch-error",
    errorMessage: code ? `${message} (${code})` : message,
  };
}

/**
 * One request, following at most MAX_REDIRECTS redirects by hand. Before
 * every hop the URL itself is checked (scheme, localhost, literal private
 * addresses), and the connection is made through publicOnlyLookup, which
 * refuses a hostname that resolves to a private address. A URL that passed
 * isPublicHttpUrl() when it was submitted can therefore not lead the verifier
 * to an internal address by redirecting or by how its name resolves.
 * The timeout covers the whole chain.
 */
export async function fetchOnce(
  url: string,
  method: "HEAD" | "GET",
  userAgent: string,
  deps: FetchDeps = defaultDeps
): Promise<VerifyResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      if (!isPublicHttpUrl(current)) {
        const reason = "URL targets a non-public or non-http(s) host";
        return {
          outcome: "failed",
          errorKind: "ssrf-blocked",
          errorMessage: hop === 0 ? reason : `Redirect blocked: ${reason}`,
        };
      }

      const res = await deps.request(current, {
        method,
        headers: {
          "User-Agent": userAgent,
          // Discourage cached redirects; we want the live URL state.
          "Cache-Control": "no-cache",
          // Browser-UA fallback also needs Accept/Accept-Language to look real
          // to picky WAFs. Cheap to include unconditionally.
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          ...(method === "GET" ? { Range: "bytes=0-0" } : {}),
        },
        signal: controller.signal,
      });

      const location = res.location;
      if (REDIRECT_STATUSES.has(res.status) && location) {
        if (hop >= MAX_REDIRECTS) {
          return {
            outcome: "failed",
            errorKind: "too-many-redirects",
            errorMessage: `More than ${MAX_REDIRECTS} redirects`,
          };
        }
        let next: string;
        try {
          next = new URL(location, current).toString();
        } catch {
          return {
            outcome: "failed",
            httpStatus: res.status,
            errorKind: "fetch-error",
            errorMessage: `${method} returned ${res.status} with an unusable Location`,
          };
        }
        current = next;
        continue;
      }

      // 2xx, including 206 Partial Content from our Range request.
      if (res.status >= 200 && res.status < 300) {
        return { outcome: "verified", httpStatus: res.status };
      }
      if (res.status >= 400 && res.status < 500) {
        return {
          outcome: "failed",
          httpStatus: res.status,
          errorKind: "client-error",
          errorMessage: `${method} returned ${res.status}`,
        };
      }
      return {
        outcome: "failed",
        httpStatus: res.status,
        errorKind: "server-error",
        errorMessage: `${method} returned ${res.status}`,
      };
    }
  } catch (err) {
    return classifyFetchError(err);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Path depth of an http(s) URL, used to distinguish a real deep link from a
 * bare homepage. Returns 0 for an origin with no path ("/" or empty), and the
 * number of non-empty path segments otherwise.
 *
 *   https://www.congress.gov/            → 0  (shallow — liveness is near-meaningless)
 *   https://www.congress.gov/bill/74     → 2  (deep link)
 *
 * Returns -1 if the string is not a parseable http(s) URL.
 */
export function urlDepth(url: string): number {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return -1;
    const segments = u.pathname.split("/").filter((s) => s.length > 0);
    return segments.length;
  } catch {
    return -1;
  }
}
