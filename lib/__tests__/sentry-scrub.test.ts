import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Sentry from "@sentry/nextjs";
import type { Breadcrumb, Event } from "@sentry/nextjs";
import {
  scrubBreadcrumb,
  scrubEvent,
  sentryPrivacyOptions,
} from "../sentry-scrub";

// Obviously fake values. Each one must never appear in anything sent.
const SECRETS = {
  adminToken: "FAKE_ADMIN_UNLOCK_VALUE",
  sessionJwt: "FAKE_SESSION_JWT_VALUE",
  bearer: "Bearer fake-api-credential",
  visitorIp: "203.0.113.9",
  queryValue: "visitor%40example.com",
  bodyValue: "typed-into-a-form@example.com",
  loggedAddress: "recipient@example.com",
  refererQuery: "ref-token=abc",
} as const;

const COOKIE_HEADER = `psf_admin_unlock=${SECRETS.adminToken}; authjs.session-token=${SECRETS.sessionJwt}`;
const QUERY = `email=${SECRETS.queryValue}&lens=progressive`;
const USER_AGENT = "TestBrowser/1.0";

/** What the server SDK puts on the scope for an incoming request. */
function dirtyRequest() {
  return {
    method: "POST",
    url: `https://site.example/api/votes?${QUERY}`,
    query_string: QUERY,
    data: JSON.stringify({ email: SECRETS.bodyValue }),
    cookies: {
      psf_admin_unlock: SECRETS.adminToken,
      "authjs.session-token": SECRETS.sessionJwt,
    },
    headers: {
      cookie: COOKIE_HEADER,
      authorization: SECRETS.bearer,
      referer: `https://site.example/president/x?${SECRETS.refererQuery}`,
      "x-forwarded-for": SECRETS.visitorIp,
      "user-agent": USER_AGENT,
      "content-type": "application/json",
    },
  };
}

/** Span attributes the SDK's HTTP instrumentation was observed to attach. */
function dirtyAttributes(): Record<string, string | number> {
  return {
    "http.method": "POST",
    "url.path": "/api/votes",
    "url.full": `https://site.example/api/votes?${QUERY}`,
    "http.url": `https://site.example/api/votes?${QUERY}`,
    "http.target": `/api/votes?${QUERY}`,
    url: `https://site.example/api/votes?${QUERY}`,
    "http.query": QUERY,
    "http.client_ip": SECRETS.visitorIp,
    "net.peer.ip": SECRETS.visitorIp,
    "http.user_agent": USER_AGENT,
    "http.request.header.cookie.psf_admin_unlock": SECRETS.adminToken,
    "http.request.header.cookie.authjs.session_token": SECRETS.sessionJwt,
    "http.request.header.authorization": SECRETS.bearer,
    "http.request.header.referer": `https://site.example/x?${SECRETS.refererQuery}`,
    "http.request.header.user_agent": USER_AGENT,
    "http.response.header.set_cookie": `psf_admin_unlock=${SECRETS.adminToken}`,
    "http.response.status_code": 200,
  };
}

function expectNoSecrets(value: unknown) {
  const json = JSON.stringify(value);
  for (const [name, secret] of Object.entries(SECRETS)) {
    expect(json, `leaked ${name}`).not.toContain(secret);
  }
}

