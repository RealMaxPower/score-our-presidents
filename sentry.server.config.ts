// Server-side Sentry init. Imported by instrumentation.ts when SENTRY_DSN
// is set and the runtime is Node.

import * as Sentry from "@sentry/nextjs";
import { sentryPrivacyOptions } from "./lib/sentry-scrub";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  // Vercel's environment (preview vs production); NODE_ENV is "production"
  // on every Vercel build, which tagged preview errors as production.
  environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
  tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 0,
  // Don't send PII; this app's audit log already records actor identity
  // server-side with explicit consent semantics. `sendDefaultPii: false`
  // alone still sends the Cookie and Authorization headers and full query
  // strings, on errors AND on sampled transactions; the scrubbers in
  // lib/sentry-scrub.ts are what actually remove them.
  ...sentryPrivacyOptions,
  // Drop noisy framework errors that aren't actionable.
  ignoreErrors: ["NEXT_REDIRECT", "NEXT_NOT_FOUND"],
});
