// db/seed.ts runs these checks on every score file before its first write.
// They are what turns "a typo silently dropped a score" into a failed seed.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as yaml from "yaml";
import {
  SeedDataError,
  checkPresidentFile,
  deriveCatTenStatus,
  loadPresidentFiles,
  toCalendarDate,
  type SubCriterionRef,
} from "../seed-data";
import { presidentScoreSchema, type PresidentScoreYaml } from "../score-schema";

// A two-category, three-sub-criterion framework is enough to exercise the checks.
const FRAMEWORK: SubCriterionRef[] = [
  { number: "1.1", categoryNumber: 1 },
  { number: "1.2", categoryNumber: 1 },
  { number: "10.1", categoryNumber: 10 },
];

const evidence = () => ({
  citation: "A source",
  source_url: "https://example.com/source",
  source_type: "statistic",
  tier: 1,
  claim: "A claim.",
  direction: "good",
  verification_status: "verified",
});

const sub = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Sub ${id}`,
  good_score: 5,
  harm_score: 3,
  notes: "A note.",
  evidence: [evidence()],
  ...extra,
});

function file(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    president: "test_president",
    display_name: "Test President",
    term_start: "2001-01-20",
    term_end: "2009-01-20",
    party: "D",
    terms_served: 2,
    categories: [
      { category: 1, name: "One", sub_criteria: [sub("1.1"), sub("1.2")] },
      { category: 10, name: "Ten", sub_criteria: [sub("10.1")] },
    ],
    ...overrides,
  };
}

const problems = (raw: unknown, slug = "test_president") =>
  checkPresidentFile(slug, raw, FRAMEWORK).problems;

describe("checkPresidentFile", () => {
  it("accepts a complete, well-formed file", () => {
    const checked = checkPresidentFile("test_president", file(), FRAMEWORK);
    expect(checked.problems).toEqual([]);
    expect(checked.data?.display_name).toBe("Test President");
  });

  it("rejects a sub-criterion id that is not in the framework", () => {
    const raw = file({
      categories: [
        { category: 1, name: "One", sub_criteria: [sub("1.1"), sub("1.9")] },
        { category: 10, name: "Ten", sub_criteria: [sub("10.1")] },
      ],
    });
    // The typo is reported, and so is the score it would have dropped.
    expect(problems(raw)).toEqual([
      "sub-criterion 1.9: not in the framework",
      "sub-criterion 1.2: missing",
    ]);
  });

  it("rejects a missing sub-criterion", () => {
    const raw = file({
      categories: [
        { category: 1, name: "One", sub_criteria: [sub("1.1")] },
        { category: 10, name: "Ten", sub_criteria: [sub("10.1")] },
      ],
    });
    expect(problems(raw)).toEqual(["sub-criterion 1.2: missing"]);
  });

  it("rejects a sub-criterion listed twice or under the wrong category", () => {
    const raw = file({
      categories: [
        { category: 1, name: "One", sub_criteria: [sub("1.1"), sub("1.2"), sub("1.2")] },
        { category: 10, name: "Ten", sub_criteria: [sub("10.1"), sub("1.1")] },
      ],
    });
    expect(problems(raw)).toEqual([
      "sub-criterion 1.2: listed more than once",
      "sub-criterion 1.1: listed under category 10, belongs to category 1",
      "sub-criterion 1.1: listed more than once",
    ]);
  });

  it("rejects a category listed twice", () => {
    const raw = file({
      categories: [
        { category: 1, name: "One", sub_criteria: [sub("1.1")] },
        { category: 1, name: "One again", sub_criteria: [sub("1.2")] },
        { category: 10, name: "Ten", sub_criteria: [sub("10.1")] },
      ],
    });
    expect(problems(raw)).toEqual(["category 1: listed more than once"]);
  });

  it("rejects a file whose `president` is not its file name", () => {
    expect(problems(file(), "someone_else")).toEqual([
      'president: is "test_president", expected "someone_else"',
    ]);
  });

  it("reports schema problems with their path, and stops there", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ party: "Whig" }, "party"],
      [{ term_start: "January 2001" }, "term_start"],
      [{ term_start: undefined }, "term_start"],
      [{ terms_served: undefined }, "terms_served"],
      [{ in_office: "yes" }, "in_office"],
    ];
    for (const [override, field] of cases) {
      const found = problems(file(override));
      expect(found.length, field).toBeGreaterThan(0);
      expect(found[0].startsWith(`${field}:`), `${field}: ${found[0]}`).toBe(true);
    }
  });

  it("rejects a fractional score (the database would silently truncate it)", () => {
    const raw = file({
      categories: [
        { category: 1, name: "One", sub_criteria: [sub("1.1", { good_score: 7.5 }), sub("1.2")] },
        { category: 10, name: "Ten", sub_criteria: [sub("10.1")] },
      ],
    });
    const found = problems(raw);
    expect(found).toHaveLength(1);
    expect(found[0].startsWith("categories.0.sub_criteria.0.good_score:")).toBe(true);
  });

  it("rejects evidence with a missing or misspelled field instead of defaulting it", () => {
    const { direction: _direction, ...noDirection } = evidence();
    const typo = { ...evidence(), verifcation_status: "verified" };
    for (const bad of [noDirection, typo]) {
      const raw = file({
        categories: [
          { category: 1, name: "One", sub_criteria: [sub("1.1", { evidence: [bad] }), sub("1.2")] },
          { category: 10, name: "Ten", sub_criteria: [sub("10.1")] },
        ],
      });
      expect(problems(raw).length).toBeGreaterThan(0);
    }
  });

  it("accepts a president still in office (no term end) and unscored entries", () => {
    const raw = file({
      term_end: null,
      in_office: true,
      terms_served: "in_progress",
      categories: [
        { category: 1, name: "One", sub_criteria: [sub("1.1"), sub("1.2", { evidence: undefined })] },
        {
          category: 10,
          name: "Ten",
          insufficient_time_elapsed: true,
          sub_criteria: [
            sub("10.1", { good_score: null, harm_score: null, insufficient_time_elapsed: true, evidence: [] }),
          ],
        },
      ],
    });
    expect(problems(raw)).toEqual([]);
  });
});

describe("loadPresidentFiles", () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "seed-data-test-"));
    fs.writeFileSync(path.join(dir, "good.yaml"), yaml.stringify(file({ president: "good" })));
    fs.writeFileSync(
      path.join(dir, "bad.yaml"),
      yaml.stringify(
        file({
          president: "bad",
          categories: [
            { category: 1, name: "One", sub_criteria: [sub("1.1"), sub("1.7")] },
            { category: 10, name: "Ten", sub_criteria: [sub("10.1")] },
          ],
        })
      )
    );
    fs.writeFileSync(path.join(dir, "broken.yaml"), "president: [unclosed");
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("returns the parsed files when all are valid", () => {
    const loaded = loadPresidentFiles(dir, ["good"], FRAMEWORK);
    expect(loaded.map((p) => p.slug)).toEqual(["good"]);
    expect(loaded[0].data.categories).toHaveLength(2);
  });

  it("throws one error naming every problem in every file", () => {
    let thrown: unknown;
    try {
      loadPresidentFiles(dir, ["good", "bad", "broken", "absent"], FRAMEWORK);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(SeedDataError);
    const found = (thrown as SeedDataError).problems;
    expect(found).toContain("bad.yaml: sub-criterion 1.7: not in the framework");
    expect(found).toContain("bad.yaml: sub-criterion 1.2: missing");
    expect(found.some((p) => p.startsWith("broken.yaml: cannot be read"))).toBe(true);
    expect(found.some((p) => p.startsWith("absent.yaml: cannot be read"))).toBe(true);
    expect(found.some((p) => p.startsWith("good.yaml"))).toBe(false);
    expect((thrown as Error).message).toContain("4 problems");
  });
});

describe("deriveCatTenStatus", () => {
  const parse = (raw: unknown) => presidentScoreSchema.parse(raw) as PresidentScoreYaml;
  const withCat10 = (cat10: Record<string, unknown>, top: Record<string, unknown> = {}) =>
    parse(
      file({
        ...top,
        categories: [
          { category: 1, name: "One", sub_criteria: [sub("1.1"), sub("1.2")] },
          { category: 10, name: "Ten", sub_criteria: [sub("10.1")], ...cat10 },
        ],
      })
    );

  it("is normal by default", () => {
    expect(deriveCatTenStatus(withCat10({}))).toBe("normal");
  });

  it("is insufficient_time_elapsed in office, or when Cat 10 is marked unscorable", () => {
    expect(deriveCatTenStatus(withCat10({}, { in_office: true }))).toBe("insufficient_time_elapsed");
    expect(deriveCatTenStatus(withCat10({ insufficient_time_elapsed: true }))).toBe(
      "insufficient_time_elapsed"
    );
    expect(
      deriveCatTenStatus(
        withCat10({ sub_criteria: [sub("10.1", { insufficient_time_elapsed: true })] })
      )
    ).toBe("insufficient_time_elapsed");
  });

  it("is tentative_long_tail from the sub-criterion flag or the calibration summary", () => {
    expect(
      deriveCatTenStatus(withCat10({ sub_criteria: [sub("10.1", { tentative_long_tail: true })] }))
    ).toBe("tentative_long_tail");
    expect(
      deriveCatTenStatus(withCat10({}, { calibration_summary: { tentative_long_tail: true } }))
    ).toBe("tentative_long_tail");
  });

  it("does not read low_confidence as tentative (a partial term sets it too)", () => {
    expect(
      deriveCatTenStatus(withCat10({ sub_criteria: [sub("10.1", { low_confidence: true })] }))
    ).toBe("normal");
  });

  it("gives the expected status for the 16 real score files", () => {
    const scoresDir = path.resolve(__dirname, "..", "..", "scores");
    const byStatus: Record<string, string[]> = {};
    for (const name of fs.readdirSync(scoresDir).filter((f) => f.endsWith(".yaml")).sort()) {
      const data = parse(yaml.parse(fs.readFileSync(path.join(scoresDir, name), "utf-8")));
      (byStatus[deriveCatTenStatus(data)] ??= []).push(name.replace(/\.yaml$/, ""));
    }
    expect(byStatus.insufficient_time_elapsed).toEqual(["donald_trump_t2", "joe_biden"]);
    expect(byStatus.tentative_long_tail).toEqual(["barack_obama", "donald_trump_t1"]);
    expect(byStatus.normal).toHaveLength(12);
  });
});

describe("toCalendarDate", () => {
  it("reads YYYY-MM-DD as that calendar day in UTC", () => {
    expect(toCalendarDate("1945-04-12").toISOString()).toBe("1945-04-12T00:00:00.000Z");
  });
  it("passes a Date through", () => {
    const d = new Date("2001-01-20T00:00:00.000Z");
    expect(toCalendarDate(d)).toBe(d);
  });
});
