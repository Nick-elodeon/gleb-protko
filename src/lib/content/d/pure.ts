/**
 * Package D «План, библиотека, тренды, знания»: pure functions (no DB, no network, no env) — rubrics, rotation,
 * week grid, plan validation, briefs for «Сделать карусель / видео», tag names, brand readiness.
 * Everything that code can decide is decided here; the model only formulates ideas (agent `content_plan_writer`).
 */
import { easter } from "../../content-core/seasonal";

export type Biz = "polar" | "homestory";
export type PillarKey = "experience" | "education" | "community" | "offer" | "results" | "home_tubs";
export type Fmt = "story" | "post" | "carousel" | "reel";
export type Lang = "lv" | "ru" | "en";

export const PILLARS: PillarKey[] = ["experience", "education", "community", "offer", "results", "home_tubs"];
export const PILLAR_LABEL: Record<PillarKey, string> = {
  experience: "Опыт", education: "Обучение", community: "Сообщество", offer: "Предложение", results: "Результаты", home_tubs: "Домашние купели",
};
export const FORMAT_LABEL: Record<Fmt, string> = { story: "Сторис", post: "Пост", carousel: "Карусель", reel: "Reels" };
export const IDEA_STATUS_LABEL: Record<string, string> = { new: "Идея", planned: "В плане", in_work: "В работе", done: "Готово", dropped: "Убрана" };
export const IDEA_STATUSES = ["new", "planned", "in_work", "done", "dropped"] as const;

// ------------------------------------------------------------------ rubrics

/** A rubric of a business (`settings.content.pillars`). `share` — target percent of posts; `risk: high` — never auto-published. */
export type Rubric = {
  key: string; label: string; pillar: PillarKey; share: number; risk: "low" | "high";
  /** Formats the rubric suits (empty = any). */
  formats?: Fmt[];
  /** Topic seeds for the no-AI rotation: neutral prompts the person completes. Never facts, prices or promises. */
  topics: string[];
};

export const DEFAULT_RUBRICS: Record<Biz, Rubric[]> = {
  polar: [
    { key: "experience", label: "Опыт и ритуал", pillar: "experience", share: 30, risk: "low", topics: ["Как проходит первый сеанс: от входа до выхода", "Ритуал дыхания перед купелью: что чувствуешь", "Тишина, холод и тепло: один день в клубе", "Что взять с собой на сеанс"] },
    { key: "education", label: "Обучение", pillar: "education", share: 20, risk: "low", formats: ["carousel", "post", "reel"], topics: ["Как правильно входить в холодную воду: шаги", "Дыхание: три простых упражнения", "Вопросы новичков: ответы по пунктам", "Холод и тепло: как строить свой ритм"] },
    { key: "results", label: "Социальное доказательство", pillar: "results", share: 20, risk: "low", topics: ["Отзыв гостя своими словами (с согласия)", "Что гости говорят после сеанса", "История одного гостя: как он пришёл"] },
    { key: "offer", label: "Предложение", pillar: "offer", share: 15, risk: "high", topics: ["Абонементы и запись: как выбрать формат", "Свободные окна на этой неделе"] },
    { key: "community", label: "За кулисами", pillar: "community", share: 15, risk: "low", formats: ["story", "reel", "post"], topics: ["Утро в клубе: как мы готовим купели", "Команда клуба: кто нас встречает", "Место: Piņķi, свет и вода"] },
  ],
  homestory: [
    { key: "results", label: "Работы и проекты", pillar: "results", share: 30, risk: "low", topics: ["Проект недели: от замера до монтажа", "До и после: как изменилась комната", "Ткань и свет в готовом интерьере"] },
    { key: "education", label: "Советы по тканям и уходу", pillar: "education", share: 25, risk: "low", formats: ["carousel", "post", "reel"], topics: ["Как выбрать ткань для спальни", "Уход за шторами: что можно, а что нельзя", "Как правильно снять мерки для штор", "Складка и ширина: как это работает"] },
    { key: "community", label: "Мастерская", pillar: "community", share: 20, risk: "low", formats: ["story", "reel", "post"], topics: ["Как шьют шторы в мастерской", "Образцы тканей: что привезли", "Один день мастера-портного"] },
    { key: "experience", label: "Уют и идеи", pillar: "experience", share: 15, risk: "low", topics: ["Свет и фактура: идеи для гостиной", "Цвет сезона в интерьере"] },
    { key: "offer", label: "Предложение", pillar: "offer", share: 10, risk: "high", topics: ["Консультация с замером: как записаться", "Химчистка штор: как это устроено"] },
  ],
};

