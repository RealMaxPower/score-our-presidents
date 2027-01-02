import { describe, expect, it } from "vitest";
import {
  median,
  quantile,
  summarizeScores,
  summarizeWeights,
  type WeightRow,
} from "../community-math";

describe("median / quantile", () => {
  it("handles odd, even, single and empty lists", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([7])).toBe(7);
    expect(median([])).toBe(0);
  });
  it("interpolates quartiles", () => {
    expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.75)).toBe(3.25);
  });
});

describe("summarizeScores", () => {
  const rows = (key: string, pairs: Array<[number, number]>) =>
    pairs.map(([good, harm]) => ({ key, good, harm }));

  it("reports the median of each contributor's own net", () => {
    // Nets 0, 0, 5. median(good) − median(harm) would be 5 − 1 = 4.
    const out = summarizeScores(rows("a", [[9, 9], [1, 1], [5, 0]]), 1);
    const a = out.get("a")!;
    expect(a.medianGood).toBe(5);
    expect(a.medianHarm).toBe(1);
    expect(a.netMedian).toBe(0);
  });

  it("groups by key and applies the display minimum per group", () => {
    const out = summarizeScores(
      [...rows("a", [[5, 1], [6, 2], [7, 3], [8, 4], [9, 5]]), ...rows("b", [[1, 1]])],
      5
    );
    expect(out.get("a")).toMatchObject({ count: 5, shouldDisplay: true, netMedian: 4 });
    expect(out.get("b")).toMatchObject({ count: 1, shouldDisplay: false });
    expect(out.has("c")).toBe(false);
  });
});

describe("summarizeWeights", () => {
  const CATS = ["c1", "c2", "c3"];
  const vector = (userId: string, weights: Record<string, number>): WeightRow[] =>
    Object.entries(weights).map(([categoryId, weight]) => ({ userId, categoryId, weight }));

  it("counts only users with a complete vector", () => {
    const summary = summarizeWeights(
      [
        ...vector("u1", { c1: 50, c2: 30, c3: 20 }),
        ...vector("u2", { c1: 10, c2: 10, c3: 80 }),
        // Partial: one category at 100. Used to move c3's median on its own.
        ...vector("u3", { c3: 100 }),
      ],
      CATS
    );
    expect(summary.contributorCount).toBe(2);
    expect(summary.perCategory.get("c1")!.median).toBe(30);
    expect(summary.perCategory.get("c3")!.median).toBe(50);
  });

  it("uses the same set of people for every category", () => {
    const summary = summarizeWeights(
      [...vector("u1", { c1: 1, c2: 2, c3: 3 }), ...vector("u2", { c1: 100 })],
      CATS
    );
    expect(summary.contributorCount).toBe(1);
    expect(summary.perCategory.get("c1")).toEqual({ median: 1, q1: 1, q3: 1 });
  });

  it("reports nothing when nobody has a complete vector", () => {
    const summary = summarizeWeights(vector("u1", { c1: 100 }), CATS);
    expect(summary.contributorCount).toBe(0);
    expect(summary.perCategory.size).toBe(0);
  });
});
