/**
 * Процессы пакета 3C: ночной расчёт метрик (`metrics.nightly`) и `autopilot.level_suggestions` (№32). Оба — сборщики движка 2A:
 * один запуск на сутки (ключ `daily:<день>`), повторные минуты ничего не делают. Применение «Принять» предложения —
 * потребитель `approval.decided` ниже.
 */
import { formatInTimeZone } from "date-fns-tz";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { defineRule } from "../engine/registry";
import { defineConsumer } from "../engine/consumers";
import { updateRule } from "../engine/registry";
import { TZ } from "../time";
import { runMetricsNightly } from "./nightly";
import { requestLevelSuggestions, SUGGEST_DEFAULTS } from "./suggestions";

const hourRiga = (d: Date) => Number(formatInTimeZone(d, TZ, "H"));
const dayRiga = (d: Date) => formatInTimeZone(d, TZ, "yyyy-MM-dd");

defineRule({
  key: "metrics.nightly", title: "Ночной расчёт метрик", business: null, defaultLevel: 4, maxLevel: 4,
  sweep: async ({ now }) => (hourRiga(now) >= 2 ? [{ key: `daily:${dayRiga(now)}` }] : []),
  runHit: async ({ cfg, now }) => {
    if (cfg.level === 0) return { status: "skipped", reason: "Режим «Вручную»" };
    const r = await runMetricsNightly(now);
    return { status: "succeeded", steps: [{ action: "metrics.compute", status: "ok", output: r }] };
  },
});

defineRule({
  key: "autopilot.level_suggestions", title: "Предложить повысить уровень процесса", business: null, defaultLevel: 3, maxLevel: 3,
  defaultParams: { ...SUGGEST_DEFAULTS },
  sweep: async ({ now }) => (hourRiga(now) >= 6 ? [{ key: `daily:${dayRiga(now)}` }] : []),
  runHit: async ({ cfg, now }) => {
    if (cfg.level < 3) return { status: "skipped", reason: "Режим ниже «Спросить меня»: предложения не готовятся" };
    const p = cfg.params as Partial<typeof SUGGEST_DEFAULTS>;
    const r = await requestLevelSuggestions(now, { minDecisions: Number(p.minDecisions) || SUGGEST_DEFAULTS.minDecisions, share: Number(p.share) || SUGGEST_DEFAULTS.share, days: Number(p.days) || SUGGEST_DEFAULTS.days });
    return r.suggested.length ? { status: "succeeded", steps: [{ action: "approval.request", status: "ok", output: r }] } : { status: "skipped", reason: "Нет процессов, готовых к повышению" };
  },
});

/** «Принять» предложение: уровень процесса меняется именно тут и только после решения владельца. */
defineConsumer({
  key: "autopilot.level_suggestion_apply", on: ["approval.decided"],
  run: async (ev) => {
    const p = ev.payload as { kind?: string; decision?: string };
    if (p.kind !== "rule.level_change" || p.decision !== "approve" || !ev.entityId) return;
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, ev.entityId));
    const pl = (a?.editedPayload ?? a?.payload ?? {}) as { ruleKey?: string; toLevel?: number };
    if (!a || !pl.ruleKey || typeof pl.toLevel !== "number") return;
    await updateRule(pl.ruleKey, { level: pl.toLevel }, a.decidedBy);
  },
});
