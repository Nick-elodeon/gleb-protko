/**
 * Processes of the lab for the engine (SPEC §4.7). Rules that act on a clock are sweeps; the rest (26 hypotheses from an idea,
 * 27 design a test, 28 launch, 31 conclusion) run on a person's button through `runLabAgent` / `requestMove` and need no clock.
 *   29 lab.measure — every morning (06:00 Riga) the days that ended are pulled from metric_daily; a missing day becomes a task «Внести числа».
 *   30 lab.report  — the term is over → the move «Итог» is asked (an approval when nobody with authority is there), a code report is drafted.
 */
import { and, eq, lte } from "drizzle-orm";
import { db, schema } from "../db";
import { withTx } from "../mutate";
import { defineRule } from "../engine/registry";
import { createTaskOnce } from "../crm/tasks";
import { addRigaDays } from "../time";
import { labCode } from "./types";
import { stepAssignee } from "./core";
import { syncAuto } from "./measure";
import { requestMove } from "./flow";

const hourRiga = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", hourCycle: "h23" }).format(d));
const dayRiga = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);
const L = schema.labItems;

defineRule({
  key: "lab.measure", title: "Лаборатория: числа за вчера", business: null, defaultLevel: 4, maxLevel: 4,
  sweep: async ({ now }) => {
    if (hourRiga(now) < 6) return [];
    const rows = await db().select({ id: L.id }).from(L).where(and(eq(L.kind, "experiment"), eq(L.step, "running")));
    return rows.map((r) => ({ key: `${r.id}:${dayRiga(now)}`, entity: { type: "lab_item", id: r.id } }));
  },
  runHit: async ({ now }, hit) => {
    const id = hit.entity!.id;
    const r = await syncAuto(id, now);
    if (!r.missing.length) return { status: "succeeded", entity: hit.entity, steps: [{ action: "sync", status: "ok", output: r }] };
    const [item] = await db().select().from(L).where(eq(L.id, id));
    const to = await stepAssignee(item);
    await withTx((tx) => createTaskOnce(tx, {
      title: `Внести числа: ${labCode(item.number)} «${item.title}»`, assigneeId: to, business: item.business, subjectType: "lab_item", subjectId: id,
      dueAt: addRigaDays(now, 1), refKey: `lab:${id}:numbers:${dayRiga(now)}`, description: `Нет чисел за: ${r.missing.join(", ")}. Внесите их на вкладке «Данные».`, labels: ["lab"],
    }));
    return { status: "succeeded", entity: hit.entity, steps: [{ action: "sync", status: "ok", output: r }, { action: "task", status: "ok" }] };
  },
});

defineRule({
  key: "lab.report", title: "Лаборатория: срок теста вышел", business: null, defaultLevel: 4, maxLevel: 4,
  sweep: async ({ now }) => {
    const rows = await db().select({ id: L.id }).from(L).where(and(eq(L.kind, "experiment"), eq(L.step, "running"), lte(L.endsAt, now)));
    return rows.map((r) => ({ key: `${r.id}:end`, entity: { type: "lab_item", id: r.id } }));
  },
  runHit: async ({ now }, hit) => {
    const res = await requestMove(null, hit.entity!.id, "result", { now });
    return { status: "succeeded", entity: hit.entity, steps: [{ action: "move", status: "ok", output: { applied: res.applied } }] };
  },
});

/**
 * П7: итог пробы выбран (масштабировать / доработать / убрать), а решения в ленте нет — кладём `lab.decision` в общую ленту.
 * Владелец отвечает «Да»/«Нет» там, а не ищет карточку в лаборатории. Повторный проход обновляет то же решение.
 */
defineRule({
  key: "lab.decision_card", title: "Лаборатория: решение по пробе в ленту", business: null, defaultLevel: 4, maxLevel: 4,
  sweep: async () => {
    const rows = await db().select({ id: L.id, rid: schema.labReports.id }).from(L).innerJoin(schema.labReports, and(eq(schema.labReports.itemId, L.id), eq(schema.labReports.kind, "decision"), eq(schema.labReports.status, "draft")))
      .where(and(eq(L.kind, "experiment"), eq(L.step, "decision")));
    return rows.map((r) => ({ key: `${r.id}:${r.rid}`, entity: { type: "lab_item", id: r.id } }));
  },
  runHit: async ({ now }, hit) => {
    try {
      const res = await requestMove(null, hit.entity!.id, "closed", { now });
      return { status: "succeeded", entity: hit.entity, steps: [{ action: "move", status: "ok", output: { applied: res.applied, approvalId: "approvalId" in res ? res.approvalId : null } }] };
    } catch (e) {
      return { status: "succeeded", entity: hit.entity, steps: [{ action: "move", status: "skipped", output: { reason: e instanceof Error ? e.message : String(e) } }] };
    }
  },
});
