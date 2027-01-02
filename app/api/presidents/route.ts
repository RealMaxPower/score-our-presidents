// GET /api/presidents — list all 16 presidents with default-weighted ranking
// First API route; verifies the data flow end-to-end (Prisma → ranking math → JSON)

import { NextResponse } from "next/server";
import { getRankingsByLens, LENS_WEIGHTS, type LensSlug } from "@/lib/rankings";
import { z } from "zod";

// Public, the same for everyone, and it changes only when the scores are
// re-seeded, so shared caches may hold it: five minutes fresh, then served
// stale for up to an hour while it is refreshed. (`export const revalidate`
// used to sit here and did nothing: the handler reads the request URL, which
// makes it dynamic.)
const CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=3600";

const querySchema = z.object({
  lens: z
    .enum(Object.keys(LENS_WEIGHTS) as [LensSlug, ...LensSlug[]])
    .optional()
    .default("default"),
});

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    lens: url.searchParams.get("lens") ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json(
      { error: "VALIDATION_ERROR", details: parsed.error.format() },
      { status: 400 }
    );
  }

  const rankings = await getRankingsByLens(parsed.data.lens);

  const body = {
    lens: parsed.data.lens,
    count: rankings.length,
    generatedAt: new Date().toISOString(),
    rankings: rankings.map((p, i) => ({
      rank: i + 1,
      slug: p.slug,
      displayName: p.displayName,
      party: p.party,
      termStart: p.termStart,
      termEnd: p.termEnd,
      // Never null for the nine built-in lenses (every category has weight).
      weightedTotal:
        p.weightedTotal === null ? null : Number(p.weightedTotal.toFixed(2)),
      catTenDropped: p.catTenDropped,
    })),
  };
  return NextResponse.json(body, { headers: { "Cache-Control": CACHE_CONTROL } });
}
