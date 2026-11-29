/**
 * A/B идей контента в Лаборатории (SOCIAL-ASSIST-PORT §4.6): идея → гипотеза → два поста → метрика из статистики постов →
 * вердикт кодом → итог и решение → урок (`content.lesson`). Карточка — обычный эксперимент Лаборатории (шаги, «Решения»,
 * отчёт, решение), у которого в данных есть `content_ab`; вердикт считает `content-ab-core.ts`, а не метрика дня.
 *
 * Почему не `metric_daily`: у поста нет «дня» — статистика копится по посту. Раз в сутки (пока тест идёт) снимается срез
 * по обоим постам в `lab_measurements` (вариант A/B, значение и охват); вердикт читает последний срез и число дней.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, LabItem, LabMeasurement } from "../db/schema";
import type { Session } from "../auth";
import { UserError } from "../crm/errors";
import { requestApproval } from "../approvals";
import { setBinding, clearBinding } from "../metrics/index";
import { mutate, withTx, type Actor, type Tx, userActor } from "../mutate";
import { addRigaDays, ymd } from "../time";
import { assertWrite, expData, getItem, lockItem, rawData, writeItem } from "./core";
import { createExperiment, patchExperiment } from "./experiments";
import { refreshVerdict } from "./measure";
import {
  AB_CHANGES, AB_METRICS, abDefaults, contentAbVerdict, lessonFromAb, metricOf,
  type AbChange, type AbMetric, type AbVariant, type AbVerdict,
} from "./content-ab-core";
import { labCode } from "./types";

const M = schema.labMeasurements;
export type Variant = "A" | "B";

export type NewContentExperiment = {
  title: string; business: Business; change: AbChange; changeNote?: string; metric: AbMetric;
  postAId?: string | null; postBId?: string | null; minLift?: number; minReach?: number; durationDays?: number; because?: string; ideaId?: string | null;
};

async function postOf(id: string, business: Business) {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, id));
  if (!p) throw new UserError("Пост не найден.", 409);
  if (p.business !== business) throw new UserError("Оба поста должны быть одного бренда: сравнивать Polar с HomeStory нельзя.");
  return p;
}

/** Один пост — один живой эксперимент: иначе его охват засчитается дважды. */
async function assertFree(postIds: string[], exceptItemId?: string) {
  if (!postIds.length) return;
  const rows = await db().select({ id: schema.labBindings.entityId, item: schema.labBindings.labItemId }).from(schema.labBindings)
    .where(and(eq(schema.labBindings.entityType, "post"), inArray(schema.labBindings.entityId, postIds)));
  for (const r of rows) {
    if (!r.item || r.item === exceptItemId) continue;
    const [it] = await db().select({ step: schema.labItems.step, number: schema.labItems.number }).from(schema.labItems).where(eq(schema.labItems.id, r.item));
    if (it && it.step !== "closed" && it.step !== "cancelled") throw new UserError(`Этот пост уже участвует в тесте ${labCode(it.number)}.`);
  }
}

/** Новый контент-эксперимент. Посты можно привязать позже («Привязать пост»). Возвращает карточку Лаборатории. */
export async function createContentExperiment(s: Pick<Session, "userId" | "businesses" | "role">, input: NewContentExperiment): Promise<LabItem> {
  if (!s.businesses.includes(input.business)) throw new UserError("Нет доступа к этому бренду.", 403);
  if (!(input.metric in AB_METRICS)) throw new UserError("Выберите метрику из списка.");
  if (!(input.change in AB_CHANGES)) throw new UserError("Выберите, что именно меняется во втором посте.");
  const title = input.title.trim();
  if (title.length < 3) throw new UserError("Дайте тесту короткое название.");
  const A = input.postAId ? await postOf(input.postAId, input.business) : null;
  const B = input.postBId ? await postOf(input.postBId, input.business) : null;
  if (A && B && A.id === B.id) throw new UserError("A и B — это два разных поста.");
  await assertFree([A?.id, B?.id].filter((x): x is string => !!x));
  const def = abDefaults(input.metric);
  const m = AB_METRICS[input.metric];
  const lift = input.minLift ?? def.minLift;
  const what = input.changeNote?.trim() || AB_CHANGES[input.change].toLowerCase();
  const actor = userActor(s.userId);
  const item = await withTx(async (tx) => {
    const row = await createExperiment(tx, {
      title, business: input.business, ownerId: s.userId, authoredBy: "human",
      data: {
        if: `Во втором посте изменить: ${what}`, then: `«${m.label.toLowerCase()}» у поста B окажется выше, чем у A, минимум на ${Math.round(lift * 100)} %`,
        because: (input.because ?? "").trim() || "Одно изменение при остальном прежнем: разницу можно связать с ним.",
        metric_key: m.key, success_rule: { op: "gte", value: lift }, stop_rule: { op: "lt", value: -lift },
        duration_days: Math.max(7, input.durationDays ?? 7), channel: "Instagram", audience: "подписчики и рекомендации Instagram", variants: ["A", "B"],
        content_ab: {
          change: input.change, change_note: input.changeNote?.trim().slice(0, 300) ?? "", metric: input.metric, min_lift: lift, min_reach: Math.max(input.minReach ?? def.minReach, def.minReach) /* review-5b: never below the minimum of data */, min_days: def.minDays,
          variants: { A: { post_id: A?.id ?? null }, B: { post_id: B?.id ?? null } },
        },
      },
    }, actor);
    if (input.ideaId) await tx.update(schema.contentIdeas).set({ status: "in_work", updatedAt: new Date() }).where(eq(schema.contentIdeas.id, input.ideaId));
    return row;
  });
  for (const [v, p] of [["A", A], ["B", B]] as const) if (p) await bindPost(item.id, v, p.id, s.userId);
  return item;
}

