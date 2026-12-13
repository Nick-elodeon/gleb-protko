/**
 * Package D «План, библиотека, тренды, знания»: pure functions (no DB, no network, no env) — rubrics, rotation,
 * week grid, plan validation, briefs for «Сделать карусель / видео», tag names, brand readiness.
 * Everything that code can decide is decided here; the model only formulates ideas (agent `content_plan_writer`).
 */
import { tr } from "@/i18n/core";
import { claimHit } from "../health-claims";
import { easter } from "../../content-core/seasonal";

export type Biz = "polar" | "homestory";
export type PillarKey = "experience" | "education" | "community" | "offer" | "results" | "home_tubs";
export type Fmt = "story" | "post" | "carousel" | "reel";
export type Lang = "lv" | "ru" | "en";

export const PILLARS: PillarKey[] = ["experience", "education", "community", "offer", "results", "home_tubs"];
export const PILLAR_LABEL: Record<PillarKey, string> = {
  experience: "Опыт", education: "Обучение", community: "Сообщество", offer: "Предложение", results: "Результаты", home_tubs: "Домашние купели",
};
export const FORMAT_LABEL: Record<Fmt, string> = { story: "Сторис", post: "Фото", carousel: "Карусель", reel: "Reels" };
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

/**
 * Lead time (days) of the big dates (experts 06.12, М-3): a «подарок / шторы к гостям» post must go out before the week of the date,
 * so these occasions reach the plan that many days earlier. The idea goes on the nearest slot before the date.
 */
export const OCCASION_LEAD_DAYS: Record<string, number> = { christmas: 18, "new-year-eve": 10, solstice: 3, "new-year": 3, independence: 7 };
export const MAX_OCCASION_LEAD = Math.max(...Object.values(OCCASION_LEAD_DAYS));

/** Occasions whose date (minus its lead time) lies inside [from, from+days): the plan puts one idea on or just before the date. */
export function occasionHints(occasions: { id: string; date: Date; name: { ru: string }; preset: string; starter: { ru: string } }[], from: string, days: number): OccasionHint[] {
  const to = addDaysYmd(from, days);
  return occasions.map((o) => ({ id: o.id, date: toYmd(o.date), name: o.name.ru, preset: o.preset, starter: o.starter.ru }))
    .filter((o) => o.date >= from && addDaysYmd(o.date, -(OCCASION_LEAD_DAYS[o.id] ?? 0)) < to);
}

// ------------------------------------------------------------------ rotation (no key: deterministic plan)

export type IdeaDraft = {
  date: string; time: string; format: Fmt; rubric: string; pillar: PillarKey;
  title: string; hook: string; cta: string; why: string;
  source: "plan" | "occasion"; /** a rotation placeholder to complete by hand */ placeholder: boolean;
  /** Generated idea (angle, format plan, caption draft, materials, scores, alternatives…) stored in `content_ideas.details`. */
  details?: Record<string, unknown>;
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

export type PlanFacts = { from: string; days: number; rubrics: Rubric[]; slots: Slot[]; forbiddenClaims?: string; allowedText?: string; expectedCount: number; business?: Biz };

/**
 * Polar (owner's rule): no health or body promises at all — not only «лечит», also immunity, weight loss, detox, «восстановление
 * организма», blood pressure, illness. HomeStory: no «любое пятно», no «вечная чистота».
 */
// POLAR_HEALTH / HOMESTORY_PROMISE / pressure: one module for every text path (content/health-claims.ts).

/** Claims, money and numbers of ONE text (title + hook + cta + caption…). The same checks as `validatePlan`, per text. */
export function textIssues(text: string, f: { allowedText?: string; forbiddenClaims?: string; business?: Biz; allowed?: Set<string>; forbidden?: string[] }): string[] {
  const out: string[] = [];
  const allowed = f.allowed ?? new Set(numbersOf(f.allowedText ?? ""));
  const forbidden = f.forbidden ?? (f.forbiddenClaims ?? "").split(/[\n;]+/).map((s) => s.trim().toLowerCase()).filter((s) => s.length >= 4);
  if (MEDICAL.test(text)) out.push("медицинское обещание");
  const hit = claimHit(f.business, text);
  if (hit) out.push(f.business === "polar" ? `обещание про здоровье или давление (Polar): «${hit.slice(0, 40)}»` : "обещание «любое пятно / вечная чистота»");
  for (const c of forbidden) if (text.toLowerCase().includes(c)) { out.push(`запрещено брендом «${c.slice(0, 40)}»`); break; }
  const money = text.match(PRICE) ?? [];
  for (const m of money) if (!allowed.has(numbersOf(m)[0] ?? m)) { out.push(`цена ${m.trim()} не из фактов`); break; }
  // Small numbers («3 совета», «8 марта») and years are fine; anything bigger must come from the facts.
  for (const num of numbersOf(text)) if (!allowed.has(num) && Number(num) > 31 && !(Number(num) >= 2024 && Number(num) <= 2040)) { out.push(`число ${num} не из фактов`); break; }
  return out;
}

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
    const t = textIssues(text, { allowed, forbidden, business: f.business });
    if (t.length) issues.push(`Идея ${n}: ${t[0]}`);
  });
  return issues;
}

