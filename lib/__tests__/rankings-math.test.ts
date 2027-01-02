// Ranking-math correctness tests.
//
// Covers what the markdown rankings and the home page actually consume:
//   1. Each lens vector sums to 100 (was a runtime check; now a unit test too).
//   2. Cat 10 drop + proportional renormalization (v1.2 §9.4) is correct.
//   3. Era-N/A sub-criteria (good=0, harm=0) are excluded from category nets.
//   4. Locked fixture: all 16 presidents under all 9 lenses, computed from
//      the score YAMLs, compared with lib/__tests__/fixtures/ranking-totals.json.
//      scripts/compute_rankings.py --check compares the Python implementation
//      with the same file, so the two cannot drift apart. Drift in the math,
//      a score, or a weight fails here and forces a deliberate update.
//   5. Degenerate weight vectors (personal weights) produce "no total", not
//      NaN, and such rows sort last.

import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as yaml from "yaml";
import { LENS_WEIGHTS, type CategoryWeights } from "../lens-presets";
import {
  compareTotalsDesc,
  computeCategoryNets,
  computeWeightedTotal,
  isEraNotApplicable,
  subCriterionNet,
} from "../rankings-math";
import { PRESIDENT_SLUGS } from "../taxonomy";
import fixture from "./fixtures/ranking-totals.json";

// Build a score shape that matches what computeCategoryNets expects from
// Prisma (good/harm + nested category.number). Skips the DB entirely.
type ScoreInput = Parameters<typeof computeCategoryNets>[0][number];
function score(
  categoryNumber: number,
  goodScore: number | null,
  harmScore: number | null
): ScoreInput {
  return {
    goodScore,
    harmScore,
    subCriterion: {
      categoryId: `cat-${categoryNumber}`,
      category: { number: categoryNumber },
    },
  };
}

describe("LENS_WEIGHTS", () => {
  it("every lens sums to 100", () => {
    for (const [lens, weights] of Object.entries(LENS_WEIGHTS)) {
      const sum = Object.values(weights).reduce((a, b) => a + b, 0);
      expect(sum, `${lens} should sum to 100`).toBe(100);
    }
  });

  it("covers all 13 categories on every lens", () => {
    for (const [lens, weights] of Object.entries(LENS_WEIGHTS)) {
      for (let c = 1; c <= 13; c++) {
        expect(
          (weights as Record<number, number>)[c],
          `${lens} missing weight for category ${c}`
        ).toBeGreaterThan(0);
      }
    }
  });
});

describe("computeCategoryNets", () => {
  it("averages sub-criterion nets within each category", () => {
    // Cat 1: nets 6 and 2 → mean 4. Cat 2: net 0.
    const nets = computeCategoryNets([
      score(1, 8, 2),
      score(1, 4, 2),
      score(2, 5, 5),
    ]);
    expect(nets[1]).toBe(4);
    expect(nets[2]).toBe(0);
  });

  it("excludes era-N/A (0/0) sub-criteria from the average", () => {
    // 0/0 entry shouldn't drag the mean toward zero.
    const withEraNa = computeCategoryNets([
      score(3, 7, 1), // net +6
      score(3, 0, 0), // era N/A — excluded
    ]);
    const withoutEraNa = computeCategoryNets([score(3, 7, 1)]);
    expect(withEraNa[3]).toBe(6);
    expect(withEraNa[3]).toBe(withoutEraNa[3]);
  });

  it("returns null for categories with no scorable sub-criteria", () => {
    const nets = computeCategoryNets([
      score(1, 5, 5),
      score(10, null, null), // dropped (insufficient time elapsed)
      score(10, 0, 0), // era N/A
    ]);
    expect(nets[1]).toBe(0);
    expect(nets[10]).toBeNull();
  });

  it("treats null good or harm scores as unscored", () => {
    const nets = computeCategoryNets([
      score(4, 6, 2), // counted: net +4
      score(4, null, 3), // skipped
      score(4, 5, null), // skipped
    ]);
    expect(nets[4]).toBe(4);
  });
});

