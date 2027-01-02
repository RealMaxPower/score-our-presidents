// Privacy scrubbing shared by every Sentry runtime (browser, Node, Edge).
//
// `sendDefaultPii: false` is NOT enough on the server. Measured against
// @sentry/nextjs 10.75.2 by running `next start` with a loopback collector as
// the DSN: with that flag off, error events AND sampled transactions carried
//   - the raw `Cookie` header and a parsed cookie map (session token, admin
//     unlock cookie),
//   - the `Authorization` and `Referer` headers,
//   - full query strings (in the request URL, in span attributes, and in the
//     `nextjs.request_path` context that the `onRequestError` hook records).
// With the SDK's own HTTP instrumentation (seen in a standalone Node probe,
// not under Next) it also attached the visitor's address as `http.client_ip`
// and server console output as breadcrumbs, which can include email
// addresses (see lib/emails/send.ts).
// The SDK only strips IP *headers* from `event.request`. So everything that
// leaves goes through the allow-lists below instead: we keep the error, the
// path, the method and the browser string, and drop the rest.
//
// What app/privacy promises: no cookies, no authorization headers, no query
// strings, no visitor IP, no page contents. lib/__tests__/sentry-scrub.test.ts
// pins that against the real SDK pipeline.
//
// Not covered, and not coverable here: free text. An exception message can
// still quote a URL or an address.
//
// Pure module: no runtime imports, safe to load in the browser bundle.

import type { Breadcrumb, Event } from "@sentry/nextjs";

const stripQuery = (url: string) => url.split(/[?#]/)[0];

type Attributes = Record<string, unknown>;

// The only request header worth keeping. Cookie and Authorization carry
// credentials; Referer can carry a full URL; the rest is noise.
const KEPT_HEADER = "user-agent";
const KEPT_HEADER_ATTRIBUTE = "http.request.header.user_agent";

// Span/trace attributes that hold a URL: keep the path, drop the query.
const URL_ATTRIBUTE_KEYS = new Set(["url", "url.full", "http.url", "http.target"]);

// Span/trace attributes dropped outright: query strings and the visitor's
// network address.
const DROPPED_ATTRIBUTE_KEYS = new Set([
  "http.query",
  "http.fragment",
  "url.query",
  "url.fragment",
  "http.client_ip",
  "client.address",
  "net.peer.ip",
  "net.sock.peer.addr",
  "network.peer.address",
  "user.ip_address",
]);

function scrubAttributes(data: Attributes | undefined): void {
  if (!data) return;
  for (const key of Object.keys(data)) {
    const isHeader =
      key.startsWith("http.request.header.") ||
      key.startsWith("http.response.header.");
    if (
      (isHeader && key !== KEPT_HEADER_ATTRIBUTE) ||
      DROPPED_ATTRIBUTE_KEYS.has(key)
    ) {
      delete data[key];
      continue;
    }
    const value = data[key];
    if (URL_ATTRIBUTE_KEYS.has(key) && typeof value === "string") {
      data[key] = stripQuery(value);
    }
  }
}

function scrubRequest(request: NonNullable<Event["request"]>): void {
  if (request.url) request.url = stripQuery(request.url);
  delete request.query_string;
  delete request.cookies;
  delete request.data;
  delete request.env;
  const headers = request.headers;
  if (headers) {
    const uaKey = Object.keys(headers).find(
      (k) => k.toLowerCase() === KEPT_HEADER
    );
    request.headers = uaKey ? { [uaKey]: headers[uaKey] } : undefined;
  }
}

/**
 * Drop console breadcrumbs and strip query strings from navigation / request
 * breadcrumbs. Used as `beforeBreadcrumb`, and again by `scrubEvent` so an
 * event can never leave with an unscrubbed crumb attached.
 */
export function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb | null {
  // Console output can contain anything; don't ship it.
  if (crumb.category === "console") return null;
  const data = crumb.data;
  if (data) {
    for (const key of ["url", "from", "to"]) {
      const value = data[key];
      if (typeof value === "string") data[key] = stripQuery(value);
    }
    delete data["http.query"];
    delete data["http.fragment"];
  }
  return crumb;
}

/**
 * Scrub an outgoing error or transaction event in place. Used as both
 * `beforeSend` and `beforeSendTransaction`.
 */
export function scrubEvent<T extends Event>(event: T): T {
  if (event.request) scrubRequest(event.request);
  if (event.user) delete event.user.ip_address;

  // `Sentry.captureRequestError` (instrumentation.ts) records the request
  // path with its query string still attached.
  const next = event.contexts?.nextjs;
  if (next && typeof next.request_path === "string") {
    next.request_path = stripQuery(next.request_path);
  }

  scrubAttributes(event.contexts?.trace?.data);
  for (const span of event.spans ?? []) {
    scrubAttributes(span.data);
    if (span.description && span.op?.startsWith("http")) {
      span.description = stripQuery(span.description);
    }
  }

  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs
      .map(scrubBreadcrumb)
      .filter((crumb): crumb is Breadcrumb => crumb !== null);
  }
  return event;
}

/**
 * Spread into every `Sentry.init` call (client, server, edge) so the three
 * runtimes cannot drift apart.
 */
export const sentryPrivacyOptions = {
  sendDefaultPii: false,
  beforeSend: scrubEvent,
  beforeSendTransaction: scrubEvent,
  beforeBreadcrumb: scrubBreadcrumb,
};
