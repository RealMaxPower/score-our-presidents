// Pure aggregation for community scores and weights. No database access.

export interface CommunityScore {
  count: number; // contributors whose score counts
  countQualifying: number; // same as count; kept for callers
  medianGood: number | null;
  medianHarm: number | null;
  /** Median of each contributor's own (good − harm). */
  netMedian: number | null;
  shouldDisplay: boolean; // count >= displayMin
}

export function emptyCommunityScore(): CommunityScore {
  return {
    count: 0,
    countQualifying: 0,
    medianGood: null,
    medianHarm: null,
    netMedian: null,
    shouldDisplay: false,
  };
}

/** Linear-interpolated quantile of an ascending-sorted list; 0 when empty. */
export function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] === undefined) return sorted[base];
  return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
}

export function median(values: readonly number[]): number {
  return quantile([...values].sort((a, b) => a - b), 0.5);
}

export interface ScoreRow {
  /** What the scores are grouped by (a sub-criterion id or a president id). */
  key: string;
  good: number;
  harm: number;
}

/**
 * Median good, harm and net per key.
 *
 * The net is the median of each contributor's own net, not median(good) −
 * median(harm): those differ, and only the first describes what a typical
 * contributor thinks. (Good 9/harm 9, 1/1 and 5/0 have nets 0, 0 and 5: the
 * median net is 0, while the difference of the medians is 5 − 1 = 4.)
 */
export function summarizeScores(
  rows: readonly ScoreRow[],
  displayMin: number
): Map<string, CommunityScore> {
  const buckets = new Map<string, { good: number[]; harm: number[]; net: number[] }>();
  for (const row of rows) {
    let bucket = buckets.get(row.key);
    if (!bucket) {
      bucket = { good: [], harm: [], net: [] };
      buckets.set(row.key, bucket);
    }
    bucket.good.push(row.good);
    bucket.harm.push(row.harm);
    bucket.net.push(row.good - row.harm);
  }

  const out = new Map<string, CommunityScore>();
  for (const [key, b] of buckets) {
    out.set(key, {
      count: b.good.length,
      countQualifying: b.good.length,
      medianGood: median(b.good),
      medianHarm: median(b.harm),
      netMedian: median(b.net),
      shouldDisplay: b.good.length >= displayMin,
    });
  }
  return out;
}

export interface WeightRow {
  userId: string;
  categoryId: string;
  weight: number;
}

export interface WeightSummary {
  /** Users with a weight saved for every category. Only they are counted. */
  contributorCount: number;
  perCategory: Map<string, { median: number; q1: number; q3: number }>;
}

/**
 * Median and quartiles per category, from users who saved a complete vector.
 *
 * A partial vector (older API versions accepted one) is left out entirely:
 * otherwise each category's median would describe a different set of people,
 * and the page's "N" would be true of none of them.
 */
export function summarizeWeights(
  rows: readonly WeightRow[],
  categoryIds: readonly string[]
): WeightSummary {
  const byUser = new Map<string, Map<string, number>>();
  for (const row of rows) {
    let vector = byUser.get(row.userId);
    if (!vector) {
      vector = new Map();
      byUser.set(row.userId, vector);
    }
    vector.set(row.categoryId, row.weight);
  }

  const complete = [...byUser.values()].filter((vector) =>
    categoryIds.every((id) => vector.has(id))
  );

  const perCategory = new Map<string, { median: number; q1: number; q3: number }>();
  if (complete.length > 0) {
    for (const id of categoryIds) {
      const sorted = complete.map((vector) => vector.get(id)!).sort((a, b) => a - b);
      perCategory.set(id, {
        median: quantile(sorted, 0.5),
        q1: quantile(sorted, 0.25),
        q3: quantile(sorted, 0.75),
      });
    }
  }
  return { contributorCount: complete.length, perCategory };
}
