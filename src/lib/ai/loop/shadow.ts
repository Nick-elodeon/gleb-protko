/**
 * `ai-shadow-compare` (08:25): «ИИ проверяет себя» (03-spec §7.4). Тень — предложения уровня 1, Глеб их не видел.
 * Каждое утро сравниваем тень за вчера с тем, что сделали люди с тем же объектом, и пишем строку для журнала и брифа:
 * «ИИ предложил бы 9 действий, вы сделали похоже в 7 (78 %)».
 *
 * «Похоже» — код, без модели: то же действие с тем же объектом (реклама), ответ человека клиенту в том же диалоге,
 * задача или сдвиг стадии по той же сделке, решение «Да» по тому же объекту. Текст клиентов не читается.
 */
import { and, eq, gt, gte, isNull, lt, sql } from "drizzle-orm";
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";
import { db, schema } from "../../db";
import type { AiProposal } from "../../db/schema";
import { isPausedStatus, REPLY_MATCH, textSimilarity } from "./shadow-sources";

const P = () => schema.aiProposals;
const TZ = "Europe/Riga";
export const SHADOW_KEY = "ai.shadow.daily";

export type ShadowDay = { date: string; suggested: number; matched: number; percent: number | null; byFn: Record<string, { suggested: number; matched: number }>; at: string };

/** Строка для журнала и брифа. Чистая функция. */
export function shadowLine(d: Pick<ShadowDay, "suggested" | "matched" | "percent"> | null): string | null {
  if (!d || d.suggested === 0) return null;
  const word = plural(d.suggested, "действие", "действия", "действий");
  return `ИИ предложил бы ${d.suggested} ${word}, вы сделали похоже в ${d.matched} (${d.percent ?? 0} %)`;
}

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/** Сделал ли человек похожее (с момента предложения до `until`). */
export async function humanDidSimilar(p: AiProposal, until: Date): Promise<{ matched: boolean; by: string | null }> {
  const since = p.createdAt;
  const head = p.fn.split(".")[0];
  const sid = p.subjectId;
  if (head === "ads" && sid) {
    const kind = p.fn.split(".")[1];
    const [a] = await db().select({ id: schema.adsActions.id }).from(schema.adsActions).where(and(
      eq(schema.adsActions.initiator, "user"), gte(schema.adsActions.createdAt, since), lt(schema.adsActions.createdAt, until),
      sql`(${schema.adsActions.targetExternalId} = ${sid} or ${schema.adsActions.objectId}::text = ${sid})`,
      kind ? eq(schema.adsActions.kind, kind as never) : undefined,
    )).limit(1);
    if (a) return { matched: true, by: "ads_actions" };
    if (p.fn === "ads.pause") {
      // Владелец поставил паузу сам в кабинете: событие статуса в журнале кабинета…
      const [ev] = await db().select({ id: schema.adsActivity.id }).from(schema.adsActivity).where(and(
        eq(schema.adsActivity.category, "status"), eq(schema.adsActivity.objectId, sid), gte(schema.adsActivity.occurredAt, since), lt(schema.adsActivity.occurredAt, until),
      )).limit(1);
      if (ev) return { matched: true, by: "ads_activity" };
      // …или объект после синхронизации стоит на паузе, а при предложении не стоял.
      const was = (p.facts as { statusAtProposal?: string | null }).statusAtProposal ?? null;
      if (!isPausedStatus(was)) {
        const objs = await db().select({ status: schema.adsObjects.status, eff: schema.adsObjects.effectiveStatus, at: schema.adsObjects.syncedAt }).from(schema.adsObjects).where(eq(schema.adsObjects.externalId, sid));
        if (objs.some((o) => (isPausedStatus(o.status) || isPausedStatus(o.eff)) && o.at.getTime() >= since.getTime())) return { matched: true, by: "ads_objects" };
      }
    }
  }
  if ((head === "reply" || head === "message") && p.subjectType === "conversation" && sid && p.business !== "polar") {
    // Только исходящие сообщения сотрудников (текст клиента не читается). Есть черновик ИИ — сравниваем с ним.
    const sent = await db().select({ text: schema.messages.text }).from(schema.messages).where(and(
      eq(schema.messages.conversationId, sid), eq(schema.messages.direction, "out"), sql`${schema.messages.authorId} is not null`,
      gte(schema.messages.createdAt, since), lt(schema.messages.createdAt, until),
    )).limit(20);
    const draft = typeof (p.payload as { draft?: unknown }).draft === "string" ? String((p.payload as { draft: string }).draft) : null;
    if (draft ? sent.some((m) => textSimilarity(draft, m.text) >= REPLY_MATCH) : sent.length > 0) return { matched: true, by: "messages" };
  }
  if (p.fn === "finance.category" && sid) {
    // Тень категорий: человек подтвердил расход с той же категорией, что предложил бы ИИ.
    const [e] = await db().select({ status: schema.expenses.status, category: schema.expenses.category }).from(schema.expenses).where(eq(schema.expenses.id, sid));
    const want = (p.payload as { category?: string }).category;
    if (e?.status === "confirmed" && want && e.category === want) return { matched: true, by: "expenses" };
  }
  if (p.subjectType === "deal" && sid) {
    const [t] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.dealId, sid), gte(schema.tasks.createdAt, since), lt(schema.tasks.createdAt, until), sql`${schema.tasks.createdBy} is not null`)).limit(1);
    if (t) return { matched: true, by: "tasks" };
    const [d] = await db().select({ id: schema.deals.id }).from(schema.deals).where(and(eq(schema.deals.id, sid), gt(schema.deals.stageChangedAt, since))).limit(1);
    if (d) return { matched: true, by: "deals" };
  }
  if (p.subjectType && sid) {
    const [a] = await db().select({ id: schema.approvals.id }).from(schema.approvals).where(and(
      eq(schema.approvals.entityType, p.subjectType), eq(schema.approvals.entityId, sid), eq(schema.approvals.status, "approved"),
      gte(schema.approvals.decidedAt, since), lt(schema.approvals.decidedAt, until),
    )).limit(1);
    if (a) return { matched: true, by: "approvals" };
  }
  return { matched: false, by: null };
}

