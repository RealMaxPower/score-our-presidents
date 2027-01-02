// Score Our Presidents — Database Seed Script
// Loads the reference data and the 16 score files into Postgres via Prisma.
//
// Usage:
//   pnpm db:seed
//
// Safe to re-run: every row is upserted, and a re-run brings existing rows
// fully in line with the files (metadata, scores and evidence). Every score
// file is validated before the first write, and each president is written in
// one transaction, so a bad file or a failure part-way leaves the database as
// it was rather than half-updated.

import { PrismaClient } from '@prisma/client';
import * as path from 'path';
import { LENS_PRESETS } from '../lib/lens-presets';
import { CATEGORIES, PRESIDENT_SLUGS, SUB_CRITERIA } from '../lib/taxonomy';
import {
  deriveCatTenStatus,
  loadPresidentFiles,
  SeedDataError,
  toCalendarDate,
} from '../lib/seed-data';

const prisma = new PrismaClient();

// The seed runs against hosted databases too, where each statement is a
// network round trip. Prisma's default 5s transaction limit is too short for
// ~200 statements; allow two minutes per transaction.
const TX_OPTIONS = { maxWait: 15_000, timeout: 120_000 };

// Reference data (13 categories, 56 sub-criteria, the 16 president slugs)
// lives in lib/taxonomy.ts; the 9 lens weight vectors in lib/lens-presets.ts.
// Both validate their sums to 100 at import time.

// ============================================================
// Seed runner
// ============================================================

