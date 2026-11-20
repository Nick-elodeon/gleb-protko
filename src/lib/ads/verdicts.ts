/**
 * Вердикт по объявлению словами: «работает» / «не работает» / «мало данных» (03-spec §10.3 П7).
 * Чистая часть без базы и часов. Пороги НЕ новые: это правила, которые уже в коде.
 *   «мало данных»: `assess()` (G1: расход меньше 3 целей цены заявки или 30 €, меньше 1000 показов, меньше 7 дней);
 *   M6 «слабое объявление в группе»: 2 цели расхода без заявок, а соседи по группе заявки приносят — «не работает»;
 *   `assess()` красный: цена заявки больше двух целей или 3 цели расхода без заявок — «не работает».
 * Без цели цены заявки вывода нет (как в `assess`): честное «мало данных» с причиной «цель не задана».
 * Заявки здесь — как их считает платформа (Meta или Google), не CRM: так и сказано в строке.
 */
import { assess, DEFAULT_MIN_SPEND_CENTS, MIN_DAYS, MIN_IMPRESSIONS, minSpendCents } from "./assess";
import type { DayRow } from "../marketing/cards/types";
import { ruleDefaults } from "../marketing/rules/catalog";
import { dayShift } from "../marketing/period";
import { fmtMoney } from "../money";

export type VerdictWord = "работает" | "не работает" | "мало данных";
export type VerdictTone = "good" | "bad" | "muted" | "warn";

export type AdUnit = {
  id: string;
  name: string;
  /** Кампания (для Google единица и есть кампания). */
  campaignName: string;
  platform: "meta" | "google";
  business: "polar" | "homestory" | null;
  /** Группа объявлений: соседи по группе нужны правилу M6. */
  groupKey: string;
  days: (DayRow & { frequency?: number | null })[];
};

export type AdVerdict = {
  word: VerdictWord;
  tone: VerdictTone;
  /** Одна строка: что видно по числам, с периодом и источником. */
  reason: string;
  /** Для «?» (≤240 знаков): по какому правилу и чего ждём. */
  more: string;
  /** Какое правило решило: для журнала и тестов. */
  rule: "M6" | "G1" | "no_target" | "red" | "ok" | "over_target" | "wait";
  spendCents: number;
  leads: number;
  windowDays: number;
};

export type JudgeCtx = {
  today: string;
  /** Цель цены заявки, центы; null — не задана. */
  targetCents: number | null;
  windowDays?: number;
  /** M6: сколько целей расхода без заявок, чтобы признать слабым. */
  spendMult?: number;
  /** Откуда цель: задал владелец или (если не задал) — середина цены заявки его же объявлений той же платформы. */
  targetSource?: "owner" | "median";
};

/** Середина цены заявки по объявлениям с заявками (минимум 3 таких), центы; иначе null. */
export function medianCplCents(units: Pick<AdUnit, "days">[], from: string, to: string): number | null {
  const cpl = units.map((u) => sumUnit(u, from, to)).filter((x) => x.leads > 0 && x.spendCents > 0).map((x) => x.spendCents / x.leads).sort((a, b) => a - b);
  if (cpl.length < 3) return null;
  const m = cpl.length >> 1;
  return Math.round(cpl.length % 2 ? cpl[m] : (cpl[m - 1] + cpl[m]) / 2);
}

const SRC = { meta: "Meta", google: "Google" } as const;
const eur = (cents: number) => fmtMoney(Math.round(cents));
const plural = (n: number, a: string, b: string, c: string) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
const leadsWord = (n: number) => `${n} ${plural(n, "заявка", "заявки", "заявок")}`;
const daysWord = (n: number) => `${n} ${plural(n, "день", "дня", "дней")}`;

type Sum = { spendCents: number; impressions: number; clicks: number; leads: number; days: number; freq: number | null };
export function sumUnit(u: Pick<AdUnit, "days">, from: string, to: string): Sum {
  const s: Sum = { spendCents: 0, impressions: 0, clicks: 0, leads: 0, days: 0, freq: null };
  let fw = 0, fs = 0;
  for (const r of u.days) {
    if (r.date < from || r.date > to) continue;
    s.spendCents += r.spendCents; s.impressions += r.impressions; s.clicks += r.clicks; s.leads += r.leads;
    if (r.spendCents > 0 || r.impressions > 0) s.days++;
    if (r.frequency != null && r.impressions > 0) { fw += r.impressions; fs += r.frequency * r.impressions; }
  }
  s.freq = fw > 0 ? fs / fw : null;
  return s;
}

const MORE_BASE = (w: number, minText: string, mult: number) =>
  `Смотрим последние ${w} дн. по вчера. «Мало данных»: потрачено меньше ${minText}, меньше ${MIN_IMPRESSIONS} показов или меньше ${MIN_DAYS} дней. «Не работает»: ${mult} цели расхода без заявок при рабочих соседях или цена заявки вдвое выше цели. Заявки считает платформа, не CRM.`;

