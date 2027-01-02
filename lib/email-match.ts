// Exact, case-insensitive email matching.
//
// Prisma's `{ equals: value, mode: "insensitive" }` is an ILIKE in Postgres,
// and the value is used as the pattern unescaped: `_` matches any one
// character and `%` any run of them. Measured: a filter for a_b@example.com
// also matched a.b@example.com and axb@example.com. That is harmless for a
// search box and wrong for anything that must hit one account, such as a
// delete. Use the insensitive filter to fetch candidates, then narrow them
// with this.

export function withExactEmail<T extends { email: string | null }>(
  rows: readonly T[],
  email: string
): T[] {
  const wanted = email.toLowerCase();
  return rows.filter((row) => row.email !== null && row.email.toLowerCase() === wanted);
}
