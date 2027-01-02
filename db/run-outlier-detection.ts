// One-shot CLI wrapper for the outlier-detection job.
//
//   pnpm tsx db/run-outlier-detection.ts
//
// Nothing schedules this. Run it by hand, or from a scheduler of your choice.
// It uses its own Prisma client (the app's lib/prisma.ts is server-only and
// cannot be loaded here) and reads DATABASE_URL the way the seed does.

import { PrismaClient } from "@prisma/client";
import { detectOutliers } from "../lib/outlier-detection";

const prisma = new PrismaClient();

async function main() {
  const startedAt = Date.now();
  const stats = await detectOutliers(prisma);
  const elapsed = Date.now() - startedAt;
  console.log("✓ Outlier detection complete");
  console.log(`  groups examined:        ${stats.examinedGroups}`);
  console.log(`  scores flagged:         ${stats.flaggedThisRun}`);
  console.log(`  scores unflagged:       ${stats.unflaggedThisRun}`);
  console.log(`  reputation decrements:  ${stats.reputationDecrements}`);
  console.log(`  elapsed:                ${elapsed}ms`);
}

main()
  .catch((e) => {
    console.error("✗ Outlier detection failed", e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
