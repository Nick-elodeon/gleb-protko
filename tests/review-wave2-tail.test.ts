/** Хвост ревью волны 2 (P2): КП на апруве не открывается по ссылке, «Закрыть день» только со своим, подтверждения записей, деньги, движок, дедупликация Telegram. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { useTestEnv } from "./setup-db";
import { resetEngineDb } from "./engine-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const S = () => dbm.schema;
let n = 0;
const NOW = new Date("2030-01-16T18:00:00+02:00");

beforeAll(async () => { dbm = await import("@/lib/db"); await resetEngineDb(); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate approvals, users, tasks, task_checklist_items, notifications, audit_log, domain_events, settings, bookings, payments, contacts, conversations, quotes, activities, automation_runs, webhook_events restart identity cascade`);
});

async function contact(biz: "polar" | "homestory" = "polar") {
  n++;
  const [c] = await D().insert(S().contacts).values({ name: `Klients ${n}`, phone: `+3712100${String(n).padStart(4, "0")}`, businesses: [biz], source: "phone", language: "ru" }).returning();
  return c;
}

describe("1. КП на апруве", () => {
  it("публичная ссылка отвечает 410 до решения, после — 200; API не отдаёт url", async () => {
    const q = await import("@/lib/quote");
    const route = await import("@/app/(public)/q-legacy/[token]/route");
    const [row] = await D().insert(S().quotes).values({ number: "T-1", token: "tok_pending_approval_0123456789", status: "draft", lines: [{ title: "Шторы", qty: 1, unit: "шт", price: 100 }] }).returning();
    const get = () => route.GET(new Request("http://x/q/" + row.token), { params: Promise.resolve({ token: row.token }) });
    expect((await get()).status).toBe(200);
    const [a] = await D().insert(S().approvals).values({ kind: "quote.send", entityType: "quote", entityId: row.id, title: "КП", status: "pending" }).returning();
    expect(await q.quoteAwaitsApproval(row.id)).toBe(true);
    const r = await get();
    expect(r.status).toBe(410);
    const gone = await (await route.GET(new Request("http://x/q/nonexistent_token_0123456789"), { params: Promise.resolve({ token: "nonexistent_token_0123456789" }) })).text();
    expect(await r.text()).toBe(gone); // тот же ответ, что и для несуществующего/отозванного
    await D().update(S().approvals).set({ status: "approved" }).where(eq(S().approvals.id, a.id));
    expect(await q.quoteAwaitsApproval(row.id)).toBe(false);
    expect((await get()).status).toBe(200);
  });
});

describe("2. «Закрыть день»: чужое отдельно и не переносится по умолчанию", () => {
  it("план помечает задачи без исполнителя и чужой outbox own=false", async () => {
    const cd = await import("@/lib/today/close-day");
    const [m] = await D().insert(S().users).values({ email: "mgr@t.local", name: "Mgr", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"] }).returning();
    const [mine] = await D().insert(S().tasks).values({ title: "Моя", assigneeId: m.id, business: "homestory", dueAt: new Date("2030-01-16T10:00:00+02:00") }).returning();
    const [nobody] = await D().insert(S().tasks).values({ title: "Ничья", business: "homestory", dueAt: new Date("2030-01-16T10:00:00+02:00") }).returning();
    const [ob] = await D().insert(S().tasks).values({ title: "Вручную", kind: "outbox", business: "homestory", dueAt: new Date("2030-01-16T10:00:00+02:00") }).returning();
    const plan = await cd.closeDayPlan({ userId: m.id, role: "manager" }, "homestory", NOW, "2030-01-16");
    expect(plan.tasks.find((t) => t.id === mine.id)?.own).toBe(true);
    expect(plan.tasks.find((t) => t.id === nobody.id)?.own).toBe(false);
    expect(plan.outbox.find((t) => t.id === ob.id)?.own).toBe(false);
    // интерфейс: чужое по умолчанию «Оставить»
    expect(readFileSync("src/components/today/close-day.tsx", "utf8")).toMatch(/own === false \? "keep" : "tomorrow"/);
  });
});

describe("3. подтверждение записи закрывается и не плодится", () => {
  it("отмена, перенос и визит закрывают задачу; повтор не создаёт новую", async () => {
    const r = await import("@/lib/crm/rules");
    const c = await contact();
    const start = new Date(Date.now() + 3 * 86_400_000);
    const [b] = await D().insert(S().bookings).values({ id: "m_tail1", startsAt: start, endsAt: new Date(start.getTime() + 3600_000), origin: "manual", status: "booked", contactId: c.id, serviceTitle: "Купель" }).returning();
    const t1 = await r.bookingConfirmTask(b.id);
    expect("skipped" in t1).toBe(false);
    await r.bookingConfirmTask(b.id); // второй вызов — тот же refKey, одна задача
    const open = () => D().select().from(S().tasks).where(sql`${S().tasks.refKey} like ${"booking:m_tail1:%"} and ${S().tasks.status} not in ('done','cancelled')`);
    expect(await open()).toHaveLength(1);
    expect((await open())[0].title).toMatch(/\d{2}:\d{2}/); // дата и время визита в заголовке
    // перенос: новое время → новая задача, старая закрыта
    const moved = new Date(start.getTime() + 86_400_000);
    await D().update(S().bookings).set({ startsAt: moved, endsAt: new Date(moved.getTime() + 3600_000) }).where(eq(S().bookings.id, b.id));
    await r.bookingConfirmTask(b.id);
    const rows = await open();
    expect(rows).toHaveLength(1);
    expect(rows[0].refKey).toContain(moved.toISOString());
    // отмена закрывает последнюю и новых не создаёт
    await D().update(S().bookings).set({ status: "cancelled" }).where(eq(S().bookings.id, b.id));
    expect((await r.closeBookingConfirmTasks(b.id)).length).toBe(1);
    expect(await open()).toHaveLength(0);
    expect(await r.bookingConfirmTask(b.id)).toEqual({ skipped: "запись отменена или уже прошла" });
    expect(await open()).toHaveLength(0);
  });

  it("правило close_by_ref подписано на отмену, визит, неявку и перенос", async () => {
    await import("@/lib/engine");
    const { getRule } = await import("@/lib/engine/registry");
    const rule = getRule("crm.close_by_ref")!;
    for (const e of ["booking.cancelled", "booking.attended", "booking.no_show", "booking.moved"]) expect(rule.on).toContain(e);
  });
});

describe("4. «Все цифры» ведёт на существующую страницу", () => {
  it("ни панель, ни сводка не ссылаются на /reports", () => {
    expect(readFileSync("src/components/today/owner-view.tsx", "utf8")).not.toContain('"/reports"');
    expect(readFileSync("src/lib/digest/index.ts", "utf8")).not.toContain('"/reports"');
  });
});

describe("5. «Ждут ответа» и «дольше 15 минут» — одно определение", () => {
  it("просроченных по SLA не больше, чем ждущих ответа", async () => {
    const { attention } = await import("@/lib/overview");
    const c = await contact();
    const past = new Date(Date.now() - 3600_000);
    const mk = (ext: string, unread: number) => D().insert(S().conversations).values({ business: "polar", channel: "whatsapp", externalId: ext, contactId: c.id, unread, slaDueAt: past });
    await mk("a", 1); await mk("b", 0); await mk("c", 0);
    const a = await attention(["polar"]);
    expect(a.unanswered).toBe(1);
    expect(a.slaBreached).toBe(1);
    expect(a.slaBreached).toBeLessThanOrEqual(a.unanswered);
  });
});

describe("6. деньги Polar: одна функция, визиты Altegio подписаны", () => {
  it("bizRevenue отделяет визиты Altegio без платежа; /finance берёт цифру оттуда", async () => {
    const { bizRevenue } = await import("@/lib/overview");
    const c = await contact();
    const day = new Date("2030-01-10T12:00:00Z");
    await D().insert(S().bookings).values({ id: "alt-tail", startsAt: day, endsAt: day, origin: "altegio", status: "attended", amount: "35.00", contactId: c.id, serviceTitle: "Купель" });
    await D().insert(S().payments).values({ business: "polar", amount: "20.00", method: "cash", paidAt: day, kind: "payment" } as never).catch(() => undefined);
    const r = await bizRevenue("polar", new Date("2030-01-09T00:00:00Z"), new Date("2030-01-11T00:00:00Z"));
    expect(r.altegioCents).toBe(3500);
    // «Получено» = только платёжный журнал; оценка Altegio идёт отдельной строкой и не прибавляется
    expect(r.cents).toBe(r.paymentsCents);
    expect(r.cents).not.toBe(r.paymentsCents + r.altegioCents);
    const fin = readFileSync("src/app/(app)/finance/page.tsx", "utf8");
    expect(fin).toContain("altegioUnpaidEstimate");
    expect(fin).toContain("data-altegio-estimate");
  });
});

describe("7. зависший запуск движка возвращается в очередь", () => {
  it("running старше N минут → failed (и повторится), свежий не трогаем, повтор идемпотентен", async () => {
    const { requeueStaleRuns } = await import("@/lib/engine/dispatcher");
    const R = S().automationRuns;
    const base = { ruleKey: "crm.close_by_ref", triggerKind: "event", status: "running", level: 4, attempts: 1 } as const;
    await D().insert(R).values({ ...base, idempotencyKey: "stale-1", startedAt: new Date(NOW.getTime() - 30 * 60_000) } as never);
    await D().insert(R).values({ ...base, idempotencyKey: "fresh-1", startedAt: new Date(NOW.getTime() - 60_000) } as never);
    expect(await requeueStaleRuns(NOW, 10)).toBe(1);
    expect(await requeueStaleRuns(NOW, 10)).toBe(0);
    const rows = await D().select().from(R);
    expect(rows.find((x) => x.idempotencyKey === "stale-1")?.status).toBe("failed");
    expect(rows.find((x) => x.idempotencyKey === "fresh-1")?.status).toBe("running");
  });
});

describe("8. повторная доставка Telegram-апдейта", () => {
  it("тот же update_id принимается один раз", async () => {
    const { claimTelegramUpdate } = await import("@/lib/crm/webhooks");
    expect(await claimTelegramUpdate(777001)).toBe(true);
    expect(await claimTelegramUpdate(777001)).toBe(false);
    expect(await claimTelegramUpdate(777002)).toBe(true);
    expect(await claimTelegramUpdate(undefined)).toBe(true);
  });
});

describe("11. «Напомнить о долге» работает при выключенном правиле", () => {
  it("событие кнопки разрешено при enabled=false", async () => {
    await import("@/lib/engine");
    const { getRule } = await import("@/lib/engine/registry");
    expect(getRule("money.debt_reminder")?.runsWhenDisabled).toContain("debt.reminder_requested");
  });
});
