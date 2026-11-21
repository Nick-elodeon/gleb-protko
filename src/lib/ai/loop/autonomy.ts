/**
 * Уровни и «Лимиты автономии» (03-spec §7.4) — проверка в ОДНОМ месте.
 *
 *   Пресеты для Глеба: «Осторожно» · «Обычно» (по умолчанию) · «Смело». Хранятся в `settings.autonomy_limits`.
 *   tierFor(fn, business, effect) → уровень 0..4 функции ИИ сейчас (с учётом пресета, флага `ai.autonomy`, стопа, ночи, автопонижения).
 *   checkAutonomy(category, ctx) → можно ли сделать САМОМУ прямо сейчас (сообщение клиенту, публикация, реклама, деньги).
 *     Зовут: `sendDraftTask` (engine/actions.ts), `proposeAction`; П8 `approvePost` и исполнитель рекламы П7 — по запросу.
 *
 * Ничего с внешним эффектом без «Да», пока не включён `ai.autonomy` и пресет не «Смело»: делегата нет (решение §12).
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { AiProposalEffect, Business } from "../../db/schema";
import { aiAutonomyOn } from "./flags";
import { rigaClock } from "./constraints";
import { isSafeEffect, kindEffect } from "../../approvals/effects";

export type Preset = "careful" | "normal" | "bold";
export const PRESETS: Preset[] = ["careful", "normal", "bold"];
export const DEFAULT_PRESET: Preset = "normal";

/** Тексты пресетов. Поведение — `checkAutonomy` и `computeTier` ниже; тест `tests/autonomy-presets.test.ts` сверяет одно с другим. */
export const PRESET_TEXT: Record<Preset, { title: string; does: string[]; tip: string }> = {
  careful: {
    title: "Осторожно",
    does: ["Сам: только внутреннее — задачи команде, черновики, напоминания вам.", "Всё, что увидят клиенты (напоминания о записи, анкеты, продления), ждёт вас в «Отправить вручную». Публикации, реклама и деньги — через ваше «Да»."],
    tip: "Ничего наружу без вашего «Да». Подходит, пока вы присматриваетесь к ИИ.",
  },
  normal: {
    title: "Обычно",
    does: ["Сам: внутреннее и рутина по правилам, которые вы уже включили (напоминания о записи, анкета, продление, этап заказа) — в часы для сообщений и с отменой в журнале.", "Через ваше «Да»: деньги, скидки, реклама, ответы клиентам. Публикации — только в слоты утверждённого плана, если вы это включили."],
    tip: "Рутину по утверждённым правилам делаем сами, деньги и клиенты — через ваше «Да».",
  },
  bold: {
    title: "Смело",
    does: ["Как «Обычно», плюс то, что ИИ уже делал хорошо: 14 дней без ошибок и не меньше 30 решений.", "Каждое такое действие можно отменить в журнале, пока не вышло время отмены."],
    tip: "ИИ сам делает то, что прошло проверку. Деньги на рекламу добавляются только с вашим «Да».",
  },
};

/** «Лимиты автономии» (§7.4). Значения по умолчанию; финальные цифры даёт Глеб (Q5). */
export type AutonomyLimits = {
  preset: Preset;
  messages: { fromHour: number; toHour: number; perClientPerDay: number; undoMinutes: number };
  posts: { perDay: number; slotsFromApprovedPlan: boolean };
  ads: { stepPct: number; minHoursBetween: number; cumulativePct30d: number; autoPauseLosing: boolean; monthlyCapCents: number | null };
  money: { quoteCents: number; discountPct: number; expenseCents: number; refundCents: number };
  night: { fromHour: number; toHour: number };
  aiBudget: { monthlyCents: number; warnPercent: number };
  /** Срок карточки, часы (деньги — отдельно). */
  expiry: { hours: number; moneyHours: number };
  /** Делегат на время отпуска: по умолчанию нет. */
  delegate: { userId: string; until: string; kinds: string[]; maxCents: number } | null;
};