const SLUG = /^[a-z][a-z0-9_]{1,30}$/;

/** Stored rubrics → valid list; empty or broken → defaults. Shares are kept as given (rotation normalises them). */
export function normalizeRubrics(raw: unknown, business: Biz): Rubric[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: Rubric[] = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const key = String(o.key ?? ""), label = String(o.label ?? "").trim().slice(0, 60);
    const pillar = PILLARS.includes(o.pillar as PillarKey) ? (o.pillar as PillarKey) : null;
    const share = Number(o.share);
    if (!SLUG.test(key) || !label || !pillar || !Number.isFinite(share) || share < 0 || share > 100 || out.some((x) => x.key === key)) continue;
    const topics = Array.isArray(o.topics) ? o.topics.map((t) => String(t).trim().slice(0, 160)).filter(Boolean).slice(0, 12) : [];
    const formats = Array.isArray(o.formats) ? (o.formats.filter((f) => f === "story" || f === "post" || f === "carousel" || f === "reel") as Fmt[]) : undefined;
    out.push({ key, label, pillar, share, risk: o.risk === "high" ? "high" : "low", ...(formats?.length ? { formats } : {}), topics });
  }
  return out.length ? out.slice(0, 10) : structuredClone(DEFAULT_RUBRICS[business]);
}

// ------------------------------------------------------------------ Riga calendar days (strings YYYY-MM-DD)

const pad = (n: number) => String(n).padStart(2, "0");
const utc = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const toYmd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && toYmd(utc(v)) === v;
export const addDaysYmd = (ymd: string, n: number) => toYmd(new Date(utc(ymd).getTime() + n * 86_400_000));
/** 0 = Sunday … 6 = Saturday (as `brand.postingSlots[].weekday`). */
export const weekdayOf = (ymd: string) => utc(ymd).getUTCDay();
export const mondayOf = (ymd: string) => addDaysYmd(ymd, -((weekdayOf(ymd) + 6) % 7));
export const daysBetween = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / 86_400_000);
export const WEEKDAY_SHORT = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
export const MONTH_SHORT = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
export const labelYmd = (ymd: string) => `${WEEKDAY_SHORT[weekdayOf(ymd)]} ${Number(ymd.slice(8))} ${MONTH_SHORT[Number(ymd.slice(5, 7)) - 1]}`;

export type BrandSlot = { weekday: number; time: string; format: Fmt };
export type Slot = { date: string; time: string; format: Fmt };

