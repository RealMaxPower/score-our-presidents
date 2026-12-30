import { describe, expect, it } from "vitest";
import { SLIDER_MAX, fitToSliders } from "../weight-sliders";

const share = (weights: Record<number, number>) => {
  const sum = Object.values(weights).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, (v / sum) * 100]));
};

describe("fitToSliders", () => {
  it("leaves weights that fit alone", () => {
    const weights = { 1: 12, 2: 10, 3: 25, 4: 0 };
    expect(fitToSliders(weights)).toBe(weights);
  });

  it("scales weights that do not fit, keeping every proportion", () => {
    const saved = { 1: 50, 2: 50, 3: 0 };
    const fitted = fitToSliders(saved);
    expect(fitted).toEqual({ 1: 25, 2: 25, 3: 0 });
    expect(share(fitted)).toEqual(share(saved));
  });

  it("keeps uneven splits exact, not rounded to the slider step", () => {
    const saved = { 1: 60, 2: 25, 3: 15 };
    const fitted = fitToSliders(saved);
    expect(Math.max(...Object.values(fitted))).toBe(SLIDER_MAX);
    for (const k of [1, 2, 3]) expect(share(fitted)[k]).toBeCloseTo(share(saved)[k], 10);
  });

  it("one category at 100%", () => {
    expect(fitToSliders({ 10: 100, 1: 0 })).toEqual({ 10: 25, 1: 0 });
  });

  it("the bug it prevents: a nudge after loading keeps the split close", () => {
    // Saved 50/50. Loaded unscaled, moving slider 1 down one step could only
    // write 24.5 next to the other's 50: a 33/67 split. Scaled, it is 24.5
    // next to 25.
    const fitted = fitToSliders({ 1: 50, 2: 50 });
    const nudged = share({ ...fitted, 1: 24.5 });
    expect(nudged[1]).toBeGreaterThan(49);
  });

  it("empty and all-zero input", () => {
    expect(fitToSliders({})).toEqual({});
    expect(fitToSliders({ 1: 0, 2: 0 })).toEqual({ 1: 0, 2: 0 });
  });
});
