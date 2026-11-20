/**
 * S4 (03-spec §8): «Отменить» уровня 4 реально работает. Автосообщение ставится в очередь (`tasks.send_after`), до конца окна
 * «Отменить» оставляет текст в «Отправить вручную» и ничего не уходит; после окна кнопки нет, а очередь отправляет.
 * Канал в тестах «подключён» через переменные окружения, сама отправка подменена (сеть не трогаем).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const sent: { conv: string; text: string }[] = [];
vi.mock("@/lib/crm/service", async (orig) => {
  const real = await orig<typeof import("@/lib/crm/service")>();
  return {
    ...real,
    sendMessage: vi.fn(async (conv: string, text: string) => { sent.push({ conv, text }); return { message: { delivery: "sent" } }; }),
    ensureConversation: vi.fn(async () => ({ id: "conv-1", channel: "whatsapp" })),
    preferredConversation: vi.fn(async () => null),
  };
});

let dbm: typeof import("@/lib/db");
let act: typeof import("@/lib/engine/actions");
let loop: typeof import("@/lib/ai/loop");
let envm: typeof import("@/lib/env");
let contactId = "";
const D = () => dbm.db();
const S = () => dbm.schema;
const T10 = fromZonedTime("2026-11-20T10:00:00", "Europe/Riga");
const min = (d: Date, n: number) => new Date(d.getTime() + n * 60_000);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  act = await import("@/lib/engine/actions");
  loop = await import("@/lib/ai/loop");
  envm = await import("@/lib/env");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  process.env.WHATSAPP_TOKEN = "t"; process.env.WHATSAPP_PHONE_ID_HOMESTORY = "1";
  envm.resetEnvCache();
  sent.length = 0;
  await D().execute(sql`truncate tasks, contacts, conversations, messages, automation_runs, ai_proposals, settings, webhook_events restart identity cascade`);
  const [c] = await D().insert(S().contacts).values({ name: "Анна", phone: "+37120000000", language: "lv" } as never).returning();
  contactId = c.id;
});

async function task(ref: string) {
  const [t] = await D().insert(S().tasks).values({ title: "Сообщение о новом этапе", kind: "outbox", business: "homestory", contactId, draft: "Ваш заказ готов", channel: "whatsapp", refKey: ref }).returning();
  return t;
}

describe("undo window (S4)", () => {
  it("level 4 queues the message; «Отменить» in the window → nothing goes out, the text stays manual", async () => {
    const t = await task("rule:hs.stage:1");
    const r = await act.sendDraftTask(t, "homestory", T10);
    expect(r).toMatchObject({ sent: true, scheduled: true });
    expect(r.undoUntil!.getTime()).toBe(min(T10, 5).getTime());
    expect(sent).toHaveLength(0);
    expect((await act.deliverDueScheduled(min(T10, 2))).sent).toBe(0);
    expect(await act.cancelScheduledSend(t.id, null, min(T10, 3))).toBe(true);
    expect((await act.deliverDueScheduled(min(T10, 10))).sent).toBe(0);
    expect(sent).toHaveLength(0);
    const [after] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(after).toMatchObject({ sendAfter: null, done: false });
  });

  it("after the window there is no «Отменить»: the queue sends and closes the task", async () => {
    const t = await task("rule:hs.stage:2");
    await act.sendDraftTask(t, "homestory", T10);
    expect((await act.deliverDueScheduled(min(T10, 6))).sent).toBe(1);
    expect(sent).toEqual([{ conv: "conv-1", text: "Ваш заказ готов" }]);
    expect(await act.cancelScheduledSend(t.id, null, min(T10, 7))).toBe(false);
    const [after] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(after.done).toBe(true);
  });

  it("evening: queued to the next morning window (09:00 + undo); not more than one auto message per client a day", async () => {
    const eve = fromZonedTime("2026-11-20T21:30:00", "Europe/Riga");
    const r = await act.sendDraftTask(await task("rule:hs.stage:3"), "homestory", eve);
    expect(r.undoUntil!.toISOString()).toBe(fromZonedTime("2026-11-21T09:05:00", "Europe/Riga").toISOString());
    const r2 = await act.sendDraftTask(await task("rule:hs.stage:4"), "homestory", eve);
    expect(r2).toMatchObject({ sent: false });
    expect(r2.reason).toMatch(/Отправить вручную/);
  });

  it("«Стоп всё» set during the window: nothing is sent, the text stays manual", async () => {
    const t = await task("rule:hs.stage:5");
    await act.sendDraftTask(t, "homestory", T10);
    await D().execute(sql`insert into settings (key, business, value) values ('stop.state', null, '{"active":true,"since":"x"}'::jsonb)`);
    expect((await act.deliverDueScheduled(min(T10, 6))).sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("AI proposal of level 4: cancelProposal works only inside its window", async () => {
    await loop.setFnLevel("post.carousel", "polar", 4, null);
    const r = await loop.proposeAction({ agentKey: "carousel_composer", fn: "post.carousel", business: "polar", payload: { title: "Собрать пост" }, dedupeKey: "pc:1", now: T10 });
    expect(r).toMatchObject({ status: "executing", autoExecute: true });
    expect(await loop.cancelProposal(r.proposal!.id, null, min(T10, 10))).toBe(false);
    const r2 = await loop.proposeAction({ agentKey: "carousel_composer", fn: "post.carousel", business: "polar", payload: {}, dedupeKey: "pc:2", now: T10 });
    expect(await loop.cancelProposal(r2.proposal!.id, null, min(T10, 1))).toBe(true);
  });
});

describe("пресеты автономии: поведение совпадает с текстом (находка 3)", () => {
  it("«Осторожно»: автосообщение клиенту (напоминание, анкета, продление) не уходит без «Да» — текст в «Отправить вручную»", async () => {
    await loop.setAutonomyLimits({ preset: "careful" });
    expect(await loop.checkAutonomy("message", { business: "homestory", now: T10 })).toMatchObject({ ok: false, code: "preset" });
    for (const ref of ["rule:polar.reminder:1", "rule:polar.survey:1", "rule:polar.renewal:1"]) {
      const r = await act.sendDraftTask(await task(ref), "homestory", T10);
      expect(r).toMatchObject({ sent: false });
      expect(r.reason).toMatch(/Осторожно.*Отправить вручную/);
    }
    expect((await act.deliverDueScheduled(min(T10, 30))).sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("«Осторожно», включённый пока сообщение ждало: не уходит", async () => {
    const t = await task("rule:hs.stage:20");
    await act.sendDraftTask(t, "homestory", T10);
    await loop.setAutonomyLimits({ preset: "careful" });
    expect((await act.deliverDueScheduled(min(T10, 6))).sent).toBe(0);
    expect(sent).toHaveLength(0);
    const [after] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(after).toMatchObject({ sendAfter: null, done: false });
  });

  it("таблица: что каждый пресет делает сам", async () => {
    const at = T10;
    const check = async (c: "message" | "post" | "ads" | "money") => (await loop.checkAutonomy(c, { now: at })).ok;
    await loop.setAutonomyLimits({ preset: "careful", posts: { perDay: 2, slotsFromApprovedPlan: true }, ads: { stepPct: 20, minHoursBetween: 72, cumulativePct30d: 30, autoPauseLosing: false, monthlyCapCents: 50_000 } });
    expect([await check("message"), await check("post"), await check("ads"), await check("money")]).toEqual([false, false, false, false]);
    await loop.setAutonomyLimits({ preset: "normal" });
    expect([await check("message"), await check("post"), await check("ads"), await check("money")]).toEqual([true, true, false, false]);
    await loop.setAutonomyLimits({ preset: "bold" });
    expect([await check("message"), await check("post"), await check("ads"), await check("money")]).toEqual([true, true, true, false]);
    // Тексты говорят то же самое
    const T = loop.PRESET_TEXT;
    expect(T.careful.does.join(" ")).toMatch(/Отправить вручную/);
    expect(T.careful.does[0]).not.toMatch(/записи|анкет|продлен/);
    expect(T.normal.does[0]).toMatch(/напоминания о записи/);
    expect(T.normal.does[1]).toMatch(/реклама/);
    expect(T.bold.tip).toMatch(/Деньги на рекламу.*только с вашим «Да»/);
  });
});

describe("journal: «Отменить» only while the window is open", () => {
  it("a run that queued a message shows undo; cancel clears the run's window", async () => {
    const t = await task("rule:hs.stage:9");
    await act.sendDraftTask(t, "homestory", new Date());
    const [run] = await D().insert(S().automationRuns).values({
      ruleKey: "hs.stage_message", triggerKind: "event", status: "succeeded", idempotencyKey: "r9", undoUntil: new Date(Date.now() + 4 * 60_000),
      steps: [{ action: "message.draft", status: "ok", output: { taskId: t.id }, at: new Date().toISOString() }],
    }).returning();
    const { fromRun } = await import("@/lib/autopilot/journal-union");
    expect(fromRun(run)).toMatchObject({ exec: { state: "undo_window" }, undo: { runId: run.id } });
    expect(fromRun(run, new Date(Date.now() + 10 * 60_000))!.undo).toBeNull();
    expect(await act.cancelScheduledSend(t.id, null)).toBe(true);
    const [after] = await D().select().from(S().automationRuns).where(eq(S().automationRuns.id, run.id));
    expect(after.undoUntil).toBeNull();
    expect(fromRun(after)!.undo).toBeNull();
  });
});