/** Slots of the brand kit inside [from, from+days). Sorted by date and time. */
export function slotsInRange(slots: BrandSlot[], from: string, days: number): Slot[] {
  const out: Slot[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDaysYmd(from, i), wd = weekdayOf(date);
    for (const s of slots) if (s.weekday === wd) out.push({ date, time: s.time, format: s.format });
  }
  return out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

// ------------------------------------------------------------------ occasions (Latvia / EU) as plan hints

export type OccasionHint = { id: string; date: string; name: string; preset: string; starter: string };

/** Occasions whose date lies inside [from, from+days): the plan puts one idea on or just before the date. */
export function occasionHints(occasions: { id: string; date: Date; name: { ru: string }; preset: string; starter: { ru: string } }[], from: string, days: number): OccasionHint[] {
  const to = addDaysYmd(from, days);
  return occasions.map((o) => ({ id: o.id, date: toYmd(o.date), name: o.name.ru, preset: o.preset, starter: o.starter.ru }))
    .filter((o) => o.date >= from && o.date < to);
}

// ------------------------------------------------------------------ rotation (no key: deterministic plan)

export type IdeaDraft = {
  date: string; time: string; format: Fmt; rubric: string; pillar: PillarKey;
  title: string; hook: string; cta: string; why: string;
  source: "plan" | "occasion"; /** a rotation placeholder to complete by hand */ placeholder: boolean;
};

export type RotationInput = {
  business: Biz;
  rubrics: Rubric[];
  slots: Slot[];
  /** Slots already taken by posts or planned ideas: `date|time`. */
  occupied?: Set<string>;
  /** Rubric key → posts+ideas in the recent weeks (history keeps the shares honest across weeks). */
  history?: Record<string, number>;
  occasions?: OccasionHint[];
  /** Topics already used (titles, lower case): a seed is not repeated. */
  usedTitles?: Set<string>;
  cta?: string;
  /** Max «high risk» rubrics per 7 days. */
  maxHighRiskPerWeek?: number;
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Rotation of rubrics by target shares: for each free slot pick the rubric that is most behind its share
 * (counting the history), never the same rubric twice in a row when there is a choice, honour the formats a rubric suits
 * and cap «high risk» rubrics (offers) per week. Same input → same output. An occasion takes the nearest free slot
 * on or before its date (up to 3 days earlier).
 */
export function rotateWeek(input: RotationInput): IdeaDraft[] {
  const rubrics = input.rubrics.filter((r) => r.share > 0);
  if (!rubrics.length) return [];
  const sum = rubrics.reduce((a, r) => a + r.share, 0);
  const count: Record<string, number> = { ...(input.history ?? {}) };
  const used = new Set([...(input.usedTitles ?? [])].map(norm));
  const cap = input.maxHighRiskPerWeek ?? 1;
  const free = input.slots.filter((s) => !input.occupied?.has(`${s.date}|${s.time}`));
  const out: IdeaDraft[] = [];
  const taken = new Set<string>();
  const high: Record<string, number> = {};
  const weekKey = (date: string) => mondayOf(date);
  let last: string | null = null;

  // 1) occasions first
  for (const o of input.occasions ?? []) {
    const slot = [...free].reverse().find((s) => !taken.has(`${s.date}|${s.time}`) && s.date <= o.date && daysBetween(s.date, o.date) <= 3);
    if (!slot) continue;
    taken.add(`${slot.date}|${slot.time}`);
    const rub = rubrics.find((r) => r.pillar === "experience") ?? rubrics[0];
    count[rub.key] = (count[rub.key] ?? 0) + 1;
    out.push({
      date: slot.date, time: slot.time, format: slot.format, rubric: rub.key, pillar: rub.pillar, title: o.name, hook: o.starter.trim(), cta: input.cta ?? "",
      why: `Повод: ${o.name} (${labelYmd(o.date)}). Условия, цены и даты акций — только из вашего брифа.`, source: "occasion", placeholder: true,
    });
    used.add(norm(o.name));
  }

  // 2) the rest by shares
  for (const s of free) {
    if (taken.has(`${s.date}|${s.time}`)) continue;
    const total = Object.values(count).reduce((a, b) => a + b, 0) + out.filter((i) => !count[i.rubric]).length;
    const wk = weekKey(s.date);
    const scored = rubrics.map((r, idx) => {
      let score = (r.share / sum) * (total + 1) - (count[r.key] ?? 0);
      if (r.formats?.length && !r.formats.includes(s.format)) score -= 100;
      if (r.risk === "high" && (high[`${wk}|${r.key}`] ?? 0) >= cap) score -= 100;
      if (r.key === last && rubrics.length > 1) score -= 0.75;
      return { r, score, idx };
    }).sort((a, b) => b.score - a.score || a.idx - b.idx);
    const pick = scored[0].r;
    count[pick.key] = (count[pick.key] ?? 0) + 1;
    if (pick.risk === "high") high[`${wk}|${pick.key}`] = (high[`${wk}|${pick.key}`] ?? 0) + 1;
    last = pick.key;
    const topic = pick.topics.find((t) => !used.has(norm(t))) ?? pick.topics[(count[pick.key] - 1) % Math.max(1, pick.topics.length)] ?? pick.label;
    used.add(norm(topic));
    out.push({
      date: s.date, time: s.time, format: s.format, rubric: pick.key, pillar: pick.pillar, title: topic, hook: "", cta: input.cta ?? "",
      why: `Рубрика «${pick.label}» по ротации (доля ${pick.share}%). Заготовка без ИИ: допишите крючок и детали.`, source: "plan", placeholder: true,
    });
  }
  return out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

/** Share report for the plan screen: rubric → { planned, target }. */
export function shareReport(rubrics: Rubric[], items: { rubric: string }[]): { key: string; label: string; count: number; percent: number; target: number }[] {
  const sum = rubrics.reduce((a, r) => a + r.share, 0) || 1;
  return rubrics.map((r) => {
    const count = items.filter((i) => i.rubric === r.key).length;
    return { key: r.key, label: r.label, count, percent: items.length ? Math.round((count / items.length) * 100) : 0, target: Math.round((r.share / sum) * 100) };
  });
}

// ------------------------------------------------------------------ plan validation (AI output)

const MEDICAL = /(?:лечит|вылеч|излеч|исцел|гарантир\p{L}*\s+(?:результат|выздоров|похуд)|укрепля\p{L}*\s+иммунитет|детокс|cures?\b|heals?\b|ārstē|izārstē|dziedina)/iu;
const NUM = /\d[\d\s.,]*/gu;
const PRICE = /(?:€\s?\d[\d\s.,]*|\d[\d\s.,]*\s?(?:€|eur\b|euro|евро|eiro))/giu;
const numbersOf = (s: string) => (s.match(NUM) ?? []).map((n) => n.replace(/[\s.,]+$/g, "").replace(/\s+/g, "").replace(",", ".")).filter((n) => n.length > 0);

export type PlanIdeaOut = { date: string; time: string; rubric: string; format: Fmt; title: string; hook: string; cta: string; why: string; source?: string };

/** Model output → ideas on concrete slots (date, time and format come from the slot list, never from the model). */
export function resolveSlots(raw: { slot: number; rubric: string; title: string; hook: string; cta: string; why: string }[], slots: Slot[]): { ideas: PlanIdeaOut[]; issues: string[] } {
  const issues: string[] = [], used = new Set<number>(), ideas: PlanIdeaOut[] = [];
  for (const r of raw) {
    const s = slots[r.slot - 1];
    if (!s) { issues.push(`Слот №${r.slot} не существует`); continue; }
    if (used.has(r.slot)) { issues.push(`Слот №${r.slot} занят дважды`); continue; }
    used.add(r.slot);
    ideas.push({ date: s.date, time: s.time, format: s.format, rubric: r.rubric, title: r.title.trim(), hook: r.hook.trim(), cta: r.cta.trim(), why: r.why.trim() });
  }
  return { ideas: ideas.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)), issues };
}

export type PlanFacts = { from: string; days: number; rubrics: Rubric[]; slots: Slot[]; forbiddenClaims?: string; allowedText?: string; expectedCount: number };

/**
 * Checks of an AI plan (numbers come from facts, not from the model): count, dates inside the window, known rubrics and
 * formats, no medical promises, no brand-forbidden claims, no prices/percent/counts that are not in the facts.
 * An empty list = the plan may be shown to the owner.
 */
export function validatePlan(ideas: PlanIdeaOut[], f: PlanFacts): string[] {
  const issues: string[] = [];
  if (ideas.length !== f.expectedCount) issues.push(`Идей ${ideas.length}, нужно ровно ${f.expectedCount}`);
  const keys = new Set(f.rubrics.map((r) => r.key));
  const to = addDaysYmd(f.from, f.days);
  const allowed = new Set(numbersOf(f.allowedText ?? ""));
  const forbidden = (f.forbiddenClaims ?? "").split(/[\n;]+/).map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 4);
  const seen = new Set<string>();
  ideas.forEach((it, i) => {
    const n = i + 1;
    if (!isYmd(it.date) || it.date < f.from || it.date >= to) issues.push(`Идея ${n}: дата вне окна плана`);
    if (!keys.has(it.rubric)) issues.push(`Идея ${n}: неизвестная рубрика «${it.rubric}»`);
    const dup = norm(it.title);
    if (seen.has(dup)) issues.push(`Идея ${n}: повтор названия`);
    seen.add(dup);
    const text = `${it.title} ${it.hook} ${it.cta}`;
    if (MEDICAL.test(text)) issues.push(`Идея ${n}: медицинское обещание`);
    for (const c of forbidden) if (text.toLowerCase().includes(c)) { issues.push(`Идея ${n}: запрещено брендом «${c.slice(0, 40)}»`); break; }
    const money = text.match(PRICE) ?? [];
    for (const m of money) if (!allowed.has(numbersOf(m)[0] ?? m)) { issues.push(`Идея ${n}: цена ${m.trim()} не из фактов`); break; }
    // Small numbers («3 совета», «8 марта») and years are fine; anything bigger must come from the facts.
    for (const num of numbersOf(text)) if (!allowed.has(num) && Number(num) > 31 && !(Number(num) >= 2024 && Number(num) <= 2040)) { issues.push(`Идея ${n}: число ${num} не из фактов`); break; }
  });
  return issues;
}

