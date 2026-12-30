// Community-weights aggregation: per-category median + IQR over the users
// who have saved a complete weight vector and who qualify (email verified,
// account at least QUALIFYING_AGE_DAYS old, not suspended).
//
// The age cutoff is small (1 day) and invisible to contributors — their
// weight vector lands the moment they save it; this just keeps fresh-zero-age
// bot accounts from instantly moving the median.
//
// Display threshold: the page is gated on DISPLAY_MIN_USERS *contributors*,
// meaning qualifying users who actually saved weights. It used to count every
// qualifying account, so 100 sign-ups and 2 saved vectors published the
// median of 2 labelled "N = 100".

import { prisma } from "./prisma";
import { summarizeWeights } from "./community-math";

export const DISPLAY_MIN_USERS = 100;
export const QUALIFYING_AGE_DAYS = 1;

export interface CommunityCategoryWeight {
  categoryId: string;
  categoryNumber: number;
  categoryName: string;
  defaultWeight: number;
  median: number;
  q1: number;
  q3: number;
  iqr: number;
  contributorCount: number;
}

export interface CommunityWeightsAggregate {
  /** Qualifying users with a complete saved weight vector. */
  contributorCount: number;
  shouldDisplay: boolean;
  perCategory: CommunityCategoryWeight[];
}

export async function getCommunityWeights(): Promise<CommunityWeightsAggregate> {
  // Cutoff: users created at least QUALIFYING_AGE_DAYS days ago
  const cutoff = new Date(
    Date.now() - QUALIFYING_AGE_DAYS * 24 * 60 * 60 * 1000
  );

  const [categories, weightRows] = await Promise.all([
    prisma.category.findMany({
      orderBy: { number: "asc" },
      select: { id: true, number: true, name: true, defaultWeight: true },
    }),
    prisma.userWeight.findMany({
      where: {
        user: {
          emailVerified: true,
          accountCreatedAt: { lte: cutoff },
          deletedAt: null,
        },
      },
      select: { userId: true, categoryId: true, weight: true },
    }),
  ]);

  const summary = summarizeWeights(
    weightRows.map((w) => ({
      userId: w.userId,
      categoryId: w.categoryId,
      weight: Number(w.weight),
    })),
    categories.map((c) => c.id)
  );

  const perCategory: CommunityCategoryWeight[] = categories.map((c) => {
    const stats = summary.perCategory.get(c.id) ?? { median: 0, q1: 0, q3: 0 };
    return {
      categoryId: c.id,
      categoryNumber: c.number,
      categoryName: c.name,
      defaultWeight: Number(c.defaultWeight),
      median: stats.median,
      q1: stats.q1,
      q3: stats.q3,
      iqr: stats.q3 - stats.q1,
      contributorCount: summary.contributorCount,
    };
  });

  return {
    contributorCount: summary.contributorCount,
    shouldDisplay: summary.contributorCount >= DISPLAY_MIN_USERS,
    perCategory,
  };
}
