// Pure outlier maths for user-submitted scores. No database access.
//
// For each (president, sub-criterion) with enough contributors, take the
// median of the contributors' nets and a robust estimate of their spread, and
// call anyone more than MAD_THRESHOLD spreads from the median an outlier.
//
// Spread: 1.4826 × MAD (median absolute deviation) approximates σ for normal
// data and is not pulled around by the outliers themselves. Nets are whole
// numbers, so half a group often shares one value and the MAD is 0; the
// original code then called nobody an outlier, however far off. In that case
// the mean absolute deviation (× 1.2533 ≈ σ) is used instead, the standard
// fallback for the modified z-score (Iglewicz & Hoaglin, 1993).
//
// A limit of this approach, by design: it measures distance from the majority,
// so a coordinated majority of a group can make an honest minority look like
// outliers. Suspension is the tool for that, not this job.

import { median } from "./community-math";

export const MIN_CONTRIBUTORS = 10;
export const MAD_SIGMA_SCALE = 1.4826;
export const MEAN_AD_SIGMA_SCALE = 1.2533;
export const MAD_THRESHOLD = 3;
// Nets run from −10 to +10. Whatever the spread says, a score closer than
// this to the group's median is ordinary disagreement, not an outlier. Without
// a floor a tight group makes the limit tiny: nine people at +2 and one at +3
// would get the +3 flagged, and its author charged reputation, for being one
// point off.
export const MIN_OUTLIER_DISTANCE = 4;

/**
 * What the delete route records about a score it removes, in the same
 * transaction as the delete. A flag stays until the outlier job clears it:
 * editing a flagged score keeps it, and so must deleting and re-submitting,
 * or the flag could be reset at will. The submission route reads the latest
 * such record for the same user, president and sub-criterion and flags the
 * new row when the deleted one was flagged.
 */
export function deletedScoreRecord(score: {
  presidentId: string;
  subCriterionId: string;
  outlierFlag: boolean;
}) {
  return {
    presidentId: score.presidentId,
    subCriterionId: score.subCriterionId,
    outlierFlag: score.outlierFlag,
  };
}

/** Reads a deletedScoreRecord back; anything else counts as not flagged. */
export function wasFlaggedWhenDeleted(metadata: unknown): boolean {
  return (
    typeof metadata === "object" &&
    metadata !== null &&
    (metadata as { outlierFlag?: unknown }).outlierFlag === true
  );
}

export interface OutlierInput {
  id: string;
  userId: string;
  presidentId: string;
  subCriterionId: string;
  goodScore: number;
  harmScore: number;
  outlierFlag: boolean;
}

export interface OutlierPlan {
  examinedGroups: number;
  /** Scores to flag: outliers not flagged yet. */
  flag: Array<{ id: string; userId: string }>;
  /** Scores to clear: flagged, but no longer outliers (or the group is too small to say). */
  unflag: string[];
}

/** σ-equivalent spread of a group's nets; 0 only when every net is equal. */
export function robustSpread(nets: readonly number[]): number {
  const center = median(nets);
  const absDevs = nets.map((v) => Math.abs(v - center));
  const mad = median(absDevs);
  if (mad > 0) return mad * MAD_SIGMA_SCALE;
  const meanAd = absDevs.reduce((a, b) => a + b, 0) / (absDevs.length || 1);
  return meanAd * MEAN_AD_SIGMA_SCALE;
}

export function planOutlierChanges(scores: readonly OutlierInput[]): OutlierPlan {
  const groups = new Map<string, OutlierInput[]>();
  for (const s of scores) {
    const key = `${s.presidentId}:${s.subCriterionId}`;
    const members = groups.get(key);
    if (members) members.push(s);
    else groups.set(key, [s]);
  }

  const plan: OutlierPlan = { examinedGroups: 0, flag: [], unflag: [] };
  for (const members of groups.values()) {
    const clearAll = () => {
      for (const s of members) if (s.outlierFlag) plan.unflag.push(s.id);
    };
    // Not enough data to call anyone an outlier.
    if (members.length < MIN_CONTRIBUTORS) {
      clearAll();
      continue;
    }
    plan.examinedGroups += 1;

    const nets = members.map((s) => s.goodScore - s.harmScore);
    const center = median(nets);
    const spread = robustSpread(nets);
    // Everyone gave the same net: nobody is an outlier.
    if (spread === 0) {
      clearAll();
      continue;
    }
    const limit = Math.max(MAD_THRESHOLD * spread, MIN_OUTLIER_DISTANCE);

    members.forEach((s, i) => {
      const isOutlier = Math.abs(nets[i] - center) > limit;
      if (isOutlier && !s.outlierFlag) plan.flag.push({ id: s.id, userId: s.userId });
      else if (!isOutlier && s.outlierFlag) plan.unflag.push(s.id);
    });
  }
  return plan;
}