describe("computeWeightedTotal (Cat 10 renormalization)", () => {
  // All cats net to the same value: dropping Cat 10 should yield an identical
  // weighted total. This is the v1.2 §9.4 "proportional renormalization"
  // invariant — the rest of the cats are scaled up by 100/(100 - w10) so the
  // result still represents a 0–10 weighted mean.
  const flatNets: Record<number, number | null> = {
    1: 5, 2: 5, 3: 5, 4: 5, 5: 5, 6: 5, 7: 5, 8: 5, 9: 5, 10: 5, 11: 5, 12: 5, 13: 5,
  };

  it("Cat 10 present at the same net as everything else == same total as Cat 10 dropped", () => {
    const w = LENS_WEIGHTS.default as unknown as CategoryWeights;
    const withCat10 = computeWeightedTotal(flatNets, w);
    const withoutCat10 = computeWeightedTotal({ ...flatNets, 10: null }, w);
    expect(withCat10).toBeCloseTo(5, 10);
    expect(withoutCat10).toBeCloseTo(5, 10);
  });

  it("renormalizes proportionally — dropping Cat 10 redistributes its weight", () => {
    // Make Cat 10 an outlier. With Cat 10 included its +10 pulls the total up;
    // dropping it should pull the weighted total down toward the mean of the
    // remaining 12 cats (which is 0 here).
    const skewed: Record<number, number | null> = { ...flatNets };
    for (let c = 1; c <= 13; c++) skewed[c] = 0;
    skewed[10] = 10;

    const w = LENS_WEIGHTS.default as unknown as CategoryWeights;
    const withCat10 = computeWeightedTotal(skewed, w);
    const withoutCat10 = computeWeightedTotal({ ...skewed, 10: null }, w);

    // Default Cat 10 weight is 7; total ≈ 10 × 7/100 = 0.70 with Cat 10.
    expect(withCat10).toBeCloseTo(0.7, 10);
    // Without Cat 10, the remaining cats all net 0 so total is 0.
    expect(withoutCat10).toBe(0);
  });

  it("returns null (no total) when no categories are scored", () => {
    const allNull: Record<number, number | null> = {};
    for (let c = 1; c <= 13; c++) allNull[c] = null;
    expect(
      computeWeightedTotal(allNull, LENS_WEIGHTS.default as unknown as CategoryWeights)
    ).toBeNull();
  });
});

describe("computeWeightedTotal with personal weights", () => {
  const zeroWeights = (): CategoryWeights => {
    const w: CategoryWeights = {};
    for (let c = 1; c <= 13; c++) w[c] = 0;
    return w;
  };
  const nets = (cat10: number | null): Record<number, number | null> => {
    const n: Record<number, number | null> = {};
    for (let c = 1; c <= 13; c++) n[c] = c;
    n[10] = cat10;
    return n;
  };

  it("all weight on Cat 10: null for a president without Cat 10, a real total otherwise", () => {
    // The sliders and the API both allow this. It used to divide by zero:
    // two presidents showed "NaN" and the sort misordered the other 14.
    const onlyCat10 = { ...zeroWeights(), 10: 100 };
    expect(computeWeightedTotal(nets(null), onlyCat10)).toBeNull();
    expect(computeWeightedTotal(nets(-3), onlyCat10)).toBe(-3);
  });

  it("all-zero weights: null, never NaN", () => {
    expect(computeWeightedTotal(nets(2), zeroWeights())).toBeNull();
  });

  it("a category missing from the weight vector counts as weight 0", () => {
    // A partial vector saved through the API has no entry for some categories.
    const partial: CategoryWeights = { 1: 50, 2: 50 };
    expect(computeWeightedTotal(nets(4), partial)).toBeCloseTo(1.5, 10);
  });

  it("never returns NaN for any single-category vector", () => {
    for (let c = 1; c <= 13; c++) {
      const total = computeWeightedTotal(nets(null), { ...zeroWeights(), [c]: 100 });
      expect(Number.isNaN(total), `category ${c}`).toBe(false);
    }
  });
});

describe("compareTotalsDesc", () => {
  it("sorts highest first and puts rows with no total last", () => {
    const rows = [
      { name: "a", total: -1 },
      { name: "b", total: null },
      { name: "c", total: 3 },
      { name: "d", total: null },
      { name: "e", total: 0 },
    ];
    rows.sort((x, y) => compareTotalsDesc(x.total, y.total));
    expect(rows.map((r) => r.name)).toEqual(["c", "e", "a", "b", "d"]);
  });

  it("is a consistent comparator (the NaN one was not)", () => {
    const values = [2, null, -5, 0, null, 7];
    for (const a of values) {
      for (const b of values) {
        const ab = compareTotalsDesc(a, b);
        expect(Number.isNaN(ab)).toBe(false);
        // Antisymmetric: swapping the arguments flips the sign.
        expect(Math.sign(ab) + Math.sign(compareTotalsDesc(b, a))).toBe(0);
      }
    }
  });
});