describe("scrubEvent", () => {
  it("keeps method, path and browser string; drops everything else on the request", () => {
    const event: Event = { request: dirtyRequest() };
    scrubEvent(event);

    expect(event.request).toEqual({
      method: "POST",
      url: "https://site.example/api/votes",
      headers: { "user-agent": USER_AGENT },
    });
    expectNoSecrets(event);
  });

  it("matches the browser SDK's header casing too", () => {
    const event: Event = {
      request: {
        url: "https://site.example/?lens=x#top",
        headers: { "User-Agent": USER_AGENT, Referer: "https://a.example/?q=1" },
      },
    };
    scrubEvent(event);

    expect(event.request).toEqual({
      url: "https://site.example/",
      headers: { "User-Agent": USER_AGENT },
    });
  });

  it("leaves no headers object when there is no user agent", () => {
    const event: Event = {
      request: { headers: { cookie: COOKIE_HEADER } },
    };
    scrubEvent(event);

    expect(event.request?.headers).toBeUndefined();
  });

  it("strips the query from the Next.js request-path context and drops a user IP", () => {
    const event: Event = {
      user: { id: "u1", ip_address: SECRETS.visitorIp },
      contexts: {
        nextjs: {
          request_path: `/president/x?${QUERY}`,
          router_kind: "App Router",
          router_path: "/president/[slug]",
          route_type: "render",
        },
      },
    };
    scrubEvent(event);

    expect(event.user).toEqual({ id: "u1" });
    expect(event.contexts?.nextjs).toEqual({
      request_path: "/president/x",
      router_kind: "App Router",
      router_path: "/president/[slug]",
      route_type: "render",
    });
    expectNoSecrets(event);
  });

  it("scrubs trace and span attributes on transactions", () => {
    const event: Event = {
      type: "transaction",
      contexts: { trace: { trace_id: "t", span_id: "s", data: dirtyAttributes() } },
      spans: [
        {
          span_id: "c",
          trace_id: "t",
          start_timestamp: 0,
          op: "http.client",
          description: `GET https://api.example/items?${QUERY}`,
          data: dirtyAttributes(),
        },
      ],
    };
    scrubEvent(event);

    const expected = {
      "http.method": "POST",
      "url.path": "/api/votes",
      "url.full": "https://site.example/api/votes",
      "http.url": "https://site.example/api/votes",
      "http.target": "/api/votes",
      url: "https://site.example/api/votes",
      "http.user_agent": USER_AGENT,
      "http.request.header.user_agent": USER_AGENT,
      "http.response.status_code": 200,
    };
    expect(event.contexts?.trace?.data).toEqual(expected);
    expect(event.spans?.[0]?.data).toEqual(expected);
    expect(event.spans?.[0]?.description).toBe("GET https://api.example/items");
    expectNoSecrets(event);
  });

  it("re-scrubs breadcrumbs already attached to the event", () => {
    const event: Event = {
      breadcrumbs: [
        { category: "console", message: `sent to ${SECRETS.loggedAddress}` },
        { category: "http", data: { url: `https://api.example/x?${QUERY}` } },
      ],
    };
    scrubEvent(event);

    expect(event.breadcrumbs).toEqual([
      { category: "http", data: { url: "https://api.example/x" } },
    ]);
  });

  it("passes through an event with nothing to scrub", () => {
    const event: Event = { message: "plain", level: "error" };
    expect(scrubEvent(event)).toBe(event);
    expect(event).toEqual({ message: "plain", level: "error" });
  });
});

describe("scrubBreadcrumb", () => {
  it("drops console breadcrumbs", () => {
    const crumb: Breadcrumb = {
      category: "console",
      message: `[email] failed to ${SECRETS.loggedAddress}`,
    };
    expect(scrubBreadcrumb(crumb)).toBeNull();
  });

  it("strips query strings from request and navigation breadcrumbs", () => {
    expect(
      scrubBreadcrumb({
        category: "http",
        data: {
          url: `https://api.example/x?${QUERY}`,
          "http.query": `?${QUERY}`,
          "http.fragment": "#frag",
          status_code: 200,
        },
      })
    ).toEqual({
      category: "http",
      data: { url: "https://api.example/x", status_code: 200 },
    });

    expect(
      scrubBreadcrumb({
        category: "navigation",
        data: { from: `/?${QUERY}`, to: "/president/x#evidence" },
      })
    ).toEqual({
      category: "navigation",
      data: { from: "/", to: "/president/x" },
    });
  });
});

