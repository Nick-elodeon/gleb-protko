import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { effectiveLevel, consequence, LEVEL_WORD, MAIN_LEVELS, OTHER_LEVELS } from "@/lib/autopilot/levels";
import { CATALOG } from "@/lib/autopilot/catalog";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let reg: typeof import("@/lib/autopilot/registry");
let pz: typeof import("@/lib/autopilot/pause");
let jr: typeof import("@/lib/autopilot/journal");
let pv: typeof import("@/lib/autopilot/preview");
let st: typeof import("@/lib/settings");
const D = () => dbm.db();
const S = () => dbm.schema;
const NOW = new Date("2030-01-16T12:00:00+02:00");

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  reg = await import("@/lib/autopilot/registry"); pz = await import("@/lib/autopilot/pause"); jr = await import("@/lib/autopilot/journal");
  pv = await import("@/lib/autopilot/preview"); st = await import("@/lib/settings");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  st.clearSettingsCache();
  await D().execute(sql`truncate settings, automation_rules, automation_runs, tasks, contacts, orders, bookings, passes, audit_log, users, automations restart identity cascade`);
  delete process.env.WHATSAPP_TOKEN;
});

describe("LevelSwitch: слова и эффективный уровень", () => {
  it("три основных режима и два под раскрытием, цифр в словах нет", () => {
    expect(MAIN_LEVELS.map((l) => LEVEL_WORD[l])).toEqual(["Сам", "Спросить меня", "Подготовить по кнопке"]);
    expect(OTHER_LEVELS.map((l) => LEVEL_WORD[l])).toEqual(["Только напомнить", "Вручную"]);
    for (const w of Object.values(LEVEL_WORD)) expect(w).not.toMatch(/\d/);
  });

  it("эффективный уровень и причина: потолок, нет канала, пауза, выключен, нет ИИ", () => {
    const base = { configured: 3 as const, maxLevel: 4 as const, enabled: true };
    expect(effectiveLevel(base)).toMatchObject({ level: 3, reason: null, manualSend: false });
    expect(effectiveLevel({ ...base, configured: 4, maxLevel: 3 }).level).toBe(3);
    const noChannel = effectiveLevel({ ...base, channelMissing: { channel: "whatsapp", label: "WhatsApp" } });
    expect(noChannel).toMatchObject({ level: 3, manualSend: true });
    expect(noChannel.reason).toContain("WhatsApp не подключён");
    expect(noChannel.action?.href).toBe("/settings#integrations");
    expect(effectiveLevel({ ...base, paused: { until: "2030-02-01" } }).reason).toContain("до 01.02.2030");
    expect(effectiveLevel({ ...base, enabled: false })).toMatchObject({ level: 0, reason: "Процесс выключен" });
    expect(effectiveLevel({ ...base, aiMissing: true }).level).toBe(2);
    // низкий выбранный уровень не трогаем причинами про отправку
    expect(effectiveLevel({ ...base, configured: 1, channelMissing: { channel: "whatsapp", label: "WhatsApp" } }).reason).toBeNull();
  });

  it("«Что будет» для каждого режима", () => {
    const p = { when: "За 24 ч до записи", does: "напоминает клиенту о визите" };
    expect(consequence(4, p)).toContain("без вашего участия");
    expect(consequence(3, p)).toContain("«Решения»");
    expect(consequence(2, p)).toContain("«Подготовить»");
    expect(consequence(0, p)).toContain("не работает");
    expect(consequence(4, { ...p, manualSend: true })).toContain("«Отправить вручную»");
  });

  it("каталог: ключи уникальны, уровень по умолчанию не выше потолка, ~25 процессов", () => {
    expect(new Set(CATALOG.map((c) => c.key)).size).toBe(CATALOG.length);
    for (const c of CATALOG) expect(c.defaultLevel, c.key).toBeLessThanOrEqual(c.maxLevel);
    expect(CATALOG.length).toBeGreaterThanOrEqual(24);
  });
});

describe("реестр процессов", () => {
  it("без WhatsApp процесс с отправкой работает «вручную» и говорит почему", async () => {
    const list = await reg.listProcesses(NOW);
    const p = list.find((x) => x.key === "polar.reminder_24h")!;
    expect(p.level).toBe(3);
    expect(p.effective.manualSend).toBe(true);
    expect(p.effective.reason).toContain("WhatsApp");
    expect(list.find((x) => x.key === "owner.digest_daily")!.effective.reason).toBeNull();
  });

  it("уровень выше потолка не принимается; допустимый — сохраняется, пишется в аудит", async () => {
    const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
    await expect(reg.setProcessLevel("money.debt_reminder", 4, { id: u.id })).rejects.toThrow(/закрыт/);
    const v = await reg.setProcessLevel("polar.reminder_24h", 4, { id: u.id });
    expect(v.level).toBe(4);
    expect((await reg.listProcesses(NOW)).find((x) => x.key === "polar.reminder_24h")!.level).toBe(4);
    const a = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, "polar.reminder_24h"));
    expect(a[0].changes).toEqual({ level: [3, 4] });
    await expect(reg.setProcessLevel("polar.reminder_24h", 7, { id: u.id })).rejects.toThrow(/Неизвестный/);
    expect(v.locked).toEqual([]);
    expect((await reg.getProcess("money.debt_reminder"))!.locked).toEqual([4]);
  });

  it("выключатель процесса меняет enabled и отражается в реестре", async () => {
    await reg.setProcessEnabled("polar.winback", false, { id: null });
    const p = (await reg.listProcesses(NOW)).find((x) => x.key === "polar.winback")!;
    expect(p.enabled).toBe(false);
    expect(p.effective.level).toBe(0);
  });
});

