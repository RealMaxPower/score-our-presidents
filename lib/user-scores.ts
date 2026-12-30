// User-submitted score validation + gating helpers.
//
// Submission gates (these block the API call):
//   - email_verified is required
//   - reputation ≥ MIN_REPUTATION_TO_SUBMIT
//   - submission carries ≥1 source URL with a claim
//
// The account-age check that used to live here at 7 days was dropped: the
// "wait a week before you can contribute" UX killed early engagement, and
// the other defenses (email-verify, per-IP rate limit on account creation,
// outlier detection with reputation discount, reputation floor) cover the
// brigading threat model adequately.
//
// Note: aggregation-time still has a 24h cutoff in `lib/community-weights.ts`
// for the community-weights page — a new account's submissions enter the
// median only after the account is a day old. Invisible to the contributor;
// just delays the impact on aggregates by enough to break bot pipelines.

import { z } from "zod";
import type { SessionUser } from "./auth";

export const MIN_REPUTATION_TO_SUBMIT = 0.5;

export interface SubmissionEligibility {
  eligible: boolean;
  reasons: string[];
}

export function evaluateEligibility(
  user: SessionUser | null
): SubmissionEligibility {
  if (!user) {
    return { eligible: false, reasons: ["Sign in to submit a score."] };
  }
  const reasons: string[] = [];
  if (!user.emailVerified) {
    reasons.push("Verify your email before submitting scores.");
  }
  if (user.reputationScore < MIN_REPUTATION_TO_SUBMIT) {
    reasons.push(
      `Reputation must be ≥ ${MIN_REPUTATION_TO_SUBMIT} (yours is ${user.reputationScore.toFixed(2)}).`
    );
  }
  return { eligible: reasons.length === 0, reasons };
}

export const SOURCE_TYPES = [
  "academic",
  "journalism",
  "primary_document",
  "statistic",
  "historical_record",
] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

// SSRF-safe URL validation for user-submitted source URLs. Evidence URLs are
// stored on submission and later fetched by the URL-verification worker
// (see UrlVerificationLog in schema.prisma). Rejecting unsafe hosts at
// write-time prevents bad data from accumulating before the worker ships.
//
// Blocks: non-http(s) schemes, localhost (also "localhost." and
// "*.localhost"), loopback, link-local, RFC1918 private ranges, CGNAT,
// multicast, and any IPv6 literal.
//
// This judges the URL as written. A public-looking hostname can still resolve
// to a private address, and a public page can redirect to one; the fetcher
// (lib/url-liveness.ts) checks both at request time with isPublicIpAddress().
export function isPublicHttpUrl(urlStr: string): boolean {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  // A trailing dot is the same host ("localhost." is localhost).
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  // IPv6 literals show up bracketed; reject wholesale (rare in citations).
  if (host.startsWith("[")) return false;

  const octets = parseIpv4(host);
  if (octets) return isPublicIpv4(octets);
  return true;
}

function parseIpv4(host: string): number[] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  return m.slice(1).map(Number);
}

function isPublicIpv4(octets: number[]): boolean {
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return false;
  }
  const [a, b] = octets;
  if (a === 0) return false; // "this network"
  if (a === 10) return false; // RFC1918
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local (incl. cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
  if (a === 192 && b === 168) return false; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a >= 224) return false; // multicast + reserved
  return true;
}

/**
 * Is this resolved IP address (v4 or v6, as a DNS lookup returns it) a public
 * one? Anything that cannot be parsed counts as not public.
 */
export function isPublicIpAddress(address: string): boolean {
  const addr = address.trim().toLowerCase();
  const v4 = parseIpv4(addr);
  if (v4) return isPublicIpv4(v4);
  if (!addr.includes(":") || !/^[0-9a-f:.]+$/.test(addr)) return false;

  // IPv4 carried inside IPv6: ::ffff:a.b.c.d, ::ffff:hhhh:hhhh, and the NAT64
  // prefix. Judge the IPv4 address they lead to.
  const mapped = addr.match(/^(?:::ffff:|64:ff9b::)(.+)$/);
  if (mapped) {
    const tail = mapped[1];
    const dotted = parseIpv4(tail);
    if (dotted) return isPublicIpv4(dotted);
    const groups = tail.split(":");
    if (groups.length === 2 && groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) {
      const hi = parseInt(groups[0], 16);
      const lo = parseInt(groups[1], 16);
      return isPublicIpv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
    }
    return false;
  }

  if (addr === "::" || addr === "::1") return false; // unspecified, loopback
  if (/^fe[89ab]/.test(addr)) return false; // fe80::/10 link-local
  if (/^f[cd]/.test(addr)) return false; // fc00::/7 unique local
  if (addr.startsWith("ff")) return false; // multicast
  return true;
}

export const evidenceSourceUrl = z
  .string()
  .url()
  .refine(isPublicHttpUrl, {
    message:
      "sourceUrl must be a public http(s) URL (no localhost or private ranges)",
  });
