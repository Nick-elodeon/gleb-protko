/**
 * Радар рекламы конкурентов (перенос из Social Assist `src/lib/ads-radar.ts`): чистые правила над тем, что отдаёт официальная библиотека рекламы
 * Meta (тексты, даты, языки, площадки). Бюджетов, ставок, аудиторий и результатов в библиотеке НЕТ: здесь ничего из этого не угадывается.
 * «Долго идёт» (30+ дней) — значит «наверное, работает»: эвристика, не факт о результатах. Тексты конкурентов — чужие данные: показываются
 * как текст и в ИИ уходят только внутри `<untrusted>` (сводка недели, `digest.ts`).
 */

/** An ad that runs this long is «probably working»: nobody keeps paying for an ad that does not sell. */
export const LONG_RUNNER_DAYS = 30;
/** This many ads started on one day = the competitor is testing variants. */
export const VARIANT_BURST_MIN = 4;
export const BURST_LOOKBACK_DAYS = 7;
/** «Active»: seen by the last read and no stop date in the past. */
export const ACTIVE_SEEN_DAYS = 8;
const DAY = 86_400_000;

// ------------------------------------------------------------------ input: a Facebook page link → page id

export type CompetitorInput = { kind: "page"; pageId: string } | { kind: "vanity"; vanity: string } | null;
const FB_HOST = /^(?:www\.|m\.|web\.|mbasic\.)?(?:facebook|fb)\.com$/i;
const RESERVED = new Set(["pages", "profile.php", "people", "groups", "ads", "watch", "marketplace", "events", "share", "sharer.php", "login", "l.php", "hashtag", "stories", "reel", "photo", "photo.php", "permalink.php"]);

