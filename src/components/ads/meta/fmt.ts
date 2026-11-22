/** Number formats of the Meta screen: euro with a non-breaking space, Russian separators. */
export const eur = (cents: number | null | undefined, d?: number) => {
  if (cents == null) return "—";
  // без явного `d`: целые суммы без копеек, дробные с копейками (одно правило на всё приложение)
  const dd = d ?? (Math.round(cents) % 100 === 0 ? 0 : 2);
  return `${(cents / 100).toLocaleString("ru-RU", { minimumFractionDigits: dd, maximumFractionDigits: dd })} €`;
};
/**
 * Price of one click, one lead or 1000 views (B5). It used to round to ONE decimal: 1,8 cent became «0,0 €». Now amounts under 10 € keep two decimals
 * (`eur1(1.8)` = «0,02 €») and a non-zero price that would still show «0,00 €» keeps three («0,004 €»). From 10 € one decimal as before.
 */
export const eur1 = (cents: number | null | undefined) => {
  if (cents == null) return "—";
  const a = Math.abs(cents);
  if (a === 0 || a >= 1000) return eur(cents, a === 0 ? 0 : 1);
  return eur(cents, a < 0.5 ? 3 : 2);
};
export const num = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("ru-RU"));
export const pct = (x: number | null | undefined, d = 1) => (x == null ? "—" : `${(x * 100).toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d })} %`);
export const dec = (x: number | null | undefined, d = 1) => (x == null ? "—" : x.toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d }));
/** Relative change as «+12 %» (null when there is nothing to compare with). */
export function delta(cur: number, prev: number | null | undefined): string | null {
  if (prev == null || prev === 0) return null;
  const d = (cur - prev) / prev;
  return `${d >= 0 ? "+" : "−"}${Math.abs(d * 100).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} %`;
}
export const DOW = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
/** Order Monday first. */
export const DOW_ORDER = [1, 2, 3, 4, 5, 6, 0];

const STATUS_RU: Record<string, string> = {
  ACTIVE: "Включена", PAUSED: "Пауза", CAMPAIGN_PAUSED: "Кампания на паузе", ADSET_PAUSED: "Группа на паузе", IN_PROCESS: "Обработка", WITH_ISSUES: "Есть проблемы",
  PENDING_REVIEW: "На проверке", DISAPPROVED: "Отклонено", PREAPPROVED: "Одобрено заранее", PENDING_BILLING_INFO: "Нужна оплата", ARCHIVED: "Архив", DELETED: "Удалена",
};
export const statusRu = (s: string | null | undefined) => (s ? STATUS_RU[s.toUpperCase()] ?? s : "");
export const statusTone = (s: string | null | undefined): "done" | "muted" | "problem" | "waiting" | "neutral" => {
  const x = (s ?? "").toUpperCase();
  if (x === "ACTIVE") return "done";
  if (!x) return "neutral";
  if (x === "DISAPPROVED" || x === "WITH_ISSUES" || x === "PENDING_BILLING_INFO") return "problem";
  if (x === "PENDING_REVIEW" || x === "IN_PROCESS" || x === "PREAPPROVED") return "waiting";
  return "muted";
};

const AGE_GENDER: Record<string, string> = { female: "женщины", male: "мужчины", unknown: "пол не указан" };
const PLATFORM: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", messenger: "Messenger", audience_network: "Audience Network", threads: "Threads" };
const POSITION: Record<string, string> = { feed: "лента", story: "истории", facebook_stories: "истории", instagram_stories: "истории", reels: "Reels", instagram_reels: "Reels", facebook_reels: "Reels", marketplace: "Marketplace", search: "поиск", right_hand_column: "правая колонка", instream_video: "видео в потоке", explore: "Explore", profile_feed: "лента профиля", an_classic: "сеть", video_feeds: "видеоленты" };
const DEVICE: Record<string, string> = { mobile_app: "приложение", mobile_web: "мобильный сайт", desktop: "компьютер" };
export function segmentLabel(dim: string, value: string): string {
  const [a, b] = value.split("|");
  if (dim === "age_gender") return `${a} лет, ${AGE_GENDER[b] ?? b}`;
  if (dim === "placement") return `${PLATFORM[a] ?? a}: ${POSITION[b] ?? b}`;
  if (dim === "device") return DEVICE[value] ?? value;
  return value;
}
