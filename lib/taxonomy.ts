// The framework's fixed structure: 13 categories, 56 sub-criteria, 16
// presidents. Single source of truth for the seed, the tests and the scripts
// that walk scores/*.yaml (the president list used to be copied into each).
//
// Keep this file free of runtime dependencies (no Prisma, no DB) so it can be
// loaded by the seed script, by Next.js, by scripts and by unit tests.

export interface CategoryDef {
  number: number;
  name: string;
  defaultWeight: number;
  source: string;
  revisionNote?: string;
}

// Categories and default weights (v1.2 + Workstream C v1.3 revisions).
export const CATEGORIES: CategoryDef[] = [
  { number: 1, name: "Economic outcomes", defaultWeight: 9, source: "published_methodology" },
  { number: 2, name: "Foreign policy & war", defaultWeight: 11, source: "published_methodology" },
  { number: 3, name: "Civil rights & equality", defaultWeight: 9, source: "published_methodology" },
  { number: 4, name: "Civil liberties & rule of law", defaultWeight: 8, source: "published_methodology" },
  { number: 5, name: "Domestic welfare & health", defaultWeight: 9, source: "published_methodology" },
  { number: 6, name: "Environmental stewardship", defaultWeight: 6, source: "published_methodology" },
  { number: 7, name: "Crisis management", defaultWeight: 9, source: "published_methodology" },
  { number: 8, name: "Institutional integrity", defaultWeight: 8, source: "published_methodology", revisionNote: "v1.3: 7% → 8% per Workstream C" },
  { number: 9, name: "Democratic health", defaultWeight: 8, source: "published_methodology" },
  { number: 10, name: "Long-tail consequences", defaultWeight: 7, source: "published_methodology" },
  { number: 11, name: "Decorum & conduct", defaultWeight: 4, source: "published_methodology" },
  { number: 12, name: "Effect on populace", defaultWeight: 6, source: "published_methodology" },
  { number: 13, name: "Immigration & demographics", defaultWeight: 6, source: "cowork_derived", revisionNote: "v1.3: 7% → 6% per Workstream C" },
];

const defaultSum = CATEGORIES.reduce((s, c) => s + c.defaultWeight, 0);
if (defaultSum !== 100) {
  throw new Error(`Default weights sum to ${defaultSum}, not 100`);
}

export interface SubCriterionDef {
  number: string;
  categoryNumber: number;
  name: string;
}