/** «facebook.com/profile.php?id=123», «facebook.com/pages/Name/123», «facebook.com/name-123456», «123456» → page id; «facebook.com/name» → a name (the id must be looked up by hand). */
export function parsePageInput(raw: string): CompetitorInput {
  const text = raw.replace(/\s+/gu, " ").trim();
  if (!text) return null;
  if (/^\d{5,20}$/u.test(text)) return { kind: "page", pageId: text };
  let url: URL;
  try { url = new URL(/^https?:\/\//iu.test(text) ? text : `https://${text}`); } catch { return null; }
  if (!FB_HOST.test(url.hostname)) return null;
  const id = url.searchParams.get("id") ?? url.searchParams.get("view_all_page_id");
  if (id && /^\d{5,20}$/u.test(id)) return { kind: "page", pageId: id };
  const parts = url.pathname.split("/").filter(Boolean);
  if (!parts.length) return null;
  if (parts[0] === "pages") { const n = [...parts].reverse().find((p) => /^\d{5,20}$/u.test(p)); return n ? { kind: "page", pageId: n } : null; }
  if (RESERVED.has(parts[0]!.toLowerCase())) return null;
  const tail = parts[0]!.match(/-(\d{8,20})$/u);
  if (tail) return { kind: "page", pageId: tail[1]! };
  return /^[\w.-]{3,80}$/u.test(parts[0]!) ? { kind: "vanity", vanity: parts[0]! } : null;
}

// ------------------------------------------------------------------ detectors

const L = String.raw`\p{L}*`;
const edge = (body: string) => new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${body})(?![\p{L}\p{N}])`, "iu");
const OFFER_WORDS: [string, RegExp][] = [
  ["sale", edge(`sale|akcija|atlaid${L}|izpārdošan${L}|скидк${L}|распродаж${L}|акци[яиюе]${L}`)],
  ["free", edge(`free|bezmaksas|gratis|бесплатн${L}|в подарок|dāvan${L}`)],
  ["bundle", edge(String.raw`1\s?\+\s?1|2\s?(?:for|par|за)\s?1|buy\s?1\s?get\s?1`)],
  ["deadline", edge(String.raw`only today|today only|līdz\s+\d{1,2}\.\d{1,2}|tikai šodien|только сегодня|до\s+\d{1,2}\.\d{1,2}|limited|ierobežot${L}|ограничен${L}`)],
];

/** Offer tokens of an ad text: «pct:20», «eur:9.99», «kw:sale|free|bundle|deadline». */
export function detectOffers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|[^\d.,])[-−–]?\s?(\d{1,2})(?:[.,]\d+)?\s?%/gu)) { const v = Number(m[1]); if (v >= 5 && v <= 90) out.add(`pct:${v}`); }
  for (const m of text.matchAll(/(\d{1,5}(?:[.,]\d{1,2})?)\s?(?:€|eur\b|euro\b)/giu)) out.add(`eur:${Number(m[1]!.replace(",", "."))}`);
  for (const m of text.matchAll(/€\s?(\d{1,5}(?:[.,]\d{1,2})?)/gu)) out.add(`eur:${Number(m[1]!.replace(",", "."))}`);
  for (const [name, re] of OFFER_WORDS) if (re.test(text)) out.add(`kw:${name}`);
  return [...out].filter((t) => !t.endsWith(":NaN")).slice(0, 24);
}

const OFFER_RU: Record<string, string> = { sale: "скидка / акция", free: "бесплатно / подарок", bundle: "1+1", deadline: "срок акции" };
/** «pct:20» → «−20 %», «eur:9.99» → «9,99 €», «kw:sale» → «скидка / акция». */
export const offerLabel = (t: string): string => {
  const [k, v] = t.split(":");
  if (k === "pct") return `−${v} %`;
  if (k === "eur") return `${String(v).replace(".", ",")} €`;
  return OFFER_RU[v ?? ""] ?? t;
};

const DOMAIN = /\b((?:[a-z0-9-]{1,63}\.)+(?:lv|com|eu|net|org|shop|store|io|co|lt|ee|de|pl|fi|se|dk|nl|fr|es|it|at|cz|ie|ru|app|online|info|biz|club|pro))(?:\/[^\s)"'<>]{0,80})?/giu;
const SKIP = /^(?:facebook|fb|instagram|messenger|whatsapp|l\.facebook|fb\.me|wa\.me|m\.me|bit|tinyurl)\./iu;
/** Domains an ad points to (link captions are the display domain). */
export function detectDomains(parts: string[]): string[] {
  const out = new Set<string>();
  for (const p of parts) for (const m of p.matchAll(DOMAIN)) {
    const d = m[1]!.toLowerCase().replace(/^www\./u, "");
    if (!SKIP.test(d)) out.add(d);
  }
  return [...out].slice(0, 8);
}

/** The language of an ad: the library's own `languages` first, a script heuristic only when empty. */
export function languageOf(ad: { languages: string[]; text: string }): string | null {
  const given = ad.languages.find((c) => /^[a-z]{2,3}$/u.test(c));
  if (given) return given;
  const letters = ad.text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 12) return null;
  if ((letters.match(/[Ѐ-ӿ]/gu)?.length ?? 0) / letters.length > 0.4) return "ru";
  if (/[āčēģīķļņšūž]/iu.test(ad.text) || /\b(?:un|ir|jūs|mūsu|tikai|ar|par|uz)\b/iu.test(ad.text)) return "lv";
  return "en";
}

// ------------------------------------------------------------------ the radar of one business

export type RadarItem = {
  id: string; competitorId: string | null; competitor: string; externalId: string; title: string; text: string; url: string;
  firstSeen: string; lastSeen: string; deliveryStart: string | null; deliveryStop: string | null; languages: string[];
  platforms: string[]; captions: string[]; createdOn: string | null; euReach: number | null;
};
export type RadarAd = RadarItem & { active: boolean; days: number | null; longRunner: boolean; offers: string[]; domains: string[]; language: string | null };
export type RadarSignal = { kind: "long_runner" | "variant_burst" | "new_offer" | "new_landing" | "stopped"; competitor: string; text: string; day: string };
export type RadarCompetitor = { competitorId: string | null; name: string; active: number; total: number; longest: number | null; offers: string[]; languages: [string, number][]; platforms: string[] };
export type Radar = { ads: RadarAd[]; competitors: RadarCompetitor[]; signals: RadarSignal[]; lastRead: string | null };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

/** Pure: items of the library (one business) → active ads with days running, competitor summaries and signals. `today` — Riga day. */
export function buildRadar(items: RadarItem[], today: string): Radar {
  const lastRead = items.reduce<string | null>((m, x) => (!m || x.lastSeen > m ? x.lastSeen : m), null);
  const ads: RadarAd[] = items.map((x) => {
    const stopped = !!x.deliveryStop && x.deliveryStop < today;
    const active = !stopped && !!lastRead && daysBetween(x.lastSeen, lastRead) <= 0 && daysBetween(x.lastSeen, today) <= ACTIVE_SEEN_DAYS;
    const start = x.deliveryStart ?? x.firstSeen;
    const end = active ? today : x.deliveryStop ?? x.lastSeen;
    const days = start ? Math.max(0, daysBetween(start, end)) : null;
    const text = [x.title, x.text].filter(Boolean).join(". ");
    return { ...x, active, days, longRunner: active && days !== null && days >= LONG_RUNNER_DAYS, offers: detectOffers(text), domains: detectDomains([...x.captions, x.text]), language: languageOf({ languages: x.languages, text }) };
  }).sort((a, b) => Number(b.active) - Number(a.active) || (b.days ?? 0) - (a.days ?? 0));

  const byComp = new Map<string, RadarAd[]>();
  for (const a of ads) byComp.set(a.competitorId ?? a.competitor, [...(byComp.get(a.competitorId ?? a.competitor) ?? []), a]);
  const competitors: RadarCompetitor[] = [...byComp.values()].map((list) => {
    const act = list.filter((a) => a.active);
    const langs = new Map<string, number>();
    for (const a of act) if (a.language) langs.set(a.language, (langs.get(a.language) ?? 0) + 1);
    return {
      competitorId: list[0]!.competitorId, name: list[0]!.competitor, active: act.length, total: list.length,
      longest: act.reduce<number | null>((m, a) => (a.days !== null && (m === null || a.days > m) ? a.days : m), null),
      offers: [...new Set(act.flatMap((a) => a.offers))].slice(0, 8), languages: [...langs].sort((a, b) => b[1] - a[1]), platforms: [...new Set(act.flatMap((a) => a.platforms))].slice(0, 6),
    };
  }).sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));

  const signals: RadarSignal[] = [];
  const snip = (a: RadarAd) => (a.title || a.text).replace(/\s+/gu, " ").slice(0, 140);
  for (const a of ads) if (a.longRunner) signals.push({ kind: "long_runner", competitor: a.competitor, day: today, text: `«${a.competitor}»: объявление идёт ${a.days} дн. — наверное, работает. «${snip(a)}»` });
  for (const [, list] of byComp) {
    const perDay = new Map<string, number>();
    for (const a of list) { const d = a.createdOn ?? a.deliveryStart; if (d && daysBetween(d, today) <= BURST_LOOKBACK_DAYS) perDay.set(d, (perDay.get(d) ?? 0) + 1); }
    for (const [d, n] of perDay) if (n >= VARIANT_BURST_MIN) signals.push({ kind: "variant_burst", competitor: list[0]!.competitor, day: d, text: `«${list[0]!.competitor}» ${d} запустил ${n} объявлений сразу: проверяет варианты.` });
    const fresh = list.filter((a) => daysBetween(a.firstSeen, today) <= 7), old = list.filter((a) => daysBetween(a.firstSeen, today) > 7);
    if (old.length) {
      const oldOffers = new Set(old.flatMap((a) => a.offers)), oldDomains = new Set(old.flatMap((a) => a.domains));
      const seen = new Set<string>();
      for (const a of fresh) {
        for (const t of a.offers) if (!t.startsWith("kw:") && !oldOffers.has(t) && !seen.has(t)) { seen.add(t); signals.push({ kind: "new_offer", competitor: a.competitor, day: a.firstSeen, text: `«${a.competitor}»: новое предложение ${offerLabel(t)}. «${snip(a)}»` }); }
        for (const d of a.domains) if (!oldDomains.has(d) && !seen.has(d)) { seen.add(d); signals.push({ kind: "new_landing", competitor: a.competitor, day: a.firstSeen, text: `«${a.competitor}» ведёт рекламу на новую страницу: ${d}.` }); }
      }
    }
    for (const a of list) if (!a.active && a.deliveryStop && daysBetween(a.deliveryStop, today) <= 7 && a.days !== null) signals.push({ kind: "stopped", competitor: a.competitor, day: a.deliveryStop, text: `«${a.competitor}» остановил объявление после ${a.days} дн. «${snip(a)}»` });
  }
  signals.sort((a, b) => b.day.localeCompare(a.day));
  return { ads, competitors, signals: signals.slice(0, 40), lastRead };
}
