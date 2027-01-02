// The score files, the seed and the app must agree on the framework's shape:
// 13 categories, 56 sub-criteria, 16 presidents. The seed used to skip an
// unknown sub-criterion id with a warning and never notice a missing one, so
// a typo in a YAML id silently dropped a score.

import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as yaml from "yaml";
import { LENS_WEIGHTS } from "../lens-presets";
import { CATEGORIES, PRESIDENT_SLUGS, SUB_CRITERIA } from "../taxonomy";

const SCORES_DIR = path.resolve(__dirname, "..", "..", "scores");

type YamlFile = {
  president: string;
  categories: Array<{
    category: number;
    name: string;
    sub_criteria: Array<{ id: string; name: string }>;
  }>;
};

const load = (slug: string) =>
  yaml.parse(fs.readFileSync(path.join(SCORES_DIR, `${slug}.yaml`), "utf-8")) as YamlFile;

// Known drift, tracked for correction in the score files: all 16 name
// category 11 "Decorum & conduct of office"; the spec and the seed say
// "Decorum & conduct". Remove this entry when the files are renamed.
const KNOWN_CATEGORY_NAME_DRIFT: Record<number, string> = {
  11: "Decorum & conduct of office",
};

describe("taxonomy", () => {
  it("has 13 categories numbered 1–13 whose default weights are the default lens", () => {
    expect(CATEGORIES.map((c) => c.number)).toEqual(
      Array.from({ length: 13 }, (_, i) => i + 1)
    );
    expect(
      Object.fromEntries(CATEGORIES.map((c) => [c.number, c.defaultWeight]))
    ).toEqual(LENS_WEIGHTS.default);
  });

  it("has 56 unique sub-criteria, each numbered under its own category", () => {
    expect(SUB_CRITERIA).toHaveLength(56);
    expect(new Set(SUB_CRITERIA.map((s) => s.number)).size).toBe(56);
    for (const sub of SUB_CRITERIA) {
      expect(sub.number.startsWith(`${sub.categoryNumber}.`), sub.number).toBe(true);
    }
  });

  it("lists exactly the score files on disk", () => {
    const onDisk = fs
      .readdirSync(SCORES_DIR)
      .filter((f) => f.endsWith(".yaml"))
      .map((f) => f.replace(/\.yaml$/, ""))
      .sort();
    expect(onDisk).toEqual([...PRESIDENT_SLUGS].sort());
  });
});

describe("scores/*.yaml match the taxonomy", () => {
  it.each(PRESIDENT_SLUGS)("%s", (slug) => {
    const file = load(slug);
    expect(file.president).toBe(slug);

    expect(file.categories.map((c) => c.category)).toEqual(
      CATEGORIES.map((c) => c.number)
    );
    for (const cat of file.categories) {
      const expected = CATEGORIES.find((c) => c.number === cat.category)!;
      expect(cat.name, `category ${cat.category} name`).toBe(
        KNOWN_CATEGORY_NAME_DRIFT[cat.category] ?? expected.name
      );
      // Same ids, same names, same order, under the right category.
      expect(cat.sub_criteria.map((s) => ({ number: s.id, name: s.name }))).toEqual(
        SUB_CRITERIA.filter((s) => s.categoryNumber === cat.category).map((s) => ({
          number: s.number,
          name: s.name,
        }))
      );
    }
  });
});