export const LIMITS_DEFAULTS: AutonomyLimits = {
  preset: DEFAULT_PRESET,
  messages: { fromHour: 9, toHour: 20, perClientPerDay: 1, undoMinutes: 5 },
  posts: { perDay: 2, slotsFromApprovedPlan: false },
  ads: { stepPct: 20, minHoursBetween: 72, cumulativePct30d: 30, autoPauseLosing: false, monthlyCapCents: null },
  money: { quoteCents: 150_000, discountPct: 10, expenseCents: 10_000, refundCents: 0 },
  night: { fromHour: 21, toHour: 8 },
  /** Только значение по умолчанию для формы; настоящее число — `ai_config.monthly_cents` (см. `getAutonomyLimits`). */
  aiBudget: { monthlyCents: 6000, warnPercent: 80 },
  expiry: { hours: 48, moneyHours: 24 },
  delegate: null,
};

export const LIMITS_KEY = "autonomy_limits";

const int = (v: unknown, def: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def);
const bool = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def);

/** Сохранённое → полный объект: недостающее и мусор → значения по умолчанию. */
export function mergeLimits(raw: unknown): AutonomyLimits {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const d = LIMITS_DEFAULTS;
  const m = s.messages ?? {}, p = s.posts ?? {}, a = s.ads ?? {}, mo = s.money ?? {}, n = s.night ?? {}, b = s.aiBudget ?? {}, e = s.expiry ?? {};
  const dl = s.delegate && typeof s.delegate === "object" && typeof s.delegate.userId === "string" && typeof s.delegate.until === "string" ? s.delegate : null;
  return {
    preset: PRESETS.includes(s.preset) ? s.preset : d.preset,
    messages: { fromHour: int(m.fromHour, d.messages.fromHour, 0, 23), toHour: int(m.toHour, d.messages.toHour, 1, 24), perClientPerDay: int(m.perClientPerDay, d.messages.perClientPerDay, 0, 10), undoMinutes: int(m.undoMinutes, d.messages.undoMinutes, 1, 60) },
    posts: { perDay: int(p.perDay, d.posts.perDay, 0, 10), slotsFromApprovedPlan: bool(p.slotsFromApprovedPlan, d.posts.slotsFromApprovedPlan) },
    ads: {
      stepPct: int(a.stepPct, d.ads.stepPct, 1, 100), minHoursBetween: int(a.minHoursBetween, d.ads.minHoursBetween, 1, 720), cumulativePct30d: int(a.cumulativePct30d, d.ads.cumulativePct30d, 1, 300),
      autoPauseLosing: bool(a.autoPauseLosing, d.ads.autoPauseLosing), monthlyCapCents: typeof a.monthlyCapCents === "number" && a.monthlyCapCents > 0 ? Math.round(a.monthlyCapCents) : null,
    },
    money: { quoteCents: int(mo.quoteCents, d.money.quoteCents, 0, 1e9), discountPct: int(mo.discountPct, d.money.discountPct, 0, 100), expenseCents: int(mo.expenseCents, d.money.expenseCents, 0, 1e9), refundCents: int(mo.refundCents, d.money.refundCents, 0, 1e9) },
    night: { fromHour: int(n.fromHour, d.night.fromHour, 0, 23), toHour: int(n.toHour, d.night.toHour, 0, 23) },
    aiBudget: { monthlyCents: int(b.monthlyCents, d.aiBudget.monthlyCents, 0, 1_000_000), warnPercent: int(b.warnPercent, d.aiBudget.warnPercent, 10, 100) },
    expiry: { hours: int(e.hours, d.expiry.hours, 1, 24 * 14), moneyHours: int(e.moneyHours, d.expiry.moneyHours, 1, 24 * 14) },
    delegate: dl ? { userId: dl.userId, until: dl.until, kinds: Array.isArray(dl.kinds) ? dl.kinds.filter((k: unknown) => typeof k === "string") : [], maxCents: int(dl.maxCents, 0, 0, 1e9) } : null,
  };
}

/**
 * Бюджет ИИ — один источник правды: `ai_config` (по нему считает шлюз). В `settings.autonomy_limits` он не хранится;
 * `aiBudget` здесь всегда читается из `ai_config`, запись идёт туда же (`api/ai/limits`, «ИИ и бюджет»).
 */