async function bindPost(itemId: string, variant: Variant, postId: string, userId: string | null) {
  await setBinding({ entityType: "post", entityId: postId, labItemId: itemId, variant, actorId: userId });
  await db().update(schema.posts).set({ hypothesisId: itemId }).where(eq(schema.posts.id, postId));
}

/** Привязать (или заменить) пост варианта, пока тест не закончен. */
export async function attachPost(s: Session, itemId: string, variant: Variant, postId: string | null): Promise<LabItem> {
  const item = await getItem(itemId);
  assertWrite(s, item);
  const d = expData(item);
  if (!d.content_ab) throw new UserError("Это не контент-эксперимент.");
  if (item.step === "closed" || item.step === "cancelled" || item.step === "decision" || item.step === "result") throw new UserError("Тест закончен: посты уже не меняют.");
  if (!item.business) throw new UserError("У теста нет бренда.");
  const other: Variant = variant === "A" ? "B" : "A";
  if (postId) {
    await postOf(postId, item.business);
    if (d.content_ab.variants[other].post_id === postId) throw new UserError("A и B — это два разных поста.");
    await assertFree([postId], itemId);
  }
  const old = d.content_ab.variants[variant].post_id;
  const content_ab = { ...d.content_ab, variants: { ...d.content_ab.variants, [variant]: { post_id: postId } } };
  const row = await withTx(async (tx) => patchExperiment(tx, itemId, { data: { content_ab } }, userActor(s.userId)));
  if (old && old !== postId) { await clearBinding("post", old); await db().update(schema.posts).set({ hypothesisId: null }).where(eq(schema.posts.id, old)); }
  if (postId) await bindPost(itemId, variant, postId, s.userId);
  return row;
}

// ------------------------------------------------------------------ measuring

/** Статистика поста по метрике теста: по `media_insights` (пост может иметь несколько медиа — карусель/сторис: суммируются). */
export async function postMetric(postId: string | null | undefined, metric: AbMetric): Promise<{ value: number; n: number } | null> {
  if (!postId) return null;
  const rows = await db().select().from(schema.mediaInsights).where(and(eq(schema.mediaInsights.postId, postId), eq(schema.mediaInsights.channel, "instagram")));
  if (!rows.length) return null;
  const sum = rows.reduce((t, r) => ({ reach: t.reach + r.reach, saves: t.saves + r.saves, shares: t.shares + r.shares, interactions: t.interactions + r.interactions }), { reach: 0, saves: 0, shares: 0, interactions: 0 });
  return metricOf(metric, sum);
}

/**
 * Срез за сутки (процесс «Автопилот → контент-эксперименты»): по одной строке на вариант в `lab_measurements` (день = вчера по Риге).
 * Возвращает варианты, по которым статистики ещё нет (для задачи «Подключите/проверьте Instagram»).
 */
export async function syncContentAb(itemId: string, now = new Date(), actor: Actor = { kind: "automation", id: "lab.content_ab" }): Promise<{ written: number; missing: Variant[] }> {
  const item = await getItem(itemId);
  const d = expData(item);
  if (!d.content_ab || item.kind !== "experiment" || (item.step !== "running" && item.step !== "result") || !item.startedAt) return { written: 0, missing: [] };
  const day = ymd(addRigaDays(now, -1));
  const last = item.endsAt ? ymd(addRigaDays(item.endsAt, -1)) : day;
  if (day < ymd(item.startedAt)) return { written: 0, missing: [] };
  const useDay = day > last ? last : day;
  const key = AB_METRICS[d.content_ab.metric].key;
  const missing: Variant[] = [];
  const values: (typeof M.$inferInsert)[] = [];
  for (const v of ["A", "B"] as const) {
    const st = await postMetric(d.content_ab.variants[v].post_id, d.content_ab.metric);
    if (!st || st.n <= 0) { missing.push(v); continue; }
    values.push({ itemId, variant: v, metricKey: key, day: useDay, value: String(st.value), n: Math.round(st.n), source: "auto" });
  }
  if (!values.length) return { written: 0, missing };
  await withTx(async (tx) => {
    for (const row of values) {
      await tx.insert(M).values(row).onConflictDoUpdate({ target: [M.itemId, M.variant, M.metricKey, M.day, M.source], set: { value: row.value, n: row.n } });
    }
    await refreshVerdict(tx, itemId, now, actor);
  });
  return { written: values.length, missing };
}

