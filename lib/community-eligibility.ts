// Whose contributions count toward the community numbers the site publishes.
// One definition, used by every aggregate, so moderation has an effect:
// suspending an account or flagging a score must change the published totals.
//
// These are Prisma `where` fragments. No imports, so any module can use them.

/** A user whose votes count: not suspended (soft-deleted). */
export const COUNTED_VOTER = { deletedAt: null } as const;

/** A user whose scores count: not suspended, and reputation above zero. */
export const COUNTED_SCORER = {
  deletedAt: null,
  reputationScore: { gt: 0 },
} as const;

/** A user score that counts: complete, not flagged as an outlier, from a counted scorer. */
export const COUNTED_SCORE = {
  goodScore: { not: null },
  harmScore: { not: null },
  outlierFlag: false,
  user: COUNTED_SCORER,
} as const;
