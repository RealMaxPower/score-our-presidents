// Pure ranking math — extracted from lib/rankings.ts so tests can import it
// without instantiating the Prisma client at module load. Keep this file free
// of runtime dependencies.

import type { CategoryWeights } from "./lens-presets";

export type CategoryNets = Record<number, number | null>;

/**
 * The "era not applicable" convention: a sub-criterion scored good 0 AND
 * harm 0 means the question did not exist in that president's time (climate
 * policy before it was a policy area, for example). It is not a real net of
 * zero: it is left out of category averages and out of rankings.
 *
 * Every place that needs to know goes through this function. The one that
 * tested for it inline and missed (sub-criterion pages) ranked FDR third of
 * 16 on LGBTQ+ rights.
 */
export function isEraNotApplicable(score: {
  goodScore: number | null;
  harmScore: number | null;
}): boolean {
  return score.goodScore === 0 && score.harmScore === 0;
}

/**
 * Net (good − harm) for one sub-criterion score, or null when there is
 * nothing to rank: an unscored entry, or an era-N/A one.
 */
export function subCriterionNet(score: {
  goodScore: number | null;
  harmScore: number | null;
}): number | null {
  if (score.goodScore === null || score.harmScore === null) return null;
  if (isEraNotApplicable(score)) return null;
  return score.goodScore - score.harmScore;
}

/**
 * Compute category nets for a single president.
 * Per v1.2 §4.2: category_net = mean(sub-criterion nets in that category).
 * Skip null good/harm scores (insufficient_time_elapsed or N/A 0/0 era entries).
 * Returns null for categories with no scorable sub-criteria.
 */
export function computeCategoryNets(
  scores: Array<{
    goodScore: number | null;
    harmScore: number | null;
    subCriterion: { categoryId: string; category: { number: number } };
  }>
): CategoryNets {
  const buckets: Record<number, number[]> = {};

  for (const score of scores) {
    const net = subCriterionNet(score);
    if (net === null) continue; // unscored, or era-N/A

    const catNum = score.subCriterion.category.number;
    if (!buckets[catNum]) buckets[catNum] = [];
    buckets[catNum].push(net);
  }

  const nets: CategoryNets = {};
  for (let i = 1; i <= 13; i++) {
    const bucket = buckets[i];
    nets[i] = bucket && bucket.length > 0 ? bucket.reduce((a, b) => a + b, 0) / bucket.length : null;
  }
  return nets;
}

/**
 * Apply a weight vector to category nets, handling Cat 10 drops with
 * proportional renormalization per v1.2 §9.4.
 *
 * Returns null when there is nothing to total: no category is scored, or
 * every scored category has weight 0. The second case is reachable with
 * personal weights (all weight on Cat 10, which Biden and Trump T2 do not
 * have): it used to divide by zero, show "NaN", and break the sort for every
 * other row. scripts/compute_rankings.py returns None in the same cases.
 */
export function computeWeightedTotal(
  categoryNets: CategoryNets,
  weights: CategoryWeights
): number | null {
  const scoredCats = Object.entries(categoryNets)
    .filter(([_, net]) => net !== null)
    .map(([cat, net]) => ({ cat: parseInt(cat), net: net as number }));

  const usedWeight = scoredCats.reduce(
    (sum, { cat }) => sum + (weights[cat] ?? 0),
    0
  );
  if (!(usedWeight > 0)) return null;
  const scale = 100 / usedWeight;

  return scoredCats.reduce(
    (total, { cat, net }) => total + (net * (weights[cat] ?? 0) * scale) / 100,
    0
  );
}

/**
 * Sort comparator for totals: highest first, with "no total" (null) last.
 * Stable for equal values, so callers keep their input order for ties.
 */
export function compareTotalsDesc(a: number | null, b: number | null): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  return b - a;
}
