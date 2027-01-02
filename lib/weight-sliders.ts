// The personal-weights sliders and the numbers they are loaded with.
//
// Sliders run from 0 to SLIDER_MAX. Only the proportions between them matter:
// weights are normalised to percentages of 100 when saved. That means a saved
// weight can be larger than a slider can show. Two categories saved at 50%
// each used to load with both thumbs pinned at the maximum while the state
// still held 50, and the first nudge of either wrote a value of at most 25
// next to the other's 50, turning an even split into one third / two thirds.

export const SLIDER_MAX = 25;
export const SLIDER_STEP = 0.5;

/**
 * Scale a set of weights so the largest fits on a slider. Proportions are
 * unchanged, so the normalised percentages and the ranking are too. Weights
 * that already fit are returned as they are.
 */
export function fitToSliders(weights: Record<number, number>): Record<number, number> {
  const values = Object.values(weights);
  const largest = values.length > 0 ? Math.max(...values) : 0;
  if (!(largest > SLIDER_MAX)) return weights;
  const factor = SLIDER_MAX / largest;
  const out: Record<number, number> = {};
  for (const [key, value] of Object.entries(weights)) {
    out[Number(key)] = value * factor;
  }
  return out;
}