// The fixtures above only prove the scrubber does what it says. This block
// runs the real SDK pipeline (integrations, event processors, envelope
// building) with a fake transport, so an SDK upgrade that starts attaching
// something new in a place we don't scrub shows up here.
describe("sentryPrivacyOptions through the real SDK", () => {
  type Item = [{ type?: string }, unknown];
  // `Sentry.init` takes a union of per-runtime option types, so the transport
  // callback gets no contextual type; this is the envelope's outer shape.
  type EnvelopeShape = readonly [unknown, readonly unknown[]];
  const sent: Item[] = [];
  // What each hook was handed BEFORE scrubbing. If these stop containing the
  // secrets, the SDK no longer attaches them and this test has gone vacuous.
  const beforeScrub: string[] = [];
  // Only the parts we scrub: a whole transaction event holds live span
  // objects and cannot be serialized.
  const snapshot = (event: Event) =>
    JSON.stringify({
      request: event.request,
      nextjs: event.contexts?.nextjs,
      trace: event.contexts?.trace?.data,
      breadcrumbs: event.breadcrumbs,
    });

  beforeAll(async () => {
    Sentry.init({
      dsn: "https://public@example.invalid/1",
      tracesSampleRate: 1,
      transport: () => ({
        send: async (envelope: EnvelopeShape) => {
          for (const item of envelope[1]) sent.push(item as Item);
          return {};
        },
        flush: async () => true,
      }),
      ...sentryPrivacyOptions,
      beforeSend(event) {
        beforeScrub.push(snapshot(event));
        return sentryPrivacyOptions.beforeSend(event);
      },
      beforeSendTransaction(event) {
        beforeScrub.push(snapshot(event));
        return sentryPrivacyOptions.beforeSendTransaction(event);
      },
    });

    Sentry.withIsolationScope((scope) => {
      scope.setSDKProcessingMetadata({ normalizedRequest: dirtyRequest() });
      Sentry.addBreadcrumb({
        category: "console",
        message: `[email] failed to ${SECRETS.loggedAddress}`,
      });
      Sentry.addBreadcrumb({
        category: "http",
        data: { url: `https://api.example/x?${QUERY}` },
      });
      Sentry.startSpan(
        { name: "POST /api/votes", op: "http.server", attributes: dirtyAttributes() },
        () => {
          Sentry.captureException(new Error("probe"));
        }
      );
    });

    // The exact call instrumentation.ts makes from Next's `onRequestError`
    // hook: a second, separate route by which a request reaches an event.
    Sentry.withIsolationScope(() => {
      Sentry.captureRequestError(
        new Error("render probe"),
        {
          path: `/president/x?${QUERY}`,
          method: "GET",
          headers: {
            cookie: COOKIE_HEADER,
            authorization: SECRETS.bearer,
            "x-forwarded-for": SECRETS.visitorIp,
            "user-agent": USER_AGENT,
          },
        },
        {
          routerKind: "App Router",
          routePath: "/president/[slug]",
          routeType: "render",
        }
      );
    });
    await Sentry.flush(5000);
  });

  afterAll(async () => {
    await Sentry.close(2000);
  });

  it("is not vacuous: the SDK really attached the secrets before scrubbing", () => {
    const raw = beforeScrub.join("\n");
    expect(raw).toContain(SECRETS.adminToken);
    expect(raw).toContain(SECRETS.sessionJwt);
    expect(raw).toContain(SECRETS.visitorIp);
    expect(raw).toContain(`"request_path":"/president/x?${QUERY}"`);
  });

  it("sends an error event with no cookies, credentials, query strings or IP", () => {
    const errors = sent
      .filter(([header]) => header.type === "event")
      .map(([, payload]) => payload as Event);
    expect(errors).toHaveLength(2);
    const event = errors.find((e) => !e.contexts?.nextjs);

    expect(event?.request).toEqual({
      method: "POST",
      url: "https://site.example/api/votes",
      headers: { "user-agent": USER_AGENT },
    });
    expectNoSecrets(event);
  });

  it("sends an onRequestError event with the path only", () => {
    const event = sent
      .filter(([header]) => header.type === "event")
      .map(([, payload]) => payload as Event)
      .find((e) => e.contexts?.nextjs);

    expect(event?.contexts?.nextjs?.request_path).toBe("/president/x");
    expect(event?.request).toEqual({
      method: "GET",
      headers: { "user-agent": USER_AGENT },
    });
    expectNoSecrets(event);
  });

  it("sends a transaction with no cookies, credentials, query strings or IP", () => {
    const transactions = sent.filter(([header]) => header.type === "transaction");
    expect(transactions).toHaveLength(1);
    const event = transactions[0]![1] as Event;

    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.headers).toEqual({ "user-agent": USER_AGENT });
    expect(event.contexts?.trace?.data?.["http.user_agent"]).toBe(USER_AGENT);
    expectNoSecrets(event);
  });

  it("sends nothing else that carries a secret", () => {
    expectNoSecrets(sent);
  });
});
