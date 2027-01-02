// Edge-runtime Sentry init. Same shape as server but the SDK strips
// Node-only integrations automatically.

import * as Sentry from "@sentry/nextjs";
import { sentryPrivacyOptions } from "./lib/sentry-scrub";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  // See sentry.server.config.ts.
  environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
  tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 0,
  // See sentry.server.config.ts: these scrubbers, not `sendDefaultPii`, are
  // what keep cookies, credentials and query strings out of events.
  ...sentryPrivacyOptions,
});
