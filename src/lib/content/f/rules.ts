/**
 * Правила Автопилота пакета F (группы «Контент» и «Реклама»). Все начинают выключенными на уровне У1 (DEFERRED №11):
 * включает человек. Правила ничего не публикуют и не меняют в рекламном кабинете: считают, готовят гипотезы, ставят задачи.
 *   ads.weekly_analysis    — по понедельникам: анализ рекламы за 30 дней (правила кода + ИИ, если есть ключ; иначе шаг человеку).
 *   ads.stale_data         — в рекламе нет свежих строк 4+ дня: задача «Загрузить отчёт Meta».
 *   content.ab_missing_post — в контент-тесте A/B не привязан пост: задача.
 *   seo.weekly_audit       — по понедельникам: повторный аудит последнего проверенного сайта бренда (сравнение с прошлым).
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { withTx } from "../../mutate";
import { defineRule } from "../../engine/registry";
import { createTaskOnce, type TaskInput } from "../../crm/tasks";
import { addRigaDays } from "../../time";
import { startAnalysis } from "../../ads/analysis";
import { startSeoAudit } from "../../seo/runs";

const hourRiga = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", hourCycle: "h23" }).format(d));
const dayRiga = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);
const weekdayRiga = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", weekday: "short" }).format(d);
const isMondayMorning = (d: Date) => weekdayRiga(d) === "Mon" && hourRiga(d) >= 8;
const weekKey = (d: Date) => dayRiga(d);


/** Одна задача на refKey: повторный запуск правила (тот же ключ) ничего не создаёт. */
async function taskOnce(input: TaskInput & { refKey: string }) {
  await withTx((tx) => createTaskOnce(tx, input));
}

async function ownerFor(business: Business) {
  const rows = await db().select({ id: schema.users.id, businesses: schema.users.businesses }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true)));
  return rows.find((r) => r.businesses.includes(business)) ?? null;
}

async function adBusinesses(sinceDays: number, now: Date): Promise<Business[]> {
  const from = new Date(now.getTime() - sinceDays * 86_400_000).toISOString().slice(0, 10);
  const rows = await db().selectDistinct({ b: schema.adsAdDaily.business }).from(schema.adsAdDaily).where(gte(schema.adsAdDaily.date, from));
  return rows.flatMap((r) => (r.b ? [r.b] : []));
}

defineRule({
  key: "ads.weekly_analysis", title: "Реклама: еженедельный анализ", business: null, defaultLevel: 1, maxLevel: 2,
  sweep: async ({ now }) => {
    if (!isMondayMorning(now)) return [];
    return (await adBusinesses(30, now)).map((b) => ({ key: `${b}:${weekKey(now)}`, data: { business: b } }));
  },
  runHit: async ({ now }, hit) => {
    const business = hit.data?.business as Business;
    const owner = await ownerFor(business);
    if (!owner) return { status: "skipped", reason: "нет владельца бренда для запуска анализа" };
    const r = await startAnalysis({ userId: owner.id, businesses: [business] }, { business, days: 30, today: dayRiga(now) });
    return { status: "succeeded", steps: [{ action: "analysis", status: "ok", output: { runId: r.run.id, reused: r.reused } }] };
  },
});

defineRule({
  key: "ads.stale_data", title: "Реклама: нет свежих данных", business: null, defaultLevel: 1, maxLevel: 1,
  sweep: async ({ now }) => {
    if (hourRiga(now) < 9) return [];
    const rows = await db().select({ b: schema.adsAdDaily.business, last: sql<string>`max(${schema.adsAdDaily.date})` }).from(schema.adsAdDaily).groupBy(schema.adsAdDaily.business);
    const limit = new Date(now.getTime() - 4 * 86_400_000).toISOString().slice(0, 10);
    return rows.filter((r) => r.b && r.last < limit).map((r) => ({ key: `${r.b}:${weekKey(now)}`, data: { business: r.b, last: r.last } }));
  },
  runHit: async ({ now }, hit) => {
    const business = hit.data?.business as Business;
    await taskOnce({
      title: "Загрузить отчёт Meta за последние дни", business, dueAt: addRigaDays(now, 2), refKey: `ads:stale:${business}:${weekKey(now)}`, labels: ["ads"],
      description: `Последняя строка рекламы — за ${hit.data?.last}. Выгрузите отчёт из Ads Manager (CSV) и загрузите на странице «Реклама → Импорт». Токен Meta пока не подключён.`,
    });
    return { status: "succeeded", steps: [{ action: "task", status: "ok" }] };
  },
});

defineRule({
  key: "content.ab_missing_post", title: "Контент: в тесте A/B не хватает поста", business: null, defaultLevel: 1, maxLevel: 1,
  sweep: async ({ now }) => {
    const items = await db().select({ id: schema.labItems.id, data: schema.labItems.data }).from(schema.labItems)
      .where(and(eq(schema.labItems.kind, "experiment"), inArray(schema.labItems.step, ["hypothesis", "plan", "running"])));
    return items.filter((i) => { const ab = (i.data as { content_ab?: { variants?: { A?: { post_id?: string | null }; B?: { post_id?: string | null } } } } | null)?.content_ab; return ab && (!ab.variants?.A?.post_id || !ab.variants?.B?.post_id); })
      .map((i) => ({ key: `${i.id}:${weekKey(now)}`, entity: { type: "lab_item", id: i.id } }));
  },
  runHit: async ({ now }, hit) => {
    const [it] = await db().select().from(schema.labItems).where(eq(schema.labItems.id, hit.entity!.id));
    if (!it) return { status: "skipped", reason: "эксперимент удалён" };
    await taskOnce({
      title: `Привязать пост к тесту «${it.title}»`.slice(0, 300), business: it.business, subjectType: "lab_item", subjectId: it.id, dueAt: addRigaDays(now, 2),
      refKey: `lab:${it.id}:ab-post:${weekKey(now)}`, labels: ["lab"], description: "Для сравнения нужны оба поста (A и B). Откройте тест и привяжите недостающий пост.",
    });
    return { status: "succeeded", entity: hit.entity, steps: [{ action: "task", status: "ok" }] };
  },
});

defineRule({
  key: "seo.weekly_audit", title: "SEO: еженедельная проверка сайта", business: null, defaultLevel: 1, maxLevel: 1,
  sweep: async ({ now }) => {
    if (!isMondayMorning(now)) return [];
    const rows = await db().select({ b: schema.seoAuditRuns.business, url: schema.seoAuditRuns.url }).from(schema.seoAuditRuns).where(eq(schema.seoAuditRuns.status, "done")).orderBy(desc(schema.seoAuditRuns.createdAt)).limit(50);
    const seen = new Set<string>();
    return rows.flatMap((r) => { if (!r.b || seen.has(r.b)) return []; seen.add(r.b); return [{ key: `${r.b}:${weekKey(now)}`, data: { business: r.b, url: r.url } }]; });
  },
  runHit: async (_c, hit) => {
    const business = hit.data?.business as Business;
    const owner = await ownerFor(business);
    if (!owner) return { status: "skipped", reason: "нет владельца бренда для запуска" };
    const r = await startSeoAudit({ userId: owner.id, businesses: [business] }, { business, url: String(hit.data?.url) });
    return { status: "succeeded", steps: [{ action: "audit", status: "ok", output: { runId: r.run.id, reused: r.reused } }] };
  },
});