/** Вердикт карточки по срезам; `finished` — срок вышел или шаг дальше «Идёт». */
export function evaluateContentAb(item: LabItem, rows: LabMeasurement[], now = new Date()): AbVerdict | null {
  const d = expData(item);
  if (!d.content_ab) return null;
  const ab = d.content_ab;
  const pick = (v: Variant): AbVariant | null => {
    const mine = rows.filter((r) => r.variant === v && !r.excluded).sort((x, y) => x.day.localeCompare(y.day));
    if (!mine.length) return null;
    // ручная правка дня важнее автоматической, как в обычных тестах
    const byDay = new Map<string, LabMeasurement>();
    for (const r of mine) { const cur = byDay.get(r.day); if (!cur || (r.source === "manual" && cur.source !== "manual")) byDay.set(r.day, r); }
    const days = [...byDay.values()];
    const lastRow = days[days.length - 1];
    return { value: Number(lastRow.value), n: lastRow.n ?? 0, days: days.length };
  };
  const finished = (item.step !== "running" && item.step !== "hypothesis" && item.step !== "plan") || (!!item.endsAt && now.getTime() >= item.endsAt.getTime());
  return contentAbVerdict(pick("A"), pick("B"), { metric: ab.metric, minLift: ab.min_lift, minReach: ab.min_reach, minDays: ab.min_days }, { finished });
}

// ------------------------------------------------------------------ the lesson

const AREA_OF: Record<AbChange, "design" | "caption"> = { hook: "caption", caption: "caption", cover: "design", preset: "design", length: "design", time: "caption", format: "design", other: "caption" };

/**
 * Эксперимент закрыт решением: победа или явный проигрыш превращаются в КАНДИДАТ урока (`design_lessons`, область по изменению)
 * и в согласование `content.lesson` — урок включает владелец. «Пока неясно» и «Данные не пришли» урока не дают.
 */
export async function lessonAfterClose(tx: Tx, item: LabItem, actor: Actor): Promise<string | null> {
  const d = expData(item);
  if (!d.content_ab || d.content_ab.lesson_id) return d.content_ab?.lesson_id ?? null;
  const rows = await tx.select().from(M).where(eq(M.itemId, item.id));
  const v = evaluateContentAb({ ...item, step: "closed" }, rows);
  if (!v) return null;
  const les = lessonFromAb({ change: d.content_ab.change, changeNote: d.content_ab.change_note, metric: d.content_ab.metric, verdict: v });
  if (!les) return null;
  const [row] = await tx.insert(schema.designLessons).values({
    business: item.business, scope: "brand", area: AREA_OF[d.content_ab.change], rule: les.rule, evidence: { ...les.evidence, labItemId: item.id, code: labCode(item.number) }, signalCount: 2, status: "candidate",
  }).returning();
  const ap = await requestApproval(tx, {
    kind: "content.lesson", entity: { type: "design_lesson", id: row.id }, title: `Урок из теста ${labCode(item.number)}: ${row.rule.slice(0, 80)}`,
    summary: les.rule, payload: { lessonId: row.id, source: "lab", itemId: item.id }, preview: { "Правило": les.rule, "Тест": `${labCode(item.number)} «${item.title}»`, "Вердикт кода": v.headline },
    checks: [{ label: "Вердикт посчитан кодом по статистике двух постов", ok: true }, { label: `Доверие: ${v.trustWord}`, ok: v.trust !== "low" }],
    risk: "low", reversible: true, requestedBy: null, business: item.business, dedupeKey: `content.lesson:lab:${item.id}`, notify: false,
  });
  await tx.update(schema.designLessons).set({ approvalId: ap.id }).where(eq(schema.designLessons.id, row.id));
  const cur = await lockItem(tx, item.id);
  await writeItem(tx, cur, { data: { ...rawData(cur), content_ab: { ...d.content_ab, lesson_id: row.id } } }, actor, { audit: { урок: [null, row.rule.slice(0, 100)] } });
  await mutate(tx, { entityType: "lab_item", entityId: item.id, actor, changes: { "урок (кандидат)": [null, row.id] } });
  return row.id;
}
