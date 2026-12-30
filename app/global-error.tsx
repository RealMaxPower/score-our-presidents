"use client";

// Last-resort error screen, shown when the root layout itself fails. The
// route-level boundary (app/error.tsx) renders inside that layout, so it
// cannot help there, and without this file the visitor got the framework's
// bare 500 page.
//
// It replaces the whole document: it must render its own <html> and <body>,
// and the site's stylesheet is not loaded, so the styles are inline.

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  const digest =
    typeof error === "object" && error !== null && "digest" in error
      ? String((error as { digest?: unknown }).digest ?? "")
      : "";

  return (
    <html lang="en">
      <head>
        <title>Something went wrong</title>
      </head>
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "rgb(250 250 245)",
          color: "rgb(26 26 46)",
          fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
        }}
      >
        <main style={{ maxWidth: "34rem", padding: "2rem", textAlign: "center" }}>
          <h1 style={{ fontSize: "2rem", lineHeight: 1.2, margin: 0 }}>
            We couldn&rsquo;t load the site just now
          </h1>
          <p style={{ fontSize: "1.125rem", lineHeight: 1.6, color: "rgb(58 58 78)" }}>
            This is usually brief. Give it a moment and try again.
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              marginTop: "1rem",
              padding: "0.65rem 1.5rem",
              border: 0,
              borderRadius: "9999px",
              background: "rgb(180 83 9)",
              color: "white",
              fontSize: "0.875rem",
              fontFamily: "ui-sans-serif, system-ui, sans-serif",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
          {digest && (
            <p
              style={{
                marginTop: "2rem",
                fontSize: "0.7rem",
                letterSpacing: "0.18em",
                textTransform: "uppercase",
                color: "rgb(58 58 78)",
                fontFamily: "ui-sans-serif, system-ui, sans-serif",
              }}
            >
              Reference: {digest}
            </p>
          )}
        </main>
      </body>
    </html>
  );
}