async function aiBudgetNow(): Promise<AutonomyLimits["aiBudget"]> {
  const { getAiConfig } = await import("../config");
  const c = await getAiConfig();
  return { monthlyCents: c.monthlyCents, warnPercent: c.alertPercent };
}

async function storedLimits(): Promise<AutonomyLimits> {
  const [row] = await db().select({ v: schema.settings.value }).from(schema.settings).where(and(eq(schema.settings.key, LIMITS_KEY), sql`coalesce(${schema.settings.business}, '') = ''`));
  return mergeLimits(row?.v);
}

export async function getAutonomyLimits(): Promise<AutonomyLimits> {
  const [l, aiBudget] = await Promise.all([storedLimits(), aiBudgetNow()]);
  return { ...l, aiBudget };
}

/** Лимиты автономии. `aiBudget` сюда не пишется: его хранит `ai_config` (`updateAiConfig`). */
export async function setAutonomyLimits(patch: Partial<AutonomyLimits>): Promise<AutonomyLimits> {
  const cur = await storedLimits();
  const next = mergeLimits({ ...cur, ...patch, messages: { ...cur.messages, ...(patch.messages ?? {}) }, posts: { ...cur.posts, ...(patch.posts ?? {}) }, ads: { ...cur.ads, ...(patch.ads ?? {}) }, money: { ...cur.money, ...(patch.money ?? {}) }, night: { ...cur.night, ...(patch.night ?? {}) }, aiBudget: { ...cur.aiBudget, ...(patch.aiBudget ?? {}) }, expiry: { ...cur.expiry, ...(patch.expiry ?? {}) }, delegate: patch.delegate === undefined ? cur.delegate : patch.delegate });
  const { aiBudget: _budget, ...stored } = next;
  void _budget;
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${LIMITS_KEY}, null, ${JSON.stringify(stored)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
  return { ...next, aiBudget: await aiBudgetNow() };
}

// ------------------------------------------------------------------ уровень функции ИИ

/**
 * Функция ИИ: эффект и уровень по умолчанию (тень с первого дня для всего, что касается денег и клиентов).
 * `selfDo` — у функции есть исполнитель уровня 4, который читает этот уровень (`tierFor`) и делает сам. Только такие функции
 * предлагаются карточкой «Разрешить ИИ … без вашего Да?»: уровень, который никто не читает, владельцу не предлагаем.
 * Исполнители: `content.plan` — `autoAcceptPlan` (src/lib/content/d/plan-run.ts).
 */
export type FnSpec = { effect: AiProposalEffect; defaultLevel: 0 | 1 | 2 | 3 | 4; money?: boolean; client?: boolean; selfDo?: boolean };
export const FN_SPECS: Record<string, FnSpec> = {
  "ads.pause": { effect: "external_reversible", defaultLevel: 1, money: true },
  "ads.budget": { effect: "external_reversible", defaultLevel: 1, money: true },
  "ads.negative": { effect: "external_reversible", defaultLevel: 1, money: true },
  "ads.keyword": { effect: "external_reversible", defaultLevel: 1, money: true },
  "ads.card": { effect: "manual", defaultLevel: 3, money: true },
  "marketing.idea": { effect: "internal", defaultLevel: 3 },
  "lab.hypothesis": { effect: "internal", defaultLevel: 3 },
  "reply.draft": { effect: "external_irreversible", defaultLevel: 1, client: true },
  "reply.faq": { effect: "external_irreversible", defaultLevel: 1, client: true },
  "lead.next_action": { effect: "internal", defaultLevel: 1, client: true },
  "lead.task": { effect: "internal", defaultLevel: 4 },
  "quote.send": { effect: "external_irreversible", defaultLevel: 3, money: true, client: true },
  "content.plan": { effect: "internal", defaultLevel: 3, selfDo: true },
  "content.slot": { effect: "internal", defaultLevel: 3 },
  "post.carousel": { effect: "internal", defaultLevel: 4 },
  "post.publish": { effect: "external_irreversible", defaultLevel: 3 },
  /** Ролик из видео в боте (монтаж ИИ, публикация только через «Да»). */
  "video.publish": { effect: "external_irreversible", defaultLevel: 3 },
  "brief.daily": { effect: "internal", defaultLevel: 4 },
  /** P9: категория расхода (внутреннее, обратимо правкой); по умолчанию «тень» — ИИ предлагает молча, сверяем с тем, что поставил человек. */
  "finance.category": { effect: "internal", defaultLevel: 1 },
};
/**
 * Неизвестная функция: эффект по виду карточки (`kindEffect`); всё, что не явно внутреннее, — наружу и необратимо
 * (уровень 4 для неё не включается никогда).
 */
export const fnSpec = (fn: string): FnSpec => FN_SPECS[fn] ?? { effect: isSafeEffect(kindEffect(fn)) ? "internal" : "external_irreversible", defaultLevel: 3 };

/** Ключ уровня функции в `automation_rules`: `ai.<fn>`. */
export const levelKey = (fn: string) => `ai.${fn}`;

export type TierInputs = {
  fn: string; effect: AiProposalEffect; configured: number; preset: Preset; autonomyFlag: boolean;
  stopped: boolean; outboundPaused: boolean; night: boolean; requireReview: boolean;
};
export type TierResult = { tier: 0 | 1 | 2 | 3 | 4; reason: string | null };

/** Чистое правило уровня (проверяется таблицей случаев). */
export function computeTier(i: TierInputs): TierResult {
  let tier = Math.max(0, Math.min(4, Math.trunc(i.configured))) as TierResult["tier"];
  if (tier < 4) return { tier, reason: null };
  if (i.effect === "internal" || i.effect === "manual") return i.stopped && i.effect === "internal" ? { tier: 3, reason: "Включён «Стоп всё»" } : { tier, reason: null };
  // дальше: уровень 4 с внешним эффектом
  if (i.requireReview) return { tier: 3, reason: "Ваше правило: спрашивать меня" };
  if (i.stopped) return { tier: 3, reason: "Включён «Стоп всё»" };
  if (i.outboundPaused) return { tier: 3, reason: "Пауза всех исходящих" };
  if (!i.autonomyFlag) return { tier: 3, reason: "Самостоятельные действия наружу пока выключены" };
  if (i.preset !== "bold") return { tier: 3, reason: `Режим «${PRESET_TEXT[i.preset].title}»: наружу только через ваше «Да»` };
  if (i.effect === "external_irreversible") return { tier: 3, reason: "Это нельзя отменить: только через ваше «Да»" };
  if (i.night) return { tier: 3, reason: "Ночью ИИ делает только внутреннее" };
  return { tier, reason: null };
}

async function stopActive(): Promise<boolean> {
  const rows = (await db().execute(sql`select value from settings where key = 'stop.state' and coalesce(business, '') = '' limit 1`)) as unknown as { value: { active?: boolean } | null }[];
  return rows[0]?.value?.active === true;
}

async function configuredLevel(fn: string, business: Business | null): Promise<number | null> {
  const rows = await db().select().from(schema.automationRules).where(eq(schema.automationRules.key, levelKey(fn)));
  const row = rows.find((r) => r.business === (business ?? "")) ?? rows.find((r) => r.business === "");
  if (!row) return null;
  return row.enabled ? row.level : 0;
}

export const isNight = (at: Date, n = LIMITS_DEFAULTS.night) => {
  const { hour } = rigaClock(at);
  return n.fromHour > n.toHour ? hour >= n.fromHour || hour < n.toHour : hour >= n.fromHour && hour < n.toHour;
};

/** Уровень функции ИИ сейчас. */
export async function tierFor(fn: string, business: Business | null, opts: { effect?: AiProposalEffect; requireReview?: boolean; now?: Date } = {}): Promise<TierResult> {
  const now = opts.now ?? new Date();
  const spec = fnSpec(fn);
  const [limits, configured, autonomyFlag, stopped] = await Promise.all([getAutonomyLimits(), configuredLevel(fn, business), aiAutonomyOn(), stopActive()]);
  const { isOutboundPaused } = await import("../../autopilot/pause");
  return computeTier({
    fn, effect: opts.effect ?? spec.effect, configured: configured ?? spec.defaultLevel, preset: limits.preset, autonomyFlag,
    stopped, outboundPaused: await isOutboundPaused(now), night: isNight(now, limits.night), requireReview: !!opts.requireReview,
  });
}

// ------------------------------------------------------------------ сам прямо сейчас?

export type AutonomyCategory = "message" | "post" | "ads" | "money";
export type AutonomyCtx = { business?: Business | null; contactId?: string | null; amountCents?: number | null; now?: Date };
export type AutonomyCheck = { ok: true; undoUntil: Date | null } | { ok: false; reason: string; code: "stop" | "preset" | "hours" | "limit" | "money" };

const DAY = 86_400_000;

/**
 * Единая проверка «можно ли сделать самому прямо сейчас» (§7.4). Не заменяет согласия клиента и паузы —
 * их проверяет исполнитель; здесь лимиты автономии: часы, частота, сумма, стоп.
 */
export async function checkAutonomy(category: AutonomyCategory, ctx: AutonomyCtx = {}): Promise<AutonomyCheck> {
  const now = ctx.now ?? new Date();
  const limits = await getAutonomyLimits();
  if (await stopActive()) return { ok: false, reason: "включён «Стоп всё»", code: "stop" };
  // «Осторожно»: наружу ничего без «Да» — ни сообщения клиентам (напоминания, анкета, продление), ни публикации, ни реклама.
  if (limits.preset === "careful" && category !== "money") return { ok: false, reason: "режим «Осторожно»: наружу только через ваше «Да»", code: "preset" };
  const { hour } = rigaClock(now);
  switch (category) {
    case "message": {
      const m = limits.messages;
      if (hour < m.fromHour || hour >= m.toHour) return { ok: false, reason: `сам пишет клиентам только с ${m.fromHour}:00 до ${m.toHour}:00`, code: "hours" };
      if (ctx.contactId) {
        const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.tasks).where(and(
          eq(schema.tasks.contactId, ctx.contactId), gte(schema.tasks.sendAfter, new Date(now.getTime() - DAY)),
        ));
        const [{ s }] = await db().select({ s: sql<number>`count(*)::int` }).from(schema.messages).where(and(
          sql`${schema.messages.conversationId} in (select id from conversations where contact_id = ${ctx.contactId})`,
          eq(schema.messages.direction, "out"), sql`${schema.messages.authorId} is null`, gte(schema.messages.createdAt, new Date(now.getTime() - DAY)),
        ));
        if (n + s >= m.perClientPerDay) return { ok: false, reason: `не больше ${m.perClientPerDay} автосообщения клиенту за сутки`, code: "limit" };
      }
      return { ok: true, undoUntil: new Date(now.getTime() + m.undoMinutes * 60_000) };
    }
    case "post": {
      if (isNight(now, limits.night)) return { ok: false, reason: "ночью публикации сами не уходят", code: "hours" };
      if (!limits.posts.slotsFromApprovedPlan) return { ok: false, reason: "сам публикует только после «План утверждён — публиковать в слоты»", code: "preset" };
      return { ok: true, undoUntil: null };
    }
    case "ads": {
      // «Обычно»: реклама только через «Да»; «Смело»: сам, но в пределах месячного потолка и не ночью.
      if (limits.preset !== "bold") return { ok: false, reason: `режим «${PRESET_TEXT[limits.preset].title}»: реклама только через ваше «Да»`, code: "preset" };
      if (isNight(now, limits.night)) return { ok: false, reason: "ночью реклама сама не меняется", code: "hours" };
      if (!limits.ads.monthlyCapCents) return { ok: false, reason: "не задан месячный потолок рекламы", code: "limit" };
      return { ok: true, undoUntil: null };
    }
    case "money":
      return { ok: false, reason: "деньги — только через ваше «Да»", code: "money" };
  }
}