// ------------------------------------------------------------------ idea generator: candidates, dedup, scoring, selection

export const HOOK_TYPES = ["mistake", "contrast", "pov", "question", "myth", "before_after", "process", "number_fact", "local"] as const;
export type HookType = (typeof HOOK_TYPES)[number];
export const CTA_TYPES = ["save", "dm_keyword", "book", "ask_measure", "share"] as const;
export type CtaType = (typeof CTA_TYPES)[number];
export const EFFORTS = ["low", "medium", "high"] as const;

export type FormatPlan = {
  reel?: { sec: number; shot: string; onscreen: string; voice: string }[];
  slides?: { n: number; role: string; headline: string; body: string }[];
  story?: { frame: number; text: string; sticker: string }[];
};
export type SelfScores = { hook: number; specificity: number; proof: number; local: number; novelty: number };
/** One candidate of `content_idea_generator` (3 per slot). */
export type IdeaCandidate = {
  slot: number; rubric: string; language: "ru" | "lv" | "en"; title: string; angle: string; hook_type: HookType; hook: string;
  format_plan: FormatPlan; caption_draft: string; cta: { type: CtaType; text: string }; why_it_works: string; evidence_refs: string[];
  effort: (typeof EFFORTS)[number]; materials: { pool_ids: string[]; shots_needed: string[] }; self_scores: SelfScores; compliance_notes: string;
  /** Idea engine (generator text version 1): this candidate develops a leader (`leader_ref` = L1…). Absent on V1 candidates. */
  lineage?: "none" | "leader-rework" | "leader-similar"; leader_ref?: string;
};
/** A candidate that develops a leader is preferred in its slot (the leader already beat the brand's usual post). */
export const LEADER_BONUS = 0.15;