// ------------------------------------------------------------------ briefs («Сделать карусель / видео»)

export type BriefLang = "ru" | "lv" | "en";

/** Brief for a post from a trend card: the angle only, own words, own photos, no names of people. */
export function trendBrief(t: { title: string; angle?: string | null; sourceUrl?: string | null; level?: string }, kind: "carousel" | "video", lang: BriefLang = "ru"): string {
  const title = t.title.replace(/\s+/g, " ").trim().slice(0, 140), angle = (t.angle ?? "").trim().slice(0, 300);
  const src = t.sourceUrl ? ` Источник: ${t.sourceUrl}.` : "";
  const what = kind === "video" ? "короткое видео (Reels)" : "карусель";
  if (lang === "lv") return `Izveido ${kind === "video" ? "īsu video (Reels)" : "karuseli"} par tēmu «${title}».${angle ? ` Leņķis: ${angle}.` : ""}${src} Raksti ar saviem vārdiem, izmanto savus foto, neizdomā faktus, cenas un solījumus.`;
  if (lang === "en") return `Make a ${kind === "video" ? "short video (Reels)" : "carousel"} about “${title}”.${angle ? ` Angle: ${angle}.` : ""}${src} Use your own words and photos; do not invent facts, prices or promises.`;
  return `Сделай ${what} на тему «${title}».${angle ? ` Угол подачи: ${angle}.` : ""}${src} Пиши своими словами и со своими фото, не выдумывай факты, цены и обещания.`;
}

