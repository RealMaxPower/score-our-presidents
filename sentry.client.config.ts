// Client-side Sentry init, loaded by instrumentation-client.ts only when
// NEXT_PUBLIC_SENTRY_DSN is set. We deliberately read NEXT_PUBLIC_SENTRY_DSN
// (not SENTRY_DSN) so browser reporting stays off unless explicitly opted in
// with Vercel env.
//
// Privacy (see app/privacy): no PII, no session replay, no tracing, no
// release-health sessions; nothing is sent unless an error occurs. Reports
// carry the error, page and in-site request paths without query strings,
// and the browser, and are relayed via our server, never sent to Sentry
// from the visitor's browser directly.

import * as Sentry from "@sentry/nextjs";
import { sentryPrivacyOptions } from "./lib/sentry-scrub";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    // Relay through our own server (app/api/sentry-tunnel) so Sentry never
    // receives the visitor's IP address or the location derived from it.
    tunnel: "/api/sentry-tunnel",
    // Vercel's environment (preview vs production); NODE_ENV is "production"
    // on every Vercel build, which tagged preview errors as production.
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV,
    tracesSampleRate: 0,
    // Session replay disabled — extra CSP surface (`worker-src 'self' blob:`,
    // `media-src`) and ongoing cost. Enable per-page later if needed.
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    // No PII; strips cookies, headers other than the browser string, query
    // strings and console breadcrumbs. Shared with the server and edge
    // configs: see lib/sentry-scrub.ts.
    ...sentryPrivacyOptions,
    // Send nothing unless an error happens: drop release-health sessions
    // (an envelope on every page load) and the locale/timezone context.
    integrations: (defaults) =>
      defaults.filter(
        (i) => i.name !== "BrowserSession" && i.name !== "CultureContext"
      ),
  });
}