describe("пауза всех исходящих", () => {
  it("включается до даты, истекает сама, снимается, пишет аудит; процессы с отправкой показывают причину", async () => {
    expect(await pz.isOutboundPaused(NOW)).toBe(false);
    await expect(pz.setPause({ until: "2020-01-01" }, { id: null }, NOW)).rejects.toThrow(/прошла/);
    await pz.setPause({ until: "2030-01-20" }, { id: null }, NOW);
    expect(await pz.isOutboundPaused(NOW)).toBe(true);
    expect(await pz.isOutboundPaused(new Date("2030-01-20T10:00:00+02:00"))).toBe(true);
    expect(await pz.isOutboundPaused(new Date("2030-01-21T10:00:00+02:00"))).toBe(false);
    const p = (await reg.listProcesses(NOW)).find((x) => x.key === "polar.reminder_24h")!;
    expect(p.effective.reason).toContain("Пауза всех исходящих до 20.01.2030");
    await pz.clearPause({ id: null });
    expect(await pz.isOutboundPaused(NOW)).toBe(false);
    expect((await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, "pause"))).length).toBe(2);
    await pz.setPause({ until: null }, { id: null }, NOW);
    expect((await pz.getPause(new Date("2031-01-01")))?.until).toBeNull();
  });
});

describe("предпросмотр текста на реальном клиенте", () => {
  it("подставляет имя, номер и сумму; латышский текст для латышского клиента; нет перевода — предупреждение", async () => {
    const [c] = await D().insert(S().contacts).values({ name: "Jānis Bērziņš", phone: "+37120000001", language: "lv", businesses: ["homestory"] }).returning();
    await D().insert(S().orders).values({ number: 1041, kind: "sewing", contactId: c.id, total: "500.00", paid: "100.00" });
    const lv = await pv.previewOn("money.debt_reminder", c.id);
    expect(lv.lang).toBe("lv");
    expect(lv.text).toContain("Jānis");
    expect(lv.text).toContain("1041");
    expect(lv.text).toContain("400");
    expect(lv.missing).toEqual([]);
    const ru = await pv.previewOn("money.debt_reminder", c.id, "ru");
    expect(ru.text).toContain("напоминаем об остатке");
    // у напоминания о визите нет латышского перевода: честно скажем, что уйдёт русский
    await D().insert(S().automations).values({ business: "polar", key: "reminder_24h", name: "x", trigger: "booking_before", param: "24", channel: "whatsapp", text: "{имя}, ждём {дата}. Ссылка {ссылка}" });
    const p = await pv.previewOn("polar.reminder_24h", c.id);
    expect(p.fallbackToRu).toBe(true);
    expect(p.missing).toContain("дата");
  });

  it("сохраняет русский текст там, где он живёт сейчас", async () => {
    await pv.saveTextRu("money.debt_reminder", "{имя}, долг {сумма}.");
    st.clearSettingsCache();
    expect((await pv.textsOf("money.debt_reminder")).ru).toBe("{имя}, долг {сумма}.");
    await expect(pv.saveTextRu("owner.digest_daily", "x")).rejects.toThrow(/нет редактируемого/);
    await expect(pv.saveTextRu("money.debt_reminder", "  ")).rejects.toThrow();
  });
});

describe("журнал и шапка", () => {
  it("журнал: запуски движка + задачи старых правил; сбои выделены; фильтры", async () => {
    const r = S().automationRuns;
    await D().insert(r).values([
      { ruleKey: "polar.reminder_24h", triggerKind: "sweep", status: "succeeded", effectiveLevel: 4, idempotencyKey: "a1", startedAt: NOW, savedMin: 2, entityType: "booking", entityId: "m_1" },
      { ruleKey: "money.debt_reminder", triggerKind: "event", status: "failed", error: "нет телефона клиента", idempotencyKey: "a2", startedAt: NOW, entityType: "order", entityId: "o1" },
      { ruleKey: "polar.winback", triggerKind: "sweep", status: "waiting", idempotencyKey: "a3", startedAt: NOW },
    ]);
    await D().insert(S().tasks).values({ title: "Написать", refKey: "rule:no_show:b1", draft: "t", kind: "outbox", createdAt: NOW });
    const all = await jr.journal({ from: new Date("2030-01-16T00:00:00+02:00"), to: new Date("2030-01-17T00:00:00+02:00") });
    expect(all).toHaveLength(4);
    expect(all.find((x) => x.legacy)!.title).toBe("Неявка: написать клиенту");
    expect((await jr.journal({ status: "failed" })).map((x) => x.reason)).toEqual(["нет телефона клиента"]);
    expect((await jr.journal({ rule: "polar.no_show" }))).toHaveLength(1);
    const s = await jr.summary(NOW);
    expect(s).toMatchObject({ auto: 2, waiting: 1, failed: 1 });
    expect(s.savedMin).toBe(2);
    expect(jr.formatSaved(190)).toBe("3 ч 10 мин");
  });
});
