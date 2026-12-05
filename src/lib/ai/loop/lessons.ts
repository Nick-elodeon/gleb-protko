/**
 * Память правил Глеба (03-spec §7.2): одна таблица `design_lessons` для уроков дизайна, рекламы и правил из комментариев.
 *
 *   lessonsFor(agentKey, business, fn) → ≤12 активных правил для контекста агента (`facts.owner_rules`), с короткими
 *     ссылками {r:a}…{r:l} (без цифр: валидаторы агентов запрещают цифры вне ссылок на факты).
 *   constraintsFor(business, fn) → жёсткие правила для проверки кодом до показа (`proposeAction`).
 *   archiveLesson(id) — ✕ в «Чему научился ИИ»: сразу перестаёт попадать в контекст и в проверки.
 */
import { and, desc, eq, isNull, or, sql, inArray } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business, DesignLesson, LessonArea, LessonConstraint } from "../../db/schema";
import type { ActiveConstraint } from "./constraints";

export const MAX_LESSONS = 12;
/** Ссылки на правила в ответе модели: {r:a} … {r:l}. */
export const RULE_ALIASES = "abcdefghijkl".split("");
export const RULE_REF = /\{r:([a-l])\}/g;

/** Область правил агента, если в самом правиле агенты не перечислены. */
export const AGENT_AREAS: Record<string, LessonArea[]> = {
  daily_brief: ["brief"],
  carousel_composer: ["caption", "design"],
  carousel_revision: ["caption", "design"],
  content_plan_writer: ["plan"],
  content_idea_generator: ["plan"],
  content_idea_generator_ie: ["plan"],
  marketing_insights: ["ads"],
  inbound_triage: ["reply"],
  quote_drafter: ["leads"],
  video_edl: ["video"],
  expense_categorizer: ["finance"],
  finance_month_report: ["finance"],
};
/** Агенты, которые читают и правила другого агента (тот же продукт, новый исполнитель). */
const AGENT_ALIASES: Record<string, string[]> = { content_idea_generator: ["content_idea_generator", "content_plan_writer"], content_idea_generator_ie: ["content_idea_generator", "content_plan_writer"] };
/** Агенты, которые сами читают уроки дизайна (`composer.activeLessons`): им даём только правила из комментариев. */
const SELF_READS_SIGNAL_LESSONS = new Set(["carousel_composer", "carousel_revision"]);

/**
 * Агенты, к которым `lessonsFor` подключён (честность §7.2 п.5: «ИИ учтёт» пишем только для них).
 * Подключение — в `run-agent.ts` (`loopContext`), без правки файлов агентов.
 */
export const LESSON_AGENTS = ["daily_brief", "carousel_composer", "content_plan_writer", "content_idea_generator", "content_idea_generator_ie", "marketing_insights", "expense_categorizer", "finance_month_report", "video_edl"] as const;
export const lessonsWired = (agentKey: string): boolean => (LESSON_AGENTS as readonly string[]).includes(agentKey);

/** Какие агенты учтут правило функции `fn` (для фразы «ИИ учтёт» в карточке). */
export const FN_AGENT: Record<string, string> = {
  "brief": "daily_brief", "content.plan": "content_plan_writer", "content.slot": "content_plan_writer",
  "post.carousel": "carousel_composer", "post.publish": "carousel_composer", "post.caption": "carousel_composer",
  "ads": "marketing_insights", "marketing": "marketing_insights", "lab": "marketing_insights",
  "finance.category": "expense_categorizer", "finance.report": "finance_month_report", "finance.close": "finance_month_report", "finance": "finance_month_report",
  "video.publish": "video_edl", "video": "video_edl",
};
export function agentForFn(fn: string): string | null {
  if (FN_AGENT[fn]) return FN_AGENT[fn];
  const head = fn.split(".")[0];
  return FN_AGENT[head] ?? null;
}

export type OwnerRule = { id: string; ref: string; rule: string; polarity: "do" | "dont"; kind: string | null; constraint: LessonConstraint | null };

const L = () => schema.designLessons;

function activeWhere(now: Date) {
  return and(eq(L().status, "active"), or(isNull(L().expiresAt), sql`${L().expiresAt} > ${now.toISOString()}::timestamptz`));
}