/** Lower case letters and digits only (any script), single spaces. */
const simNorm = (s: string) => s.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
/** Character trigrams of a text (with word borders). */
export function trigrams(s: string): Set<string> {
  const t = ` ${simNorm(s)} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}
/** Same topic and hook (title + hook), even rephrased: Jaccard of trigrams ≥ this → a duplicate. */
export const DUP_THRESHOLD = 0.45;
export const similarity = (a: string, b: string) => jaccard(trigrams(a), trigrams(b));
const maxSim = (grams: Set<string>, pool: Set<string>[]) => pool.reduce((m, g) => Math.max(m, jaccard(grams, g)), 0);

/** Every text of a candidate that a reader will see (checked for claims and numbers). */
export function candidateText(c: Pick<IdeaCandidate, "title" | "angle" | "hook" | "caption_draft" | "cta" | "format_plan">): string {
  const fp = c.format_plan ?? {};
  return [
    c.title, c.angle, c.hook, c.caption_draft, c.cta?.text,
    ...(fp.reel ?? []).flatMap((r) => [r.shot, r.onscreen, r.voice]),
    ...(fp.slides ?? []).flatMap((r) => [r.headline, r.body]),
    ...(fp.story ?? []).flatMap((r) => [r.text, r.sticker]),
  ].filter(Boolean).join(" \n ");
}

export type SelectContext = {
  business: Biz;
  slots: Slot[];
  rubrics: Rubric[];
  /** Rubric key → ideas in the recent weeks. */
  history?: Record<string, number>;
  /** Titles + hooks of the past (ideas, briefs, first caption lines) and of ideas chosen in earlier weeks. */
  past: string[];
  /** Every `ref` of the facts (p1, o2, k3, m4, s1, c2, shot ids…): `evidence_refs` must be among them. */
  refs: Set<string>;
  /** Pool refs (m1…) → material kind. */
  pool: Map<string, { kind: string }>;
  /** Shot ids the business may ask for. */
  shots?: Set<string>;
  /** Format → prior 0..1 from performance (missing = no data → 0.5). */
  formatPrior?: Partial<Record<Fmt, number>>;
  /** Performance refs of the top posts (citing them raises the prior). */
  topRefs?: Set<string>;
  calendar?: { ref: string; from: string; to: string }[];
  allowedText?: string;
  forbiddenClaims?: string;
  /** ONE output language of the plan run: a candidate in another language is rejected. */
  language?: "ru" | "lv" | "en";
};

const LIMITS = { title: 120, angle: 200, hook: 150, caption: 900, cta: 80, why: 240, notes: 160 } as const;
const clipTo = (s: unknown, n: number) => String(s ?? "").replace(/[ \t]+/g, " ").trim().slice(0, n);

/** Trim a raw candidate to the schema limits (the zod schema is a little more lenient so one long caption does not lose the week). */
export function clipCandidate(c: IdeaCandidate): IdeaCandidate {
  return {
    ...c, title: clipTo(c.title, LIMITS.title), angle: clipTo(c.angle, LIMITS.angle), hook: clipTo(c.hook, LIMITS.hook), caption_draft: String(c.caption_draft ?? "").trim().slice(0, LIMITS.caption),
    cta: { type: c.cta?.type ?? "save", text: clipTo(c.cta?.text, LIMITS.cta) }, why_it_works: clipTo(c.why_it_works, LIMITS.why), compliance_notes: clipTo(c.compliance_notes, LIMITS.notes),
    evidence_refs: [...new Set((c.evidence_refs ?? []).map((r) => String(r).trim()).filter(Boolean))].slice(0, 8),
    materials: { pool_ids: [...new Set((c.materials?.pool_ids ?? []).map((r) => String(r).trim()).filter(Boolean))].slice(0, 8), shots_needed: [...new Set((c.materials?.shots_needed ?? []).map((r) => String(r).trim()).filter(Boolean))].slice(0, 6) },
  };
}

/** Hard checks of one candidate: slot, rubric, claims, numbers not in facts, unknown pool id / evidence ref, a repeat of the past. */
export function checkCandidate(c: IdeaCandidate, ctx: SelectContext, pastGrams?: Set<string>[]): string[] {
  const out: string[] = [];
  const slot = ctx.slots[c.slot - 1];
  if (!slot) out.push(`слот №${c.slot} не существует`);
  const rub = ctx.rubrics.find((r) => r.key === c.rubric);
  if (!rub) out.push(`неизвестная рубрика «${c.rubric}»`);
  else if (slot && rub.formats?.length && !rub.formats.includes(slot.format)) out.push(`рубрика «${c.rubric}» не для формата ${slot.format}`);
  if (c.language !== "ru" && c.language !== "lv" && c.language !== "en") out.push("язык не ru/lv/en");
  else if (ctx.language && c.language !== ctx.language) out.push(`язык плана ${ctx.language}, а у идеи ${c.language}`);
  if (!c.title.trim()) out.push("пустое название");
  out.push(...textIssues(candidateText(c), { allowedText: ctx.allowedText, forbiddenClaims: ctx.forbiddenClaims, business: ctx.business }));
  for (const id of c.materials.pool_ids) if (!ctx.pool.has(id)) { out.push(`неизвестный материал ${id}`); break; }
  for (const r of c.evidence_refs) if (!ctx.refs.has(r)) { out.push(`неизвестная ссылка ${r}`); break; }
  const grams = pastGrams ?? ctx.past.map(trigrams);
  const s = maxSim(trigrams(`${c.title} ${c.hook}`), grams);
  if (s >= DUP_THRESHOLD) out.push(`повтор прошлой темы (сходство ${Math.round(s * 100)}%)`);
  return out;
}

export type ScoreParts = { self: number; novelty: number; material: number; prior: number; deficit: number; calendar: number; effort: number; total: number };

/**
 * Score of a candidate (0..1, higher is better): 0.30·self/5 + 0.20·novelty + 0.15·material readiness + 0.15·format prior
 * + 0.10·rubric share deficit + 0.10·calendar fit − effort penalty (high 0.1). The model's self-scores are only 30%:
 * the rest is decided by code from facts.
 */
export function scoreCandidate(c: IdeaCandidate, ctx: SelectContext, state: { grams: Set<string>[]; counts: Record<string, number>; total: number }): ScoreParts {
  const s = c.self_scores ?? { hook: 3, specificity: 3, proof: 3, local: 3, novelty: 3 };
  const vals = [s.hook, s.specificity, s.proof, s.local, s.novelty].map((v) => Math.min(5, Math.max(1, Number(v) || 1)));
  const self = vals.reduce((a, b) => a + b, 0) / vals.length / 5;
  const novelty = 1 - maxSim(trigrams(`${c.title} ${c.hook}`), state.grams);
  const material = c.materials.pool_ids.some((id) => ctx.pool.has(id)) ? 1 : c.materials.shots_needed.length ? 0.4 : 0.2;
  const slot = ctx.slots[c.slot - 1];
  let prior = slot ? ctx.formatPrior?.[slot.format] ?? 0.5 : 0.5;
  if (ctx.topRefs && c.evidence_refs.some((r) => ctx.topRefs!.has(r))) prior = (prior + 1) / 2;
  const rubrics = ctx.rubrics.filter((r) => r.share > 0);
  const sum = rubrics.reduce((a, r) => a + r.share, 0) || 1;
  const rub = rubrics.find((r) => r.key === c.rubric);
  let deficit = 0;
  if (rub) {
    const target = rub.share / sum, actual = (state.counts[rub.key] ?? 0) / (state.total + 1);
    deficit = Math.min(1, Math.max(0, (target - actual) / target));
  }
  let calendar = 0;
  if (slot) for (const r of c.evidence_refs) {
    const occ = ctx.calendar?.find((o) => o.ref === r);
    if (!occ) continue;
    const fit = slot.date >= addDaysYmd(occ.from, -3) && slot.date <= occ.to ? 1 : 0.3;
    calendar = Math.max(calendar, fit);
  }
  const effort = c.effort === "high" ? 0.1 : 0;
  const leader = c.lineage === "leader-rework" || c.lineage === "leader-similar" ? LEADER_BONUS : 0;
  const total = 0.3 * self + 0.2 * novelty + 0.15 * material + 0.15 * prior + 0.1 * deficit + 0.1 * calendar - effort + leader;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return { self: r3(self), novelty: r3(novelty), material, prior: r3(prior), deficit: r3(deficit), calendar, effort, total: r3(total) };
}

export type Chosen = { slot: number; candidate: IdeaCandidate; score: ScoreParts; alternatives: { candidate: IdeaCandidate; score: ScoreParts }[] };
export type Selection = { chosen: Chosen[]; rejected: { slot: number; title: string; issues: string[] }[]; emptySlots: number[] };

/** A post whose rubric is an offer («Предложение»): at most one a week. */
const isOffer = (c: IdeaCandidate, ctx: SelectContext) => ctx.rubrics.find((r) => r.key === c.rubric)?.pillar === "offer";
const ownFootage = (c: IdeaCandidate, ctx: SelectContext) => c.materials.pool_ids.some((id) => ctx.pool.get(id)?.kind === "video");

/**
 * One idea per slot, greedy in time order, with the weekly constraints: a hook type at most twice, at least one reel on own
 * footage when the week has a reel slot, the RU/LV mix within ±1 of the target, at most one pure offer, never the same rubric
 * twice in a row. When no candidate of a slot passes, the constraints are relaxed one by one (the offer cap last), so a slot with
 * a valid candidate is never left empty. Runners-up of the slot become its alternatives («Заменить идею» without a model call).
 */
export function selectIdeas(raw: IdeaCandidate[], ctx: SelectContext): Selection {
  const rejected: Selection["rejected"] = [];
  const pastGrams = ctx.past.filter(Boolean).map(trigrams);
  const bySlot = new Map<number, IdeaCandidate[]>();
  for (const r of raw) {
    const c = clipCandidate(r);
    const issues = checkCandidate(c, ctx, pastGrams);
    if (issues.length) { rejected.push({ slot: c.slot, title: c.title, issues }); continue; }
    bySlot.set(c.slot, [...(bySlot.get(c.slot) ?? []), c]);
  }
  const order = ctx.slots.map((s, i) => ({ s, n: i + 1 })).sort((a, b) => (a.s.date + a.s.time).localeCompare(b.s.date + b.s.time));
  const counts: Record<string, number> = { ...(ctx.history ?? {}) };
  let total = Object.values(counts).reduce((a, b) => a + b, 0);
  const grams = [...pastGrams];
  const chosen: Chosen[] = [];
  const emptySlots: number[] = [];
  const weekOf = (d: string) => mondayOf(d);
  const hookCount: Record<string, number> = {}, offerCount: Record<string, number> = {}, reelOwn: Record<string, boolean> = {};
  const slotsInWeek: Record<string, number> = {};
  for (const { s } of order) slotsInWeek[weekOf(s.date)] = (slotsInWeek[weekOf(s.date)] ?? 0) + 1;
    let prevRubric: string | null = null;

  order.forEach(({ s, n }, idx) => {
    const wk = weekOf(s.date);
    const list = (bySlot.get(n) ?? []).filter((c) => maxSim(trigrams(`${c.title} ${c.hook}`), grams.slice(pastGrams.length)) < DUP_THRESHOLD);
    if (!list.length) { emptySlots.push(n); return; }
    const scored = list.map((c) => ({ c, sc: scoreCandidate(c, ctx, { grams, counts, total }) })).sort((a, b) => b.sc.total - a.sc.total);
        const lastReel = s.format === "reel" && !order.slice(idx + 1).some((o) => o.s.format === "reel" && weekOf(o.s.date) === wk);
    const reelOwnPossible = scored.some(({ c }) => ownFootage(c, ctx));
    const checks: ((c: IdeaCandidate) => boolean)[] = [
      (c) => !(lastReel && !reelOwn[wk] && reelOwnPossible && !ownFootage(c, ctx)),
      (c) => (hookCount[`${wk}|${c.hook_type}`] ?? 0) < 2,
      (c) => c.rubric !== prevRubric,
      (c) => !(isOffer(c, ctx) && (offerCount[wk] ?? 0) >= 1),
    ];
    let pick: (typeof scored)[number] | undefined;
    // relax from the softest: rubric repeat, hook cap, own-footage reel; the offer cap goes last (the plan has ONE language: no language balance)
    for (const drop of [[], [2], [2, 1], [2, 1, 0], [0, 1, 2, 3]]) {
      pick = scored.find(({ c }) => checks.every((f, i) => drop.includes(i) || f(c)));
      if (pick) break;
    }
    pick ??= scored[0]!;
    const c = pick.c;
    chosen.push({ slot: n, candidate: c, score: pick.sc, alternatives: scored.filter((x) => x !== pick).slice(0, 2).map((x) => ({ candidate: x.c, score: x.sc })) });
    counts[c.rubric] = (counts[c.rubric] ?? 0) + 1; total++;
    grams.push(trigrams(`${c.title} ${c.hook}`));
    hookCount[`${wk}|${c.hook_type}`] = (hookCount[`${wk}|${c.hook_type}`] ?? 0) + 1;
    if (isOffer(c, ctx)) offerCount[wk] = (offerCount[wk] ?? 0) + 1;
    if (s.format === "reel" && ownFootage(c, ctx)) reelOwn[wk] = true;
    prevRubric = c.rubric;
  });
  return { chosen: chosen.sort((a, b) => a.slot - b.slot), rejected, emptySlots };
}

/** Brief of a post from a generated idea (title, angle, hook, plan of the format, caption draft, CTA, language): the post writer's input. */
/** SA components/plan-autopilot.tsx `ideaBrief`, as is. */
export function saIdeaBrief(idea: { title: string; hook: string; audience: string; emotion: string; cta: string }) {
  return [idea.title, idea.hook, idea.audience, idea.emotion, idea.cta].join("\n\n");
}

const tl = (key: string, params?: Record<string, string | number>) => tr("ru", key, params);
const briefLang = (l: "ru" | "lv" | "en") => (l === "lv" ? tl("content.brief.langLv") : l === "en" ? tl("content.brief.langEn") : tl("content.brief.langRu"));

/**
 * `o.language`: the language the post is WRITTEN in. When it differs from the idea's own language (a Russian idea made as Latvian), the
 * idea only gives the topic: its caption draft, scenario/slides texts and CTA are in another language and must not leak, so they are
 * left out; the CTA of the target language comes from the caller (`o.cta`, the brand's CTA in that language, may be empty).
 */
export function richIdeaBrief(i: { title: string; hook?: string | null; cta?: string | null; format: Fmt; details?: Record<string, unknown> | null }, o: { language?: "ru" | "lv" | "en"; cta?: string | null; /** the brief a PERSON reads (topic, hook, scenario, caption, CTA): no machine instructions (language rules, «не выдумывай») — see `ideaMachineLines` */ human?: boolean } = {}): string {
  const d = (i.details ?? {}) as Partial<IdeaCandidate> & { why?: string; language?: string; cta_type?: string; generator?: string; audience?: string; emotion?: string };
  const own = d.language === "ru" || d.language === "lv" || d.language === "en" ? d.language : (/[\u0400-\u04FF]/u.test(i.title) ? "ru" : "lv");
  const lang = o.language ?? own;
  // another language than the idea's: the idea gives the topic only; its texts and CTA in the other language never reach the writer
  const switched = !!o.language && o.language !== own;
  const cta = switched ? (o.cta ?? "") : (i.cta ?? "");
  const langLine = tl("content.brief.postLanguage", { lang: briefLang(lang) });
  const switchLine = switched ? tl("content.brief.switched", { own: briefLang(own), lang: briefLang(lang) }) : "";
  const human = o.human === true;
  // Social Assist «Создать карусель» from a plan idea (plan-autopilot ideaBrief): title, hook, audience, emotion and CTA, one per paragraph.
  if (d.generator === "sa_two_step" && i.format === "carousel") {
    const base = saIdeaBrief({ title: i.title, hook: i.hook ?? "", audience: switched ? "" : d.audience ?? "", emotion: switched ? "" : d.emotion ?? "", cta });
    return switched && !human ? `${base}\n\n${switchLine}\n${langLine}` : base;
  }
  if (!d.angle && !d.format_plan && !d.caption_draft) return ideaBrief({ ...i, cta, ...(switched ? { details: null } : {}) }, lang, { human }) + (switched && !human ? `\n${switchLine}` : "");
  const fp = (switched ? {} : d.format_plan ?? {}) as FormatPlan;
  const lines: string[] = [`Тема: ${i.title}.`];
  if (d.angle && !switched) lines.push(`Угол: ${d.angle}`);
  if (i.hook) lines.push(switched && !human ? `Смысл крючка (написать заново на нужном языке, не копировать): ${i.hook}` : `Крючок (первая строка / первые 1,5 секунды): ${i.hook}`);
  if (fp.reel?.length) lines.push("Сценарий ролика:", ...fp.reel.slice(0, 12).map((r) => `${r.sec}с — кадр: ${r.shot}; на экране: ${r.onscreen}${r.voice ? `; голос: ${r.voice}` : ""}`));
  if (fp.slides?.length) lines.push("Слайды:", ...fp.slides.slice(0, 10).map((r) => `${r.n}. [${r.role}] ${r.headline}${r.body ? ` — ${r.body}` : ""}`));
  if (fp.story?.length) lines.push("Кадры сторис:", ...fp.story.slice(0, 6).map((r) => `${r.frame}. ${r.text}${r.sticker ? ` (стикер: ${r.sticker})` : ""}`));
  if (d.caption_draft && !switched) lines.push(`Черновик подписи: ${d.caption_draft}`);
  if (cta) lines.push(`Призыв${d.cta_type && !switched ? ` (${d.cta_type})` : ""}: ${cta}`);
  if (!human) {
    if (switchLine) lines.push(switchLine);
    lines.push(langLine);
  }
  return lines.join("\n").slice(0, 3000);
}

/**
 * The machine half of an idea's brief: the language rules and «не выдумывай…» that the post / montage builders get with the request. Added
 * server-side when the request is sent; the person never sees or edits it (owner 12.12). Empty `human` brief + these lines = the old full brief.
 */
export function ideaMachineLines(i: { title: string; details?: Record<string, unknown> | null }, o: { language: "ru" | "lv" | "en" }): string {
  const d = (i.details ?? {}) as { language?: string };
  const own = d.language === "ru" || d.language === "lv" || d.language === "en" ? d.language : (/[\u0400-\u04FF]/u.test(i.title) ? "ru" : "lv");
  const switched = o.language !== own;
  return [switched ? tl("content.brief.switched", { own: briefLang(own), lang: briefLang(o.language) }) : "", tl("content.brief.postLanguage", { lang: briefLang(o.language) })].filter(Boolean).join("\n");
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
export function ideaBrief(i: { title: string; hook?: string | null; cta?: string | null; details?: Record<string, unknown> | null }, lang: BriefLang = "ru", o: { human?: boolean } = {}): string {
  const d = i.details ?? {};
  const bits = [i.hook, typeof d.why === "string" ? d.why : "", typeof d.audience === "string" ? d.audience : ""].map((x) => (x ?? "").toString().trim()).filter(Boolean);
  if (lang === "lv") return `Tēma: ${i.title}.${bits.length ? ` ${bits.join(" ")}` : ""}${i.cta ? ` Aicinājums: ${i.cta}.` : ""}${o.human ? "" : " Neizdomā cenas un solījumus."}`.trim();
  if (lang === "en") return `Topic: ${i.title}.${bits.length ? ` ${bits.join(" ")}` : ""}${i.cta ? ` Call to action: ${i.cta}.` : ""}${o.human ? "" : " Do not invent prices or promises."}`.trim();
  return `Тема: ${i.title}.${bits.length ? ` ${bits.join(" ")}` : ""}${i.cta ? ` Призыв: ${i.cta}.` : ""}${o.human ? "" : " Не выдумывай цены и обещания."}`.trim();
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