/** Вердикт одной единицы (объявления Meta или кампании Google). `hasWorkingSibling`: у соседей по группе есть заявки (M6). */
export function judgeUnit(u: AdUnit, hasWorkingSibling: boolean, ctx: JudgeCtx): AdVerdict {
  const w = ctx.windowDays ?? ruleDefaults("M6").windowDays;
  const mult = ctx.spendMult ?? ruleDefaults("M6").spendMult;
  const from = dayShift(ctx.today, -w), to = dayShift(ctx.today, -1);
  const s = sumUnit(u, from, to);
  const t = ctx.targetCents && ctx.targetCents > 0 ? ctx.targetCents : null;
  const src = SRC[u.platform];
  const base = { spendCents: s.spendCents, leads: s.leads, windowDays: w };
  const facts = `за ${daysWord(w)} потрачено ${eur(s.spendCents)}, ${leadsWord(s.leads)} по данным ${src}`;
  const minText = `${eur(t ? minSpendCents(t) : DEFAULT_MIN_SPEND_CENTS)}`;
  const more = MORE_BASE(w, minText, mult);

  // M6: слабое объявление в группе (платформа Meta, как в каталоге правил)
  if (t && u.platform === "meta" && hasWorkingSibling && s.spendCents >= mult * t && s.leads === 0) {
    return { ...base, word: "не работает", tone: "bad", rule: "M6", more,
      reason: `${cap(facts)}, а соседние объявления группы заявки приносят: можно выключить.` };
  }
  const a = assess({ spendCents: s.spendCents, impressions: s.impressions, clicks: s.clicks, leads: s.leads, days: s.days, targetCplCents: t, frequency: s.freq });
  if (!a.enough) {
    return { ...base, word: "мало данных", tone: "muted", rule: "G1", more,
      reason: `${cap(facts)}: вывод будет после ${minText} расхода или ${daysWord(MIN_DAYS)}.` };
  }
  if (!t) {
    return { ...base, word: "мало данных", tone: "muted", rule: "no_target", more,
      reason: `${cap(facts)}. Сравнить не с чем: цель цены заявки не задана, а объявлений с заявками меньше трёх.` };
  }
  if (s.leads === 0) {
    const k = s.spendCents / t;
    if (k >= 3) return { ...base, word: "не работает", tone: "bad", rule: "red", more, reason: `${cap(facts)}: это ${k.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} ${ctx.targetSource === "median" ? "обычной цены заявки" : "цели"}, заявок нет.` };
    return { ...base, word: "мало данных", tone: "muted", rule: "wait", more, reason: `${cap(facts)}: вывод после ${eur(3 * t)} расхода.` };
  }
  const cpl = s.spendCents / s.leads, ratio = cpl / t;
  const goal = ctx.targetSource === "median" ? `обычной для ваших объявлений ${src} ${eur(t)}` : `цели ${eur(t)}`;
  const price = `цена заявки ${eur(cpl)} при ${goal} за ${daysWord(w)} по данным ${src}`;
  const than = ctx.targetSource === "median" ? "обычного" : "цели";
  if (ratio > 2) return { ...base, word: "не работает", tone: "bad", rule: "red", more, reason: `${cap(price)}: дороже ${than} более чем вдвое.` };
  // Против середины своих же объявлений половина всегда «дороже»: предупреждаем только от +30 %.
  if (ratio > (ctx.targetSource === "median" ? 1.3 : 1)) return { ...base, word: "работает", tone: "warn", rule: "over_target", more, reason: `${cap(price)}: заявки идут, но дороже ${than}.` };
  const hot = s.freq != null && s.freq >= 2.5;
  return { ...base, word: "работает", tone: "good", rule: "ok", more, reason: `${cap(price)}: в норме${hot ? `, но один человек видит рекламу ${s.freq!.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} раза в день` : ""}.` };
}
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export type VerdictRow = AdUnit & { verdict: AdVerdict };

/** Вердикты списка: соседи по группе считаются здесь (M6 нужны заявки хотя бы у одного соседа). Единицы без показов и расхода за окно не попадают. */
export function judgeAll(units: AdUnit[], ctx: JudgeCtx): VerdictRow[] {
  const w = ctx.windowDays ?? ruleDefaults("M6").windowDays;
  const from = dayShift(ctx.today, -w), to = dayShift(ctx.today, -1);
  const sums = new Map(units.map((u) => [u.id, sumUnit(u, from, to)]));
  const byGroup = new Map<string, AdUnit[]>();
  for (const u of units) byGroup.set(u.groupKey, [...(byGroup.get(u.groupKey) ?? []), u]);
  const out: VerdictRow[] = [];
  for (const u of units) {
    const s = sums.get(u.id)!;
    if (s.spendCents <= 0 && s.impressions <= 0) continue;
    const sibs = (byGroup.get(u.groupKey) ?? []).filter((x) => x.id !== u.id);
    out.push({ ...u, verdict: judgeUnit(u, sibs.some((x) => (sums.get(x.id)?.leads ?? 0) > 0), ctx) });
  }
  const rank = { "не работает": 0, "работает": 1, "мало данных": 2 } as const;
  return out.sort((a, b) => rank[a.verdict.word] - rank[b.verdict.word] || b.verdict.spendCents - a.verdict.spendCents);
}

export function countByWord(rows: { verdict: Pick<AdVerdict, "word"> }[]): Record<VerdictWord, number> {
  const c: Record<VerdictWord, number> = { "работает": 0, "не работает": 0, "мало данных": 0 };
  for (const r of rows) c[r.verdict.word]++;
  return c;
}