/**
 * ≤12 активных правил для агента. Порядок: слова самого Глеба (`owner_direct`), правила этой функции, свежие.
 * `business` null — оба бизнеса (сводка по двум брендам).
 */
export async function lessonsFor(agentKey: string, business: Business | null, fn?: string | null, now = new Date()): Promise<OwnerRule[]> {
  const areas = AGENT_AREAS[agentKey] ?? [];
  // The idea generator builds the same plan: rules written for «контент-план» (content_plan_writer) reach it too.
  const keys = AGENT_ALIASES[agentKey] ?? [agentKey];
  const forAgent = sql`${L().agentKeys} && ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]`;
  const byArea = areas.length ? sql`(cardinality(${L().agentKeys}) = 0 and ${L().area} = ANY(ARRAY[${sql.join(areas.map((a) => sql`${a}`), sql`, `)}]::text[]))` : sql`false`;
  const fnOk = fn
    ? sql`(cardinality(${L().fns}) = 0 or ${fn} = ANY(${L().fns}) or exists (select 1 from unnest(${L().fns}) f where ${fn} like f || '.%'))`
    : sql`true`;
  const rows = await db().select().from(L()).where(and(
    activeWhere(now),
    business ? or(eq(L().business, business), isNull(L().business)) : undefined,
    sql`(${forAgent} or ${byArea})`,
    fnOk,
    SELF_READS_SIGNAL_LESSONS.has(agentKey) ? sql`${L().kind} is not null` : undefined,
  )).orderBy(...[
    desc(L().ownerDirect),
    ...(fn ? [desc(sql`(${fn} = ANY(${L().fns}))`)] : []),
    desc(L().updatedAt),
  ]).limit(MAX_LESSONS);
  return rows.map((r, i) => ({ id: r.id, ref: RULE_ALIASES[i], rule: r.rule, polarity: r.polarity, kind: r.kind, constraint: r.constraint ?? null }));
}

/** Отметить, что правила ушли в контекст: `hits + 1`, `last_applied_at`. */
export async function markApplied(ids: string[], now = new Date()): Promise<void> {
  if (!ids.length) return;
  await db().update(L()).set({ hits: sql`${L().hits} + 1`, lastAppliedAt: now }).where(inArray(L().id, ids));
}

/** Жёсткие правила, которые действуют для функции `fn` бизнеса (правила без бизнеса — для обоих). */
export async function constraintsFor(business: Business | null, fn: string, now = new Date()): Promise<ActiveConstraint[]> {
  const rows = await db().select({ id: L().id, rule: L().rule, c: L().constraint, fns: L().fns }).from(L()).where(and(
    activeWhere(now), sql`${L().constraint} is not null`,
    business ? or(eq(L().business, business), isNull(L().business)) : undefined,
  ));
  return rows
    .filter((r) => !r.fns.length || r.fns.some((f) => fn === f || fn.startsWith(`${f}.`)))
    .map((r) => ({ lessonId: r.id, rule: r.rule, constraint: r.c as LessonConstraint }));
}

export type NewLesson = {
  business: Business | null;
  area: LessonArea;
  rule: string;
  kind: "preference" | "fact" | "rule";
  agentKeys?: string[];
  fns?: string[];
  skillKey?: string | null;
  polarity?: "do" | "dont";
  constraint?: LessonConstraint | null;
  sourceProposalId?: string | null;
  /** true: включено сразу (слова Глеба: preference / fact и правила без денег, клиентов и рекламы). */
  ownerDirect: boolean;
  createdBy?: string | null;
  expiresAt?: Date | null;
};

/**
 * Записать правило. Если уже есть активное правило того же агента и функции с тем же смыслом (тот же текст) — вернуть его.
 * Новое правило с тем же `skill_key` и функцией вытесняет старое (`supersedes`, старое → archived).
 */