export const SUB_CRITERIA: SubCriterionDef[] = [
  // Cat 1
  { number: "1.1", categoryNumber: 1, name: "Growth & employment" },
  { number: "1.2", categoryNumber: 1, name: "Inequality & mobility" },
  { number: "1.3", categoryNumber: 1, name: "Fiscal trajectory" },
  { number: "1.4", categoryNumber: 1, name: "Worker conditions & wages" },
  // Cat 2
  { number: "2.1", categoryNumber: 2, name: "War & peace decisions" },
  { number: "2.2", categoryNumber: 2, name: "Alliance management" },
  { number: "2.3", categoryNumber: 2, name: "Diplomacy & soft power" },
  { number: "2.4", categoryNumber: 2, name: "Civilian impact" },
  // Cat 3 (v1.2 added 3.5)
  { number: "3.1", categoryNumber: 3, name: "Racial equity" },
  { number: "3.2", categoryNumber: 3, name: "Gender equity" },
  { number: "3.3", categoryNumber: 3, name: "LGBTQ+ rights" },
  { number: "3.4", categoryNumber: 3, name: "Disability & other protected classes" },
  { number: "3.5", categoryNumber: 3, name: "Tribal & indigenous policy" },
  // Cat 4
  { number: "4.1", categoryNumber: 4, name: "Speech & press posture" },
  { number: "4.2", categoryNumber: 4, name: "Search, seizure, and surveillance" },
  { number: "4.3", categoryNumber: 4, name: "Executive restraint" },
  { number: "4.4", categoryNumber: 4, name: "Transparency & FOIA" },
  // Cat 5
  { number: "5.1", categoryNumber: 5, name: "Healthcare access & outcomes" },
  { number: "5.2", categoryNumber: 5, name: "Education" },
  { number: "5.3", categoryNumber: 5, name: "Safety net" },
  { number: "5.4", categoryNumber: 5, name: "Housing & cost of living" },
  // Cat 6
  { number: "6.1", categoryNumber: 6, name: "Climate posture" },
  { number: "6.2", categoryNumber: 6, name: "Air & water regulation" },
  { number: "6.3", categoryNumber: 6, name: "Public lands & conservation" },
  { number: "6.4", categoryNumber: 6, name: "Biodiversity & wildlife" },
  // Cat 7
  { number: "7.1", categoryNumber: 7, name: "Speed of response" },
  { number: "7.2", categoryNumber: 7, name: "Effectiveness of action" },
  { number: "7.3", categoryNumber: 7, name: "Honesty with the public during crisis" },
  { number: "7.4", categoryNumber: 7, name: "Long-term resolution of the crisis" },
  // Cat 8 (v1.2 split 8.4 into 8.4-8.7)
  { number: "8.1", categoryNumber: 8, name: "Personal ethics & conduct in office" },
  { number: "8.2", categoryNumber: 8, name: "Administration ethics" },
  { number: "8.3", categoryNumber: 8, name: "Norm adherence" },
  { number: "8.4", categoryNumber: 8, name: "Judicial appointment quality" },
  { number: "8.5", categoryNumber: 8, name: "Judicial appointment selection ethics" },
  { number: "8.6", categoryNumber: 8, name: "Judicial activism vs. restraint posture" },
  { number: "8.7", categoryNumber: 8, name: "Confirmation-process conduct" },
  // Cat 9
  { number: "9.1", categoryNumber: 9, name: "Voting access" },
  { number: "9.2", categoryNumber: 9, name: "Press relationship" },
  { number: "9.3", categoryNumber: 9, name: "Political violence" },
  { number: "9.4", categoryNumber: 9, name: "Polarization contribution" },
  // Cat 10
  { number: "10.1", categoryNumber: 10, name: "Policy durability" },
  { number: "10.2", categoryNumber: 10, name: "Institutional damage that persisted" },
  { number: "10.3", categoryNumber: 10, name: "Generational & demographic impact" },
  { number: "10.4", categoryNumber: 10, name: "Geopolitical aftermath" },
  // Cat 11
  { number: "11.1", categoryNumber: 11, name: "Dignity of office" },
  { number: "11.2", categoryNumber: 11, name: "Rhetoric & tone" },
  { number: "11.3", categoryNumber: 11, name: "Respect for tradition & ceremony" },
  { number: "11.4", categoryNumber: 11, name: "Model behavior" },
  // Cat 12
  { number: "12.1", categoryNumber: 12, name: "Domestic morale & national mood" },
  { number: "12.2", categoryNumber: 12, name: "Social cohesion vs. division" },
  { number: "12.3", categoryNumber: 12, name: "International standing" },
  { number: "12.4", categoryNumber: 12, name: "Foreign public sentiment" },
  // Cat 13 (new in v1.2)
  { number: "13.1", categoryNumber: 13, name: "Legal immigration policy" },
  { number: "13.2", categoryNumber: 13, name: "Enforcement & treatment of unauthorized migrants" },
  { number: "13.3", categoryNumber: 13, name: "Refugee & asylum policy" },
  { number: "13.4", categoryNumber: 13, name: "Demographic and labor-market impact" },
];

// The 16 scored presidencies in chronological order. Each has a
// scores/<slug>.yaml file.
export const PRESIDENT_SLUGS = [
  "franklin_d_roosevelt", "harry_s_truman", "dwight_d_eisenhower", "john_f_kennedy",
  "lyndon_b_johnson", "richard_nixon", "gerald_ford", "jimmy_carter",
  "ronald_reagan", "george_h_w_bush", "bill_clinton", "george_w_bush",
  "barack_obama", "donald_trump_t1", "joe_biden", "donald_trump_t2",
] as const;

export type PresidentSlug = (typeof PRESIDENT_SLUGS)[number];
