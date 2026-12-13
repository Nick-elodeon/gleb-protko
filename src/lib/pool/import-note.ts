/**
 * Round 3 (14.12): a file imported from the brand's own Instagram carried its raw note as the caption —
 * «Из Instagram (опубликовано 2026-11-18, карусель, слайд 2, ♥ 12) https://www.instagram.com/p/…». The card shows «Из Instagram · 18 нояб 2026»
 * and a small «Открыть ↗» link instead. Pure (the grid is a client component).
 */
const IMPORTED = /^\s*Из Instagram\b/iu;
const DAY = /(\d{4})-(\d{2})-(\d{2})/u;
const LINK = /https:\/\/(?:www\.)?instagram\.com\/[^\s)]+/iu;

export type ImportNote = { label: string; href: string | null };

/** null = not an Instagram import (the note is shown as it is). */
export function importNoteOf(note: string | null | undefined, locale = "ru-RU"): ImportNote | null {
  if (!note || !IMPORTED.test(note)) return null;
  const d = note.match(DAY);
  let when = "";
  if (d) {
    const at = new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), 12));
    const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(at).replace(/\.$/u, "");
    when = ` · ${Number(d[3])} ${month} ${d[1]}`;
  }
  return { label: `Из Instagram${when}`, href: note.match(LINK)?.[0] ?? null };
}