describe("era-N/A convention", () => {
  it("is exactly good 0 and harm 0", () => {
    expect(isEraNotApplicable({ goodScore: 0, harmScore: 0 })).toBe(true);
    expect(isEraNotApplicable({ goodScore: 0, harmScore: 1 })).toBe(false);
    expect(isEraNotApplicable({ goodScore: null, harmScore: null })).toBe(false);
    expect(isEraNotApplicable({ goodScore: 0, harmScore: null })).toBe(false);
  });

  it("has no net, and neither does an unscored entry", () => {
    expect(subCriterionNet({ goodScore: 0, harmScore: 0 })).toBeNull();
    expect(subCriterionNet({ goodScore: null, harmScore: 4 })).toBeNull();
    expect(subCriterionNet({ goodScore: 7, harmScore: 3 })).toBe(4);
    // A real tie at a non-zero score is a real net of zero.
    expect(subCriterionNet({ goodScore: 5, harmScore: 5 })).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Locked fixture — all 16 presidents × 9 lenses, computed from YAMLs.
// ---------------------------------------------------------------------------

type YamlSub = { id: string; good_score?: number | null; harm_score?: number | null };
type YamlFile = { categories: Array<{ category: number; sub_criteria: YamlSub[] }> };

function loadYaml(slug: string): YamlFile {
  const filePath = path.resolve(__dirname, "..", "..", "scores", `${slug}.yaml`);
  return yaml.parse(fs.readFileSync(filePath, "utf-8")) as YamlFile;
}

function loadScoresFromYaml(slug: string): ScoreInput[] {
  const scores: ScoreInput[] = [];
  for (const cat of loadYaml(slug).categories) {
    for (const sub of cat.sub_criteria) {
      scores.push(score(cat.category, sub.good_score ?? null, sub.harm_score ?? null));
    }
  }
  return scores;
}

// Totals are stored to 4 decimals; allow for rounding at the last place.
const TOLERANCE = 0.00005 + 1e-9;

describe("16 × 9 rankings against the locked fixture (loaded from scores/*.yaml)", () => {
  const lenses = Object.keys(LENS_WEIGHTS) as Array<keyof typeof LENS_WEIGHTS>;

  it("uses the same weight vectors as the fixture (and so as the Python script)", () => {
    const asStrings = Object.fromEntries(
      lenses.map((lens) => [
        lens,
        Object.fromEntries(
          Object.entries(LENS_WEIGHTS[lens]).map(([cat, w]) => [String(cat), w])
        ),
      ])
    );
    expect(asStrings).toEqual(fixture.weights);
  });

  it("covers exactly the 16 presidents, in order", () => {
    expect(Object.keys(fixture.totals)).toEqual([...PRESIDENT_SLUGS]);
  });

  it("matches all 144 locked weighted totals", () => {
    const totals = fixture.totals as Record<string, Record<string, number>>;
    let compared = 0;
    for (const slug of PRESIDENT_SLUGS) {
      const nets = computeCategoryNets(loadScoresFromYaml(slug));
      for (const lens of lenses) {
        const weights = LENS_WEIGHTS[lens] as unknown as CategoryWeights;
        const total = computeWeightedTotal(nets, weights);
        expect(total, `${slug} / ${lens}`).not.toBeNull();
        expect(
          Math.abs((total as number) - totals[slug]![lens]!),
          `${slug} / ${lens}: computed ${total}, fixture ${totals[slug]![lens]}`
        ).toBeLessThanOrEqual(TOLERANCE);
        compared += 1;
      }
    }
    expect(compared).toBe(144);
  });
});

// ---------------------------------------------------------------------------
// Sub-criterion rankings: era-N/A entries must not be ranked as a net of 0.
// ---------------------------------------------------------------------------

describe("sub-criterion ranking excludes era-N/A entries (from scores/*.yaml)", () => {
  function netsFor(subId: string): Array<{ slug: string; net: number | null }> {
    return PRESIDENT_SLUGS.map((slug) => {
      const sub = loadYaml(slug)
        .categories.flatMap((c) => c.sub_criteria)
        .find((s) => s.id === subId)!;
      return {
        slug,
        net: subCriterionNet({
          goodScore: sub.good_score ?? null,
          harmScore: sub.harm_score ?? null,
        }),
      };
    });
  }

  it("3.3 LGBTQ+ rights: FDR is unranked, not third of 16", () => {
    const rows = netsFor("3.3");
    expect(rows.find((r) => r.slug === "franklin_d_roosevelt")?.net).toBeNull();
    const ranked = rows
      .filter((r) => r.net !== null)
      .sort((a, b) => compareTotalsDesc(a.net, b.net));
    expect(ranked.map((r) => r.slug)).not.toContain("franklin_d_roosevelt");
    // A raw 0 would have outranked every president with a negative net.
    expect(ranked.filter((r) => (r.net as number) < 0).length).toBeGreaterThan(0);
  });

  it("6.1 Climate posture: the pre-climate-era presidents are unranked", () => {
    const unranked = netsFor("6.1").filter((r) => r.net === null).map((r) => r.slug);
    expect(unranked).toEqual([
      "franklin_d_roosevelt",
      "harry_s_truman",
      "dwight_d_eisenhower",
      "john_f_kennedy",
      "lyndon_b_johnson",
      "gerald_ford",
    ]);
  });
});
