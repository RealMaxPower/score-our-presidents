// Score Our Presidents — Database Seed Script
// Loads Phase 1 scoring data into Postgres via Prisma
//
// Usage:
//   npm install -D ts-node @types/node yaml
//   npx prisma db seed
//
// Or directly:
//   npx ts-node db/seed.ts

import { PrismaClient } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'yaml';
import { LENS_PRESETS } from '../lib/lens-presets';
import { CATEGORIES, PRESIDENT_SLUGS, SUB_CRITERIA } from '../lib/taxonomy';

const prisma = new PrismaClient();

// Reference data (13 categories, 56 sub-criteria, the 16 president slugs)
// lives in lib/taxonomy.ts; the 9 lens weight vectors in lib/lens-presets.ts.
// Both validate their sums to 100 at import time.

// ============================================================
// Seed runner
// ============================================================

async function main() {
  console.log('🌱 Starting Score Our Presidents seed...');

  // 1. Load categories
  console.log('📚 Loading 13 categories...');
  const categoryRecords: Record<number, string> = {}; // number → id
  for (const cat of CATEGORIES) {
    const record = await prisma.category.upsert({
      where: { number: cat.number },
      update: {
        defaultWeight: cat.defaultWeight,
        weightRevisionNote: cat.revisionNote ?? null,
        weightSourceTag: cat.source,
      },
      create: {
        number: cat.number,
        name: cat.name,
        defaultWeight: cat.defaultWeight,
        weightRevisionNote: cat.revisionNote ?? null,
        weightSourceTag: cat.source,
      },
    });
    categoryRecords[cat.number] = record.id;
  }

  // 2. Load sub-criteria
  console.log('🔢 Loading 56 sub-criteria...');
  const subCriterionRecords: Record<string, string> = {}; // number → id
  for (const sub of SUB_CRITERIA) {
    const record = await prisma.subCriterion.upsert({
      where: { number: sub.number },
      update: { name: sub.name },
      create: {
        number: sub.number,
        categoryId: categoryRecords[sub.categoryNumber],
        name: sub.name,
      },
    });
    subCriterionRecords[sub.number] = record.id;
  }

  // 3. Load lens presets + weights
  console.log('🎭 Loading 9 lens presets with 117 weight values...');
  for (const lens of LENS_PRESETS) {
    const lensRecord = await prisma.lensPreset.upsert({
      where: { slug: lens.slug },
      update: { displayName: lens.displayName, description: lens.description },
      create: {
        slug: lens.slug,
        displayName: lens.displayName,
        description: lens.description,
        orderIndex: lens.orderIndex,
      },
    });

    for (const [catNum, weight] of Object.entries(lens.weights)) {
      const categoryId = categoryRecords[parseInt(catNum)];
      await prisma.lensWeight.upsert({
        where: { lensPresetId_categoryId: { lensPresetId: lensRecord.id, categoryId } },
        update: { weight },
        create: { lensPresetId: lensRecord.id, categoryId, weight },
      });
    }
  }

  // 4. Load presidents + expert scores + evidence from YAML files
  console.log('👤 Loading 16 presidents from YAML files...');
  const scoresDir = path.resolve(__dirname, '..', 'scores');

  let totalScores = 0;
  let totalEvidence = 0;
  let totalDroppedScores = 0;

  for (let i = 0; i < PRESIDENT_SLUGS.length; i++) {
    const slug = PRESIDENT_SLUGS[i];
    const yamlPath = path.join(scoresDir, `${slug}.yaml`);
    const yamlContent = fs.readFileSync(yamlPath, 'utf-8');
    const data = yaml.parse(yamlContent);

    // Upsert president
    const president = await prisma.president.upsert({
      where: { slug },
      update: {
        displayName: data.display_name,
        anchorStatus: data.anchor_status ?? null,
        calibrationAnchor: data.calibration_anchor ?? false,
        inOffice: data.in_office ?? false,
      },
      create: {
        slug,
        displayName: data.display_name,
        termStart: new Date(data.term_start),
        termEnd: data.term_end ? new Date(data.term_end) : null,
        party: data.party,
        termsServed: String(data.terms_served),
        calibrationAnchor: data.calibration_anchor ?? false,
        anchorStatus: data.anchor_status ?? null,
        inOffice: data.in_office ?? false,
        catTenStatus: deriveCatTenStatus(data),
        partialTermNote: data.partial_term_note ?? null,
        orderIndex: i + 1,
      },
    });

    // Insert expert scores + evidence
    for (const cat of data.categories) {
      for (const sub of cat.sub_criteria) {
        const subCriterionId = subCriterionRecords[sub.id];
        if (!subCriterionId) {
          console.warn(`⚠️  Sub-criterion ${sub.id} not found in reference data; skipping`);
          continue;
        }

        const insufficient = sub.insufficient_time_elapsed ?? false;
        if (insufficient && sub.good_score === null) totalDroppedScores++;

        const expertScore = await prisma.expertScore.upsert({
          where: {
            presidentId_subCriterionId: { presidentId: president.id, subCriterionId },
          },
          update: {
            goodScore: sub.good_score,
            harmScore: sub.harm_score,
            lowConfidence: sub.low_confidence ?? false,
            insufficientTimeElapsed: insufficient,
            tentativeLongTail: sub.tentative_long_tail ?? false,
            partialTermLongTail: sub.partial_term_long_tail ?? false,
            eraContext: sub.era_context ?? null,
            scoreStatus: sub.score_status ?? null,
            notes: sub.notes ?? '',
          },
          create: {
            presidentId: president.id,
            subCriterionId,
            goodScore: sub.good_score,
            harmScore: sub.harm_score,
            lowConfidence: sub.low_confidence ?? false,
            insufficientTimeElapsed: insufficient,
            tentativeLongTail: sub.tentative_long_tail ?? false,
            partialTermLongTail: sub.partial_term_long_tail ?? false,
            eraContext: sub.era_context ?? null,
            scoreStatus: sub.score_status ?? null,
            notes: sub.notes ?? '',
          },
        });
        totalScores++;

        // Insert evidence
        if (sub.evidence && Array.isArray(sub.evidence)) {
          // Clear existing evidence for idempotent reseeding
          await prisma.evidence.deleteMany({ where: { expertScoreId: expertScore.id } });

          for (const ev of sub.evidence) {
            await prisma.evidence.create({
              data: {
                expertScoreId: expertScore.id,
                sourceUrl: ev.source_url ?? null,
                citation: ev.citation ?? null,
                sourceType: ev.source_type ?? 'historical_record',
                tier: ev.tier ?? 2,
                claim: ev.claim ?? '',
                verbatimQuote: ev.verbatim_quote ?? null,
                direction: ev.direction ?? 'good',
                verificationStatus: ev.verification_status ?? 'pending',
              },
            });
            totalEvidence++;
          }
        }
      }
    }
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

function deriveCatTenStatus(data: any): string {
  // Per v1.2 §9.4
  if (data.in_office) return 'insufficient_time_elapsed';
  // Check if Cat 10 has null scores
  const cat10 = data.categories?.find((c: any) => c.category === 10);
  if (cat10?.sub_criteria?.[0]?.insufficient_time_elapsed) return 'insufficient_time_elapsed';
  if (cat10?.sub_criteria?.[0]?.low_confidence) return 'tentative_long_tail';
  return 'normal';
}

main()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