async function main() {
  console.log('🌱 Starting Score Our Presidents seed...');

  // 0. Read and validate every score file before the first write.
  const scoresDir = path.resolve(__dirname, '..', 'scores');
  const presidents = loadPresidentFiles(scoresDir, PRESIDENT_SLUGS, SUB_CRITERIA);
  console.log(`🔎 Validated ${presidents.length} score files`);

  // 1–3. Reference data, in one transaction.
  console.log('📚 Loading 13 categories, 56 sub-criteria, 9 lens presets with 117 weight values...');
  const subCriterionRecords: Record<string, string> = {}; // number → id
  await prisma.$transaction(async (tx) => {
    const categoryRecords: Record<number, string> = {}; // number → id
    for (const cat of CATEGORIES) {
      const fields = {
        name: cat.name,
        defaultWeight: cat.defaultWeight,
        weightRevisionNote: cat.revisionNote ?? null,
        weightSourceTag: cat.source,
      };
      const record = await tx.category.upsert({
        where: { number: cat.number },
        update: fields,
        create: { number: cat.number, ...fields },
      });
      categoryRecords[cat.number] = record.id;
    }

    for (const sub of SUB_CRITERIA) {
      const fields = { categoryId: categoryRecords[sub.categoryNumber], name: sub.name };
      const record = await tx.subCriterion.upsert({
        where: { number: sub.number },
        update: fields,
        create: { number: sub.number, ...fields },
      });
      subCriterionRecords[sub.number] = record.id;
    }

    for (const lens of LENS_PRESETS) {
      const fields = {
        displayName: lens.displayName,
        description: lens.description,
        orderIndex: lens.orderIndex,
      };
      const lensRecord = await tx.lensPreset.upsert({
        where: { slug: lens.slug },
        update: fields,
        create: { slug: lens.slug, ...fields },
      });

      for (const [catNum, weight] of Object.entries(lens.weights)) {
        const categoryId = categoryRecords[parseInt(catNum)];
        await tx.lensWeight.upsert({
          where: { lensPresetId_categoryId: { lensPresetId: lensRecord.id, categoryId } },
          update: { weight },
          create: { lensPresetId: lensRecord.id, categoryId, weight },
        });
      }
    }
  }, TX_OPTIONS);

  // 4. Presidents + expert scores + evidence. One transaction per president:
  //    a president is either fully in line with their file, or untouched.
  console.log('👤 Loading 16 presidents from YAML files...');
  let totalScores = 0;
  let totalEvidence = 0;
  let totalDroppedScores = 0;

  for (let i = 0; i < presidents.length; i++) {
    const { slug, data } = presidents[i];

    const counts = await prisma.$transaction(async (tx) => {
      // Every field is written on update as well as on create, so editing a
      // term date, party or note in a file reaches an existing database.
      const fields = {
        displayName: data.display_name,
        termStart: toCalendarDate(data.term_start),
        termEnd: data.term_end ? toCalendarDate(data.term_end) : null,
        party: data.party,
        termsServed: String(data.terms_served),
        calibrationAnchor: data.calibration_anchor ?? false,
        anchorStatus: data.anchor_status ?? null,
        inOffice: data.in_office ?? false,
        catTenStatus: deriveCatTenStatus(data),
        partialTermNote: data.partial_term_note ?? null,
        orderIndex: i + 1,
      };
      const president = await tx.president.upsert({
        where: { slug },
        update: fields,
        create: { slug, ...fields },
      });

      let scores = 0;
      let dropped = 0;
      const evidenceRows = [];

      for (const cat of data.categories) {
        for (const sub of cat.sub_criteria) {
          // loadPresidentFiles() guarantees every id is a known sub-criterion.
          const subCriterionId = subCriterionRecords[sub.id];
          const insufficient = sub.insufficient_time_elapsed ?? false;
          if (insufficient && sub.good_score === null) dropped++;

          const scoreFields = {
            goodScore: sub.good_score,
            harmScore: sub.harm_score,
            lowConfidence: sub.low_confidence ?? false,
            insufficientTimeElapsed: insufficient,
            tentativeLongTail: sub.tentative_long_tail ?? false,
            partialTermLongTail: sub.partial_term_long_tail ?? false,
            eraContext: sub.era_context ?? null,
            scoreStatus: sub.score_status ?? null,
            notes: sub.notes ?? '',
          };
          const expertScore = await tx.expertScore.upsert({
            where: {
              presidentId_subCriterionId: { presidentId: president.id, subCriterionId },
            },
            update: scoreFields,
            create: { presidentId: president.id, subCriterionId, ...scoreFields },
          });
          scores++;

          for (const ev of sub.evidence ?? []) {
            evidenceRows.push({
              expertScoreId: expertScore.id,
              sourceUrl: ev.source_url,
              citation: ev.citation ?? null,
              sourceType: ev.source_type,
              tier: ev.tier,
              claim: ev.claim,
              verbatimQuote: ev.verbatim_quote ?? null,
              direction: ev.direction,
              verificationStatus: ev.verification_status,
            });
          }
        }
      }

      // Replace this president's expert evidence with what the file holds
      // now. Always, so evidence removed from a file is removed here too.
      await tx.evidence.deleteMany({
        where: { expertScore: { presidentId: president.id } },
      });
      if (evidenceRows.length > 0) {
        await tx.evidence.createMany({ data: evidenceRows });
      }

      return { scores, dropped, evidence: evidenceRows.length };
    }, TX_OPTIONS);

    totalScores += counts.scores;
    totalDroppedScores += counts.dropped;
    totalEvidence += counts.evidence;
  }

  // 5. Insert spec version record
  await prisma.specVersion.upsert({
    where: { version: 'v1.2' },
    update: { isActive: true },
    create: {
      version: 'v1.2',
      releasedAt: new Date('2026-05-11'),
      description: 'Workstream A structural changes: 13 categories, 56 sub-criteria, 8 lens presets, 5 calibration anchors.',
      isActive: true,
    },
  });

  console.log('✅ Seed complete.');
  console.log(`   - 13 categories`);
  console.log(`   - 56 sub-criteria`);
  console.log(`   - 9 lens presets with 117 weight values`);
  console.log(`   - 16 presidents`);
  console.log(`   - ${totalScores} expert scores (${totalDroppedScores} Cat 10 dropped for Biden/Trump T2)`);
  console.log(`   - ${totalEvidence} evidence items`);
}

main()
  .catch((e) => {
    if (e instanceof SeedDataError) {
      // Nothing was written. Print the list without a stack trace.
      console.error(`❌ Seed aborted before any write.\n${e.message}`);
    } else {
      console.error('❌ Seed failed:', e);
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
