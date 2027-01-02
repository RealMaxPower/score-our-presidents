import { describe, expect, it } from "vitest";
import {
  MIN_CONTRIBUTORS,
  deletedScoreRecord,
  planOutlierChanges,
  robustSpread,
  type OutlierInput,
  wasFlaggedWhenDeleted,
} from "../outlier-math";

let seq = 0;
const score = (net: number, extra: Partial<OutlierInput> = {}): OutlierInput => {
  seq += 1;
  return {
    id: `s${seq}`,
    userId: `u${seq}`,
    presidentId: "p1",
    subCriterionId: "c1",
    goodScore: Math.max(net, 0),
    harmScore: Math.max(-net, 0),
    outlierFlag: false,
    ...extra,
  };
};
const group = (nets: number[]) => nets.map((n) => score(n));

describe("planOutlierChanges", () => {
  it(`ignores groups with fewer than ${MIN_CONTRIBUTORS} contributors, and clears their flags`, () => {
    const members = [...group([1, 1, 1, 1, 1, 1, 1, 1]), score(-10, { outlierFlag: true })];
    const plan = planOutlierChanges(members);
    expect(plan.examinedGroups).toBe(0);
    expect(plan.flag).toEqual([]);
    expect(plan.unflag).toEqual([members[8].id]);
  });

  it("flags a score far from a spread-out group and nothing else", () => {
    const members = group([1, 2, 2, 3, 3, 3, 4, 4, 5, -10]);
    const plan = planOutlierChanges(members);
    expect(plan.examinedGroups).toBe(1);
    expect(plan.flag).toEqual([{ id: members[9].id, userId: members[9].userId }]);
    expect(plan.unflag).toEqual([]);
  });

  it("still catches an outlier when most of the group share one net (MAD is 0)", () => {
    // Nine people say +2, one says −10. The median absolute deviation is 0;
    // the old code then called nobody an outlier.
    const members = group([2, 2, 2, 2, 2, 2, 2, 2, 2, -10]);
    const plan = planOutlierChanges(members);
    expect(plan.flag.map((f) => f.id)).toEqual([members[9].id]);
  });

  it("does not flag ordinary disagreement in a tight group", () => {
    // Nine at +2, one at +3 (then +5): one and three points off. The spread
    // alone would put the limit under half a point.
    for (const odd of [3, 5, 0, -1]) {
      const plan = planOutlierChanges(group([2, 2, 2, 2, 2, 2, 2, 2, 2, odd]));
      expect(plan.flag, `net ${odd}`).toEqual([]);
    }
    // More than MIN_OUTLIER_DISTANCE away is still caught.
    expect(planOutlierChanges(group([2, 2, 2, 2, 2, 2, 2, 2, 2, 7])).flag).toHaveLength(1);
    expect(planOutlierChanges(group([2, 2, 2, 2, 2, 2, 2, 2, 2, -3])).flag).toHaveLength(1);
  });

  it("remembers a flag across delete and re-submit", () => {
    const base = { presidentId: "p", subCriterionId: "s" };
    expect(wasFlaggedWhenDeleted(deletedScoreRecord({ ...base, outlierFlag: true }))).toBe(true);
    expect(wasFlaggedWhenDeleted(deletedScoreRecord({ ...base, outlierFlag: false }))).toBe(false);
    // No record, an older record without the field, or junk: not flagged.
    for (const other of [undefined, null, {}, { outlierFlag: "true" }, "x", 1]) {
      expect(wasFlaggedWhenDeleted(other)).toBe(false);
    }
  });

  it("flags nobody when everyone agrees exactly", () => {
    const plan = planOutlierChanges(group(Array(12).fill(3)));
    expect(plan.examinedGroups).toBe(1);
    expect(plan.flag).toEqual([]);
  });

  it("does not flag again a score that is already flagged, and clears one that came back", () => {
    const members = group([1, 2, 2, 3, 3, 3, 4, 4, 5]);
    const stillOut = score(-10, { outlierFlag: true });
    const cameBack = score(3, { outlierFlag: true });
    const plan = planOutlierChanges([...members, stillOut, cameBack]);
    expect(plan.flag).toEqual([]);
    expect(plan.unflag).toEqual([cameBack.id]);
  });

  it("judges each (president, sub-criterion) on its own", () => {
    const a = group([1, 2, 2, 3, 3, 3, 4, 4, 5, -10]);
    const b = group([1, 2, 2, 3, 3, 3, 4, 4, 5, -10]).map((s) => ({ ...s, subCriterionId: "c2" }));
    const plan = planOutlierChanges([...a, ...b]);
    expect(plan.examinedGroups).toBe(2);
    expect(plan.flag.map((f) => f.id).sort()).toEqual([a[9].id, b[9].id].sort());
  });
});

describe("robustSpread", () => {
  it("is 1.4826 × MAD when the MAD is positive", () => {
    expect(robustSpread([1, 2, 3, 4, 5])).toBeCloseTo(1.4826, 4);
  });
  it("falls back to the mean absolute deviation when the MAD is 0", () => {
    // deviations: nine 0s and one 12 → mean 1.2 → × 1.2533
    expect(robustSpread([2, 2, 2, 2, 2, 2, 2, 2, 2, -10])).toBeCloseTo(1.2 * 1.2533, 4);
  });
  it("is 0 only when every value is equal", () => {
    expect(robustSpread([4, 4, 4])).toBe(0);
  });
});
