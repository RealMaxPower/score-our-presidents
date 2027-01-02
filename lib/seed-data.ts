// Reads and checks scores/*.yaml for db/seed.ts. No database access, so the
// checks are unit-testable and the seed can run all of them before its first
// write.
//
// The seed used to trust the files: an unknown sub-criterion id was skipped
// with a warning, a missing one went unnoticed, and every evidence field had a
// silent default. A typo therefore dropped a score, or published a claim as
// "good / tier 2 / historical record", without anyone being told.

import * as fs from "fs";
import * as path from "path";
import * as yaml from "yaml";
import { presidentScoreSchema, type PresidentScoreYaml } from "./score-schema";

/** One entry of the framework's sub-criterion list. */
export interface SubCriterionRef {
  number: string;
  categoryNumber: number;
}

export interface CheckedPresidentFile {
  data?: PresidentScoreYaml;
  problems: string[];
}

/**
 * Check one parsed score file: the structural schema, then that it holds
 * exactly the framework's sub-criteria, each once, under its own category.
 */
export function checkPresidentFile(
  slug: string,
  raw: unknown,
  subCriteria: readonly SubCriterionRef[]
): CheckedPresidentFile {
  const parsed = presidentScoreSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      problems: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`
      ),
    };
  }
  const data = parsed.data;
  const problems: string[] = [];

  if (data.president !== slug) {
    problems.push(`president: is "${data.president}", expected "${slug}"`);
  }

  const expectedCategory = new Map(
    subCriteria.map((sub) => [sub.number, sub.categoryNumber])
  );
  const seenCategories = new Set<number>();
  const seenSubs = new Set<string>();

  for (const category of data.categories) {
    if (seenCategories.has(category.category)) {
      problems.push(`category ${category.category}: listed more than once`);
    }
    seenCategories.add(category.category);

    for (const sub of category.sub_criteria) {
      const belongsTo = expectedCategory.get(sub.id);
      if (belongsTo === undefined) {
        problems.push(`sub-criterion ${sub.id}: not in the framework`);
        continue;
      }
      if (belongsTo !== category.category) {
        problems.push(
          `sub-criterion ${sub.id}: listed under category ${category.category}, belongs to category ${belongsTo}`
        );
      }
      if (seenSubs.has(sub.id)) {
        problems.push(`sub-criterion ${sub.id}: listed more than once`);
      }
      seenSubs.add(sub.id);
    }
  }

  for (const sub of subCriteria) {
    if (!seenSubs.has(sub.number)) {
      problems.push(`sub-criterion ${sub.number}: missing`);
    }
  }

  return { data, problems };
}

export class SeedDataError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      `scores/*.yaml failed validation (${problems.length} problem${
        problems.length === 1 ? "" : "s"
      }):\n${problems.map((p) => `  - ${p}`).join("\n")}`
    );
    this.name = "SeedDataError";
  }
}

export interface LoadedPresident {
  slug: string;
  data: PresidentScoreYaml;
}

/**
 * Read and check every president's file. Throws one `SeedDataError` listing
 * every problem in every file, so nothing is written from a partly valid set.
 */
export function loadPresidentFiles(
  scoresDir: string,
  slugs: readonly string[],
  subCriteria: readonly SubCriterionRef[]
): LoadedPresident[] {
  const problems: string[] = [];
  const loaded: LoadedPresident[] = [];

  for (const slug of slugs) {
    const file = `${slug}.yaml`;
    let raw: unknown;
    try {
      raw = yaml.parse(fs.readFileSync(path.join(scoresDir, file), "utf-8"));
    } catch (err) {
      problems.push(`${file}: cannot be read (${(err as Error).message})`);
      continue;
    }
    const checked = checkPresidentFile(slug, raw, subCriteria);
    problems.push(...checked.problems.map((problem) => `${file}: ${problem}`));
    if (checked.data && checked.problems.length === 0) {
      loaded.push({ slug, data: checked.data });
    }
  }

  if (problems.length > 0) throw new SeedDataError(problems);
  return loaded;
}

export type CatTenStatus =
  | "normal"
  | "tentative_long_tail"
  | "insufficient_time_elapsed";

/**
 * Category 10 (long-tail consequences) status per spec v1.2 §9.4.
 *
 * - insufficient_time_elapsed: in office, or Cat 10 is marked as not yet
 *   scorable (on the category, or on every one of its sub-criteria).
 * - tentative_long_tail: a Cat 10 sub-criterion carries `tentative_long_tail`,
 *   or the file's calibration_summary does (where the files record it today).
 *
 * This used to read `low_confidence` on the first Cat 10 sub-criterion only,
 * which means something else (JFK's partial term also sets it).
 */
export function deriveCatTenStatus(data: PresidentScoreYaml): CatTenStatus {
  const cat10 = data.categories.find((c) => c.category === 10);
  const subs = cat10?.sub_criteria ?? [];

  if (
    data.in_office === true ||
    cat10?.insufficient_time_elapsed === true ||
    (subs.length > 0 && subs.every((s) => s.insufficient_time_elapsed === true))
  ) {
    return "insufficient_time_elapsed";
  }

  const summary = (data as { calibration_summary?: unknown }).calibration_summary;
  const summaryFlag =
    typeof summary === "object" &&
    summary !== null &&
    (summary as { tentative_long_tail?: unknown }).tentative_long_tail === true;

  if (summaryFlag || subs.some((s) => s.tentative_long_tail === true)) {
    return "tentative_long_tail";
  }
  return "normal";
}

/** `YYYY-MM-DD` (or a Date) to the UTC-midnight Date a `@db.Date` column takes. */
export function toCalendarDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(`${value}T00:00:00.000Z`);
}