/** Brief for a post from a plan idea. Facts the person supplied only. */
export function ideaBrief(i: { title: string; hook?: string | null; cta?: string | null; details?: Record<string, unknown> | null }, lang: BriefLang = "ru"): string {
  const d = i.details ?? {};
  const bits = [i.hook, typeof d.why === "string" ? d.why : "", typeof d.audience === "string" ? d.audience : ""].map((x) => (x ?? "").toString().trim()).filter(Boolean);
  if (lang === "lv") return `Tēma: ${i.title}.${bits.length ? ` ${bits.join(" ")}` : ""}${i.cta ? ` Aicinājums: ${i.cta}.` : ""} Neizdomā cenas un solījumus.`.trim();
  if (lang === "en") return `Topic: ${i.title}.${bits.length ? ` ${bits.join(" ")}` : ""}${i.cta ? ` Call to action: ${i.cta}.` : ""} Do not invent prices or promises.`.trim();
  return `Тема: ${i.title}.${bits.length ? ` ${bits.join(" ")}` : ""}${i.cta ? ` Призыв: ${i.cta}.` : ""} Не выдумывай цены и обещания.`.trim();
}

/** Brief for a post from a viral video: idea and mechanic only. */
export function viralVideoBrief(v: { title: string; url?: string | null; network: string }, lang: BriefLang = "ru"): string {
  const title = v.title.replace(/\s+/g, " ").trim().slice(0, 140);
  if (lang === "lv") return `Izveido karuseli pēc motīviem no video “${title}” (${v.network}${v.url ? `, ${v.url}` : ""}). Ņem tikai ideju un mehāniku: raksti ar saviem vārdiem un ar saviem foto, neko nekopē.`;
  if (lang === "en") return `Make a carousel inspired by the video “${title}” (${v.network}${v.url ? `, ${v.url}` : ""}). Take only the idea and the mechanic: own words, own photos, copy nothing.`;
  return `Сделай карусель по мотивам ролика «${title}» (${v.network}${v.url ? `, ${v.url}` : ""}). Бери только идею и механику: пиши своими словами и со своими фото, ничего не копируй.`;
}

// ------------------------------------------------------------------ tags

export const TAG_NAME_MAX = 40;
/** «  Новая   коллекция » → «Новая коллекция»; empty / too long → null. */
export function normalizeTagName(raw: string): string | null {
  const name = raw.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= TAG_NAME_MAX ? name : null;
}

// ------------------------------------------------------------------ readiness (before a plan run)

export type Readiness = { ready: boolean; missing: { key: string; label: string; href: string }[] };
/** What the plan needs from the brand kit. A missing item is a hint, not a block, except tone and slots. */
export function planReadiness(b: { tone?: string | null; forbiddenClaims?: string | null; postingSlots?: unknown[] | null; ctas?: Record<string, string> | null; about?: string | null; nicheKeywords?: string[] | null }): Readiness {
  const missing: Readiness["missing"] = [];
  if (!(b.tone ?? "").trim()) missing.push({ key: "tone", label: "Тон бренда", href: "/content/knowledge" });
  if (!(b.postingSlots?.length)) missing.push({ key: "slots", label: "Слоты публикаций", href: "/settings" });
  if (!(b.forbiddenClaims ?? "").trim()) missing.push({ key: "forbidden", label: "Запреты бренда", href: "/content/knowledge" });
  if (!Object.values(b.ctas ?? {}).some((v) => v?.trim())) missing.push({ key: "cta", label: "Призыв к действию", href: "/content/knowledge" });
  const hard = missing.filter((m) => m.key === "tone" || m.key === "slots");
  return { ready: hard.length === 0, missing };
}

// ------------------------------------------------------------------ seasons

/** Easter is the only moving date in the plan hints that is not in the occasion list of content-core. Exposed for tests. */
export const easterYmd = (year: number) => toYmd(easter(year));
