import { sql, type SQL, type AnyColumn } from "drizzle-orm";

/** Characters folded to ASCII on the SQL side (Latvian, Estonian, German, French, Polish letters that are common in names). */
const FROM = "āčēģīķļņšūžõöäüéèêàáâçìíîòóôùúûñłśźżąęćńř";
const TO = "acegiklnsuzooaueeeaaaciiiooouuunlszzaecnr";

/** Lower-case, strip diacritics, `ё` -> `е`: the same folding as `fold()` in SQL, for the search term. */
const SHORT_I = String.fromCharCode(0x439);
export function foldTerm(q: string): string {
  // U+0439 (short i) is a letter of its own: NFD would split it and a search for a Russian surname with it found nothing (SQL `fold` keeps it).
  return q.toLowerCase().replace(/\u0439/g, "\u0000").normalize("NFD").replace(/\p{M}/gu, "").replace(/\u0000/g, SHORT_I).replace(/ё/g, "е").replace(/ł/g, "l").replace(/đ/g, "d").replace(/ø/g, "o");
}

/** SQL expression: the column lower-cased and without diacritics (so «Berz» finds «Bērziņa»). No extension required. */
export function fold(col: AnyColumn | SQL): SQL {
  return sql`translate(replace(lower(coalesce(${col}, '')), 'ё', 'е'), ${FROM}, ${TO})`;
}

/** Escape `%`, `_` and `\` so that user input is matched literally. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** `fold(col) like '%term%'`. Empty term matches nothing. */
export function foldLike(col: AnyColumn | SQL, term: string): SQL {
  return sql`${fold(col)} like ${`%${likeEscape(foldTerm(term.trim()))}%`}`;
}

/** Digits only, for phone matching: «+371 2000-0001» and «20000001» both match. */
export const digitsOnly = (s: string) => s.replace(/\D/g, "");

/** Split a query into words (max 6, each at least 1 char). «Berz 8441» -> ["berz", "8441"]. */
export function searchWords(q: string): string[] {
  return q.trim().split(/\s+/).filter(Boolean).slice(0, 6);
}

/**
 * Multi-word match: every word must be found in at least one of the columns (AND across words, OR across columns).
 * One word behaves like `or(foldLike(col, word) …)`. The whole phrase is also tried as a single substring, so «+371 2000» style input keeps working.
 */
export function foldWords(cols: (AnyColumn | SQL)[], q: string, extra?: (word: string) => SQL | undefined): SQL {
  const words = searchWords(q);
  const one = (w: string) => sql`(${sql.join([...cols.map((c) => foldLike(c, w)), ...(extra?.(w) ? [extra(w)!] : [])], sql` or `)})`;
  const perWord = sql`(${sql.join(words.map(one), sql` and `)})`;
  if (words.length < 2) return perWord;
  return sql`(${perWord} or ${sql.join(cols.map((c) => foldLike(c, q)), sql` or `)})`;
}