export async function createLesson(x: NewLesson, now = new Date()): Promise<DesignLesson> {
  const rule = x.rule.trim().slice(0, 200);
  const [same] = await db().select().from(L()).where(and(eq(L().rule, rule), inArray(L().status, ["active", "candidate"]), x.business ? eq(L().business, x.business) : isNull(L().business)));
  if (same) return same;
  let supersedes: string | null = null;
  if (x.skillKey && x.fns?.length) {
    const [old] = await db().select({ id: L().id }).from(L()).where(and(eq(L().status, "active"), eq(L().skillKey, x.skillKey), sql`${L().fns} && ARRAY[${sql.join(x.fns.map((f) => sql`${f}`), sql`, `)}]::text[]`,
      x.business ? eq(L().business, x.business) : isNull(L().business), eq(L().polarity, x.polarity ?? "do")));
    if (old && x.ownerDirect) {
      supersedes = old.id;
      await db().update(L()).set({ status: "archived", archivedAt: now, updatedAt: now }).where(eq(L().id, old.id));
    }
  }
  const [row] = await db().insert(L()).values({
    business: x.business, scope: "brand", area: x.area, rule, evidence: { source: "feedback_to_rule", proposalId: x.sourceProposalId ?? null },
    signalCount: 1, status: x.ownerDirect ? "active" : "candidate", agentKeys: x.agentKeys ?? [], fns: x.fns ?? [], skillKey: x.skillKey ?? null,
    polarity: x.polarity ?? "do", constraint: x.constraint ?? null, kind: x.kind, sourceProposalId: x.sourceProposalId ?? null,
    ownerDirect: x.ownerDirect, supersedes, createdBy: x.createdBy ?? null, expiresAt: x.expiresAt ?? null, createdAt: now, updatedAt: now,
  }).returning();
  return row;
}

/** ✕ в «Чему научился ИИ»: правило перестаёт действовать сразу. */
export async function archiveLesson(id: string, by: string | null, now = new Date()): Promise<boolean> {
  const r = await db().update(L()).set({ status: "archived", archivedAt: now, archivedBy: by, updatedAt: now })
    .where(and(eq(L().id, id), inArray(L().status, ["active", "candidate"]))).returning({ id: L().id });
  return r.length > 0;
}

/** «Запомнить как правило?» → Да. */
export async function activateLesson(id: string, now = new Date()): Promise<boolean> {
  const r = await db().update(L()).set({ status: "active", updatedAt: now }).where(and(eq(L().id, id), eq(L().status, "candidate"))).returning({ id: L().id });
  return r.length > 0;
}

export type LessonView = {
  id: string; rule: string; business: Business | null; area: string; agentKeys: string[]; kind: string | null; ownerDirect: boolean; status: string;
  hard: boolean; hits: number; lastAppliedAt: string | null; createdAt: string; fromComment: boolean;
  /** Кандидат из комментария не владельца (менеджер): имя автора. null — владелец, система или без автора. */
  proposedBy: string | null;
};

/** Список для «Чему научился ИИ»: активные (с ✕) и ждущие «Запомнить?», по бизнесам пользователя. */
export async function listLessons(businesses: Business[], opts: { limit?: number } = {}): Promise<LessonView[]> {
  const rows = await db().select().from(L()).where(and(
    inArray(L().status, ["active", "candidate"]),
    sql`${L().area} <> 'design' or ${L().kind} is not null`,
  )).orderBy(desc(L().ownerDirect), desc(L().updatedAt)).limit(opts.limit ?? 100);
  const authorIds = [...new Set(rows.filter((r) => r.status === "candidate" && r.createdBy).map((r) => r.createdBy!))];
  const authors = authorIds.length ? await db().select({ id: schema.users.id, name: schema.users.name, role: schema.users.role }).from(schema.users).where(inArray(schema.users.id, authorIds)) : [];
  const manager = new Map(authors.filter((a) => a.role !== "owner").map((a) => [a.id, a.name || "Менеджер"]));
  return rows
    .filter((r) => (r.business ? businesses.includes(r.business) : businesses.length >= 2))
    .map((r) => ({
      proposedBy: r.status === "candidate" && r.createdBy ? manager.get(r.createdBy) ?? null : null,
      id: r.id, rule: r.rule, business: r.business, area: r.area, agentKeys: r.agentKeys, kind: r.kind, ownerDirect: r.ownerDirect, status: r.status, hard: !!r.constraint,
      hits: r.hits, lastAppliedAt: r.lastAppliedAt ? r.lastAppliedAt.toISOString() : null, createdAt: r.createdAt.toISOString(), fromComment: !!r.sourceProposalId,
    }));
}
