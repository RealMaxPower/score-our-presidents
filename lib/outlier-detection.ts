// Outlier detection on user-submitted scores. The maths is in
// lib/outlier-math.ts; this module reads the scores and applies the result.
//
// An outlier-flagged score:
//   - has UserScore.outlierFlag = true, which removes it from the community
//     medians (lib/community-eligibility.ts)
//   - costs its submitter REPUTATION_DECREMENT of reputation (floor
//     REPUTATION_FLOOR), at most once per score and once per user per run
//
// Re-running clears the flag on scores that have moved back inside the
// threshold (for example as more contributors arrive). Reputation is not
// refunded. A score that later crosses the threshold again is flagged again
// but not charged again: each charge is recorded in the audit log
// (PENALTY_ACTION, targetId = the score), and a score with such a record is
// never charged twice. That memory lasts as long as audit-log rows are kept.
//
// Deleting a flagged score and submitting it again does not clear the flag:
// the new row starts flagged (see deletedScoreRecord in lib/outlier-math.ts)
// and, being flagged already, is not charged again. The next run decides.
//
// The database client is a parameter, not an import of lib/prisma.ts: that
// module is `server-only`, so importing it made this job impossible to start
// from the command line, the only place it is started from.
//
// All writes of one run happen in one transaction.

import type { PrismaClient } from "@prisma/client";
import { COUNTED_SCORER } from "./community-eligibility";
import { planOutlierChanges } from "./outlier-math";

export { MIN_CONTRIBUTORS, MAD_SIGMA_SCALE, MAD_THRESHOLD } from "./outlier-math";

export const REPUTATION_DECREMENT = 0.1;
export const REPUTATION_FLOOR = 0;
export const PENALTY_ACTION = "user_score.outlier_penalty";

export interface OutlierStats {
  examinedGroups: number;
  flaggedThisRun: number;
  unflaggedThisRun: number;
  reputationDecrements: number;
}

export async function detectOutliers(db: PrismaClient): Promise<OutlierStats> {
  // Complete scores from users who are not suspended and still have
  // reputation: the same population the medians are published from, so a
  // suspended brigade cannot drag the centre and get honest scores flagged.
  // (Unlike the medians, already-flagged scores are included: a flag must be
  // able to clear.)
  const scores = await db.userScore.findMany({
    where: {
      goodScore: { not: null },
      harmScore: { not: null },
      user: COUNTED_SCORER,
    },
    select: {
      id: true,
      userId: true,
      presidentId: true,
      subCriterionId: true,
      goodScore: true,
      harmScore: true,
      outlierFlag: true,
    },
  });

  const plan = planOutlierChanges(
    scores.flatMap((s) =>
      s.goodScore === null || s.harmScore === null
        ? []
        : [{ ...s, goodScore: s.goodScore, harmScore: s.harmScore }]
    )
  );

  const stats: OutlierStats = {
    examinedGroups: plan.examinedGroups,
    flaggedThisRun: plan.flag.length,
    unflaggedThisRun: plan.unflag.length,
    reputationDecrements: 0,
  };
  if (plan.flag.length === 0 && plan.unflag.length === 0) return stats;

  await db.$transaction(
    async (tx) => {
      if (plan.unflag.length > 0) {
        await tx.userScore.updateMany({
          where: { id: { in: plan.unflag } },
          data: { outlierFlag: false },
        });
      }
      if (plan.flag.length === 0) return;

      const flagIds = plan.flag.map((f) => f.id);
      await tx.userScore.updateMany({
        where: { id: { in: flagIds } },
        data: { outlierFlag: true },
      });

      // Which of these scores have been charged before?
      const charged = await tx.auditLog.findMany({
        where: { action: PENALTY_ACTION, targetId: { in: flagIds } },
        select: { targetId: true },
      });
      const alreadyCharged = new Set(charged.map((c) => c.targetId));

      // One decrement per user per run, however many of their scores were
      // newly flagged, and only if at least one has never been charged.
      const uncharged = new Map<string, string[]>(); // userId → score ids
      for (const f of plan.flag) {
        if (alreadyCharged.has(f.id)) continue;
        const ids = uncharged.get(f.userId);
        if (ids) ids.push(f.id);
        else uncharged.set(f.userId, [f.id]);
      }

      for (const [userId, scoreIds] of uncharged) {
        const user = await tx.userProfile.findUnique({
          where: { id: userId },
          select: { reputationScore: true },
        });
        if (!user) continue;
        const current = Number(user.reputationScore);
        const next = Math.max(
          REPUTATION_FLOOR,
          Math.round((current - REPUTATION_DECREMENT) * 100) / 100
        );
        if (next < current) {
          await tx.userProfile.update({
            where: { id: userId },
            data: { reputationScore: next },
          });
          stats.reputationDecrements += 1;
        }
        // Record every score this charge covers, so none is charged again.
        await tx.auditLog.createMany({
          data: scoreIds.map((scoreId) => ({
            action: PENALTY_ACTION,
            actorId: null,
            targetType: "user_score",
            targetId: scoreId,
            metadata: { userId, reputationFrom: current, reputationTo: next },
          })),
        });
      }
    },
    { maxWait: 15_000, timeout: 120_000 }
  );

  return stats;
}