/** Сравнить тень за прошлый день (Рига) и сохранить итог. Повторный запуск за тот же день пересчитывает. */
export async function shadowCompare(now = new Date()): Promise<ShadowDay> {
  const today = formatInTimeZone(now, TZ, "yyyy-MM-dd");
  const start = fromZonedTime(`${today}T00:00:00`, TZ);
  const yStart = new Date(start.getTime() - 86_400_000);
  const day = formatInTimeZone(yStart, TZ, "yyyy-MM-dd");
  const rows = await db().select().from(P()).where(and(eq(P().status, "shadow"), gte(P().createdAt, new Date(yStart.getTime() - 3_600_000 * 2)), lt(P().createdAt, start)));
  const inDay = rows.filter((r) => formatInTimeZone(r.createdAt, TZ, "yyyy-MM-dd") === day);
  const byFn: ShadowDay["byFn"] = {};
  let matched = 0;
  for (const p of inDay) {
    const m = await humanDidSimilar(p, now);
    byFn[p.fn] ??= { suggested: 0, matched: 0 };
    byFn[p.fn].suggested++;
    if (m.matched) { matched++; byFn[p.fn].matched++; }
    const outcome = { checks: [], final: "n/a" as const, note: m.matched ? `Похоже сделали: ${m.by}` : "Люди сделали иначе или ничего", shadow: { matched: m.matched, by: m.by, comparedAt: now.toISOString() } };
    await db().update(P()).set({ outcome, updatedAt: now }).where(eq(P().id, p.id));
  }
  const res: ShadowDay = { date: day, suggested: inDay.length, matched, percent: inDay.length ? Math.round((matched / inDay.length) * 100) : null, byFn, at: now.toISOString() };
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${SHADOW_KEY}, null, ${JSON.stringify(res)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
  return res;
}

/** Последний итог тени (для брифа П6 и журнала). */
export async function lastShadowDay(): Promise<ShadowDay | null> {
  const [row] = await db().select({ v: schema.settings.value }).from(schema.settings).where(and(eq(schema.settings.key, SHADOW_KEY), isNull(schema.settings.business)));
  return (row?.v as ShadowDay | undefined) ?? null;
}

export type ShadowItem = { id: string; fn: string; business: string | null; at: string; title: string; matched: boolean | null; why: string };

/** «Что бы сделал ИИ»: тень за 7 дней, свежие сверху. */
export async function shadowItems(limit = 50): Promise<ShadowItem[]> {
  const rows = await db().select().from(P()).where(and(eq(P().status, "shadow"), gte(P().createdAt, new Date(Date.now() - 7 * 86_400_000))))
    .orderBy(sql`${P().createdAt} desc`).limit(limit);
  return rows.map((r) => ({
    id: r.id, fn: r.fn, business: r.business, at: r.createdAt.toISOString(), title: String((r.payload as { title?: unknown }).title ?? FN_TITLE[r.fn] ?? r.fn),
    matched: (r.outcome as { shadow?: { matched?: boolean } } | null)?.shadow?.matched ?? null, why: r.why.replace(/\{[fr]:[^}]*\}/g, "").trim(),
  }));
}

/** Названия функций для владельца (без ключей). */
export const FN_TITLE: Record<string, string> = {
  "ads.pause": "Остановить рекламу", "ads.budget": "Изменить бюджет рекламы", "ads.negative": "Добавить минус-слово", "ads.keyword": "Изменить ключевое слово",
  "ads.card": "Совет по рекламе", "reply.draft": "Ответ клиенту", "reply.faq": "Ответ на частый вопрос", "lead.next_action": "Следующий шаг по заявке",
  "lead.task": "Задача команде по заявке", "content.plan": "Контент-план", "content.slot": "Пост в плане", "post.publish": "Опубликовать пост", "video.publish": "Опубликовать ролик",
  "post.carousel": "Собрать пост", "marketing.idea": "Идея по рекламе", "lab.hypothesis": "Что попробовать", "quote.send": "Отправить КП", "brief.daily": "Утренняя сводка",
};
