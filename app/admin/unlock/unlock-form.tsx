"use client";

import { useState, useTransition } from "react";
import { NETWORK_ERROR, failureMessage } from "@/lib/request-errors";

export function UnlockForm() {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      let res: Response;
      try {
        res = await fetch("/api/admin/unlock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
      } catch {
        // No response at all. Without this the rejection escaped the
        // transition and replaced the page with the error screen.
        setError(NETWORK_ERROR);
        return;
      }
      if (!res.ok) {
        const data: unknown = await res.json().catch(() => null);
        setError(
          res.status === 401 ? "Token did not match." : failureMessage(res.status, data)
        );
        return;
      }
      // Hard nav so the locked layout re-runs server-side and picks up
      // the new cookie state, identical to the sign-in / sign-out fix.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- hard nav is intentional (see above)
      window.location.assign("/admin");
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block">
        <span className="text-[11px] uppercase tracking-[0.18em] text-charcoal-700">
          Admin token
        </span>
        <input
          type="password"
          required
          autoComplete="off"
          autoFocus
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="mt-1 w-full bg-cream-100 border border-stone-300/60 rounded-xs px-3 py-2 text-sm font-mono focus:outline-hidden focus:border-rust-700"
          placeholder="paste token"
        />
      </label>
      <button
        type="submit"
        disabled={pending || token.length === 0}
        className="inline-flex items-center bg-rust-700 hover:bg-rust-800 text-cream-50 text-[11px] uppercase tracking-[0.18em] font-semibold px-4 py-2 rounded-xs disabled:opacity-50"
      >
        {pending ? "Unlocking…" : "Unlock"}
      </button>
      {error && (
        <p className="text-xs text-rust-700 leading-relaxed">{error}</p>
      )}
    </form>
  );
}
