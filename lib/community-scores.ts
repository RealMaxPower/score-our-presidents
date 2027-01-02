// Community-score read helpers. Computes median good/harm/net per
// (president, sub-criterion) from `UserScore` rows on demand.
//
// Future state: nightly BullMQ worker writes pre-aggregated rows to
// `CommunityScoreSnapshot`, and this module reads from that table. The
// `subCriterionCommunityScores` shape stays the same either way.
//
// Display threshold: surface a community aggregate only when N ≥ DISPLAY_MIN.

import { prisma } from "./prisma";
import { COUNTED_SCORE } from "./community-eligibility";
import { summarizeScores, type CommunityScore } from "./community-math";

export { emptyCommunityScore } from "./community-math";
export type { CommunityScore } from "./community-math";

export const DISPLAY_MIN = 5;

// Both aggregates count the same scores (COUNTED_SCORE): complete, not flagged
// as an outlier, and from a user who is not suspended and has reputation above
// zero. Suspending an account therefore removes its scores from the medians.

/**
 * Aggregate community scores for one president across many sub-criteria.
 * Used by the scorecard page (1 president × 56 sub-criteria).
 */
export async function getCommunityScoresForPresident(
  presidentId: string,
  subCriterionIds: string[]
): Promise<Map<string, CommunityScore>> {
  if (subCriterionIds.length === 0) return new Map();

  const rows = await prisma.userScore.findMany({
    where: {
      ...COUNTED_SCORE,
      presidentId,
      subCriterionId: { in: subCriterionIds },
    },
    select: { subCriterionId: true, goodScore: true, harmScore: true },
  });

  return summarizeScores(
    rows.flatMap((r) =>
      r.goodScore === null || r.harmScore === null
        ? []
        : [{ key: r.subCriterionId, good: r.goodScore, harm: r.harmScore }]
    ),
    DISPLAY_MIN
  );
}

/**
 * Aggregate community scores for one sub-criterion across many presidents.
 * Used by the sub-criterion cross-president page (1 sub-criterion × 16 presidents).
 */
export async function getCommunityScoresForSubCriterion(
  subCriterionId: string,
  presidentIds: string[]
): Promise<Map<string, CommunityScore>> {
  if (presidentIds.length === 0) return new Map();

  const rows = await prisma.userScore.findMany({
    where: {
      ...COUNTED_SCORE,
      subCriterionId,
      presidentId: { in: presidentIds },
    },
    select: { presidentId: true, goodScore: true, harmScore: true },
  });

  return summarizeScores(
    rows.flatMap((r) =>
      r.goodScore === null || r.harmScore === null
        ? []
        : [{ key: r.presidentId, good: r.goodScore, harm: r.harmScore }]
    ),
    DISPLAY_MIN
  );
}

/** Get current user's existing score on one (president, sub-criterion). */
export async function getUserScoreFor(
  userId: string,
  presidentId: string,
  subCriterionId: string
) {
  return prisma.userScore.findUnique({
    where: {
      userId_presidentId_subCriterionId: { userId, presidentId, subCriterionId },
    },
    include: { evidence: true },
  });
}
