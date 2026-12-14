/**
 * Round 4: the «Формат» row of a post card always uses the glossary word — Reels · Карусель · Фото · Сторис. Cards stored earlier
 * said «пост», «post» or «Для ленты 4:5»; the view shows them in today's words. Pure.
 */
export type PostFormatId = "reel" | "carousel" | "post" | "story";
const WORD: Record<PostFormatId, string> = { reel: "Reels", carousel: "Карусель", post: "Фото", story: "Сторис" };

/** Any stored value of the row (an id, an old word) → the format id; unknown → null. */
export function postFormatIdOf(value: string): PostFormatId | null {
  const v = value.trim().toLowerCase();
  if (/^(reels?|видео|ролик)/u.test(v)) return "reel";
  if (/^(carousel|карусел)/u.test(v)) return "carousel";
  if (/^(story|stories|сторис|стори)/u.test(v)) return "story";
  if (/^(post|пост|фото|photo|для ленты)/u.test(v)) return "post";
  return null;
}
export const postFormatWord = (id: PostFormatId): string => WORD[id];

/** The rows of a card with the «Формат» row in the glossary word. */
export function normalizeFormatRows(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  return rows.map((r) => {
    if (!Array.isArray(r) || r[0] !== "Формат" || typeof r[1] !== "string") return r;
    const id = postFormatIdOf(r[1]);
    return id ? ["Формат", WORD[id]] : r;
  });
}
