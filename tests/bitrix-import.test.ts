/**
 * Перенос из Bitrix24 (0028): приёмник postMessage (только origin портала HomeStory), импорт фикстуры в формате REST, повторный импорт
 * без дублей, склейка контактов, заявка со сделкой — одна сделка (в обоих порядках), никаких уведомлений / событий / конверсий / ИИ /
 * напоминаний на импорт, чувствительное только шифротекстом и не в ИИ, API только владельцу.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import * as F from "./fixtures/bitrix/portal";

useTestEnv();
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue, boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));

import { BITRIX_ORIGIN, isBitrixOrigin, parseBitrixMessage, chunkItems, ackOf, BITRIX_KINDS } from "@/lib/import/bitrix/protocol";
import { toE164, toCents, htmlToText, bbToText, isSensitiveLabel, isSensitiveValue, fieldDef } from "@/lib/import/bitrix/normalize";

let dbm: typeof import("@/lib/db");
let imp: typeof import("@/lib/import/bitrix/importer");
let crypto: typeof import("@/lib/crypto");
const S = () => dbm.schema;
const db = () => dbm.db();
const count = async (table: string, where = "true") => Number(((await db().execute(sql.raw(`select count(*)::int as n from ${table} where ${where}`))) as unknown as { n: number }[])[0].n);
type Kind = (typeof BITRIX_KINDS)[number];

async function runAll(order: readonly (readonly [string, readonly unknown[]])[] = F.ORDER) {
  const out: Record<string, Awaited<ReturnType<typeof imp.importBitrixBatch>>> = {};
  for (const [kind, items] of order) out[kind] = await imp.importBitrixBatch(kind as Kind, structuredClone(items) as Record<string, unknown>[]);
  return out;
}
const dealByExt = async (ext: string) => (await db().select().from(S().deals).where(eq(S().deals.externalId, ext)))[0];

let ownerId = "";
let mariaId = "";
async function seedPanel() {
  await resetDb();
  const [o] = await db().insert(S().users).values({ email: "owner@homestory.test", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o.id;
  const [m] = await db().insert(S().contacts).values({ name: "Мария (панель)", email: "maria@example.test", businesses: ["polar"] }).returning();
  mariaId = m.id;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  imp = await import("@/lib/import/bitrix/importer");
  crypto = await import("@/lib/crypto");
});
afterAll(async () => { await dbm.closeDb(); });

// ------------------------------------------------------------------ приёмник

describe("приёмник postMessage", () => {
  it("принимает только origin портала HomeStory (строгое равенство)", () => {
    expect(isBitrixOrigin(BITRIX_ORIGIN)).toBe(true);
    for (const bad of ["https://homestory.bitrix24.ru/", "http://homestory.bitrix24.ru", "https://homestory.bitrix24.ru.evil.com", "https://evil.bitrix24.ru",
      "https://homestory.bitrix24.ru:8443", "https://HOMESTORY.bitrix24.ru", "https://xhomestory.bitrix24.ru", "null", "", null, undefined, "https://gleb-protko.lv"]) {
      expect(isBitrixOrigin(bad), String(bad)).toBe(false);
    }
  });
  it("разбирает только сообщения нашей формы", () => {
    expect(parseBitrixMessage({ type: "gp-bitrix", kind: "deals", batch: 0, total: 5463, items: [{ ID: "1" }] })).toEqual({ type: "gp-bitrix", kind: "deals", batch: 0, total: 5463, items: [{ ID: "1" }] });
    expect(parseBitrixMessage({ type: "gp-bitrix-done" })).toEqual({ type: "gp-bitrix-done" });
    for (const bad of [null, "x", { type: "gp-bitrix", kind: "orders", batch: 0, items: [] }, { type: "gp-bitrix", kind: "deals", batch: -1, items: [] }, { type: "gp-bitrix", kind: "deals", batch: 1.5, items: [] },
      { type: "gp-bitrix", kind: "deals", batch: 0, items: {} }, { type: "gp-bitrix", kind: "deals", batch: 0, total: "9", items: [] }, { type: "other" }]) {
      expect(parseBitrixMessage(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(ackOf("deals", 3, { ok: true, saved: 50, failed: 0 })).toEqual({ type: "gp-bitrix-ack", kind: "deals", batch: 3, ok: true, saved: 50, failed: 0 });
  });
  it("режет пачку на части под лимит тела", () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ ID: String(i), BIG: "x".repeat(1000) }));
    const parts = chunkItems(items, 3000);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.flat()).toEqual(items);
  });
});

describe("преобразования", () => {
  it("телефоны в E.164 (Латвия по умолчанию), деньги в центах, письма без HTML", () => {
    expect(toE164("+371 2000 0001")).toBe("+37120000001");
    expect(toE164("26 111 222")).toBe("+37126111222");
    expect(toE164("0037126111222")).toBe("+37126111222");
    expect(toE164("371 26111222")).toBe("+37126111222");
    expect(toE164("+7 (912) 345-67-89")).toBe("+79123456789");
    expect(toE164("12")).toBeNull();
    expect(toCents("1250.50")).toBe(125050);
    expect(toCents("500|EUR")).toBe(50000);
    expect(toCents("0.1")).toBe(10);
    expect(toCents("19.999")).toBe(2000);
    expect(htmlToText(F.activities[1].DESCRIPTION)).toBe("Добрый день, Ильзе!\nРасчёт во вложении.\n\n--\nHomeStory");
    expect(bbToText("[b]Замер[/b] согласован")).toBe("Замер согласован");
  });
  it("чувствительное по подписи и по значению; служебное по подписи", () => {
    expect(isSensitiveLabel("Персональный код *паспортные данные")).toBe(true);
    expect(isSensitiveLabel("Номер счёта")).toBe(true);
    expect(isSensitiveLabel("Personas kods")).toBe(true);
    expect(isSensitiveLabel("Счёт на оплату отправлен")).toBe(false);
    expect(isSensitiveValue("код 040390-12345")).toBe(true);
    expect(isSensitiveValue(F.IBAN)).toBe(true);
    expect(isSensitiveValue("+37120000001")).toBe(false);
    expect(fieldDef("UF_CRM_1", { formLabel: "Тест123" }).service).toBe(true);
    expect(fieldDef("UF_CRM_1", { formLabel: "Ткань" }).service).toBe(false);
  });
});

// ------------------------------------------------------------------ импорт

describe("импорт фикстуры", () => {
  beforeAll(async () => { await seedPanel(); });

  it("переносит всё без ошибок", async () => {
    const r = await runAll();
    for (const [k, v] of Object.entries(r)) expect(v.failed, `${k}: ${JSON.stringify(v.errors)}`).toBe(0);
  });

  it("воронки и этапы с названиями из Bitrix; сделка в своей воронке и этапе; суммы в центах", async () => {
    const pipes = await db().select().from(S().pipelines).where(eq(S().pipelines.source, "bitrix"));
    expect(pipes.map((p) => [p.key, p.name]).sort()).toEqual([["bx0", "Шторы на заказ"], ["bx2", "Химчистка штор"], ["leads", "Лиды"]]);
    const d101 = await dealByExt("deal:101");
    expect(d101.stage).toBe("bx0:EXECUTING");
    expect(d101.pipelineId).toBe(pipes.find((p) => p.key === "bx0")!.id);
    const [st] = await db().select().from(S().pipelineStages).where(and(eq(S().pipelineStages.pipelineId, d101.pipelineId!), eq(S().pipelineStages.key, "EXECUTING")));
    expect(st.name).toBe("Замеры");
    expect(d101.value).toBe("1250.50");
    expect(d101.currency).toBe("EUR");
    expect(d101.status).toBe("open");
    expect(d101.sourceDetail).toBe("Рекомендация дизайнера Ильзе");
    expect(d101.campaign).toBe("shtory_riga");
    const d102 = await dealByExt("deal:102");
    expect(d102.stage).toBe("bx2:C2_WON");
    expect(d102.status).toBe("won");
    const stages = await db().select().from(S().pipelineStages).where(eq(S().pipelineStages.pipelineId, d102.pipelineId!));
    expect(stages.find((s) => s.key === "C2_WON")!.semantics).toBe("won");
    expect(stages.find((s) => s.key === "C2_LOSE")!.semantics).toBe("lost");
    expect(await count("deal_stage_history", `deal_id = '${d101.id}'`)).toBeGreaterThanOrEqual(1);
  });

  it("свои поля: понятные подписи, список и деньги разобраны, файл — ссылкой, служебное помечено, пустое не хранится", async () => {
    const d = await dealByExt("deal:101");
    const c = d.custom;
    expect(c.UF_CRM_1690000002).toMatchObject({ label: "Количество окон", value: 3 });
    expect(c.UF_CRM_1690000003).toMatchObject({ label: "Ткань", value: "Блэкаут" });
    expect(c.UF_CRM_1690000006).toMatchObject({ label: "Аванс", value: { cents: 50000, currency: "EUR" } });
    expect((c.UF_CRM_1690000004.value as { files: { id: string; url: string }[] }).files[0]).toMatchObject({ id: "501" });
    expect(c.UF_CRM_1690000005).toMatchObject({ label: "Тест123", service: true });
    expect(c.UF_CRM_1690000008).toBeUndefined();
    expect(c.UF_CRM_1690000010).toBeUndefined();
    expect(c.COMMENTS?.value).toBe("Клиент просит звонить после 18:00");
    const [arch] = await db().select().from(S().sourceArchive).where(and(eq(S().sourceArchive.kind, "deal"), eq(S().sourceArchive.externalId, "101")));
    expect(arch.data.UF_CRM_1690000004).toEqual(F.deals[0].UF_CRM_1690000004);
    expect(arch.data.UTM_SOURCE).toBe("instagram");
  });

  it("заявка со сделкой не создаёт вторую сделку; её дело и история — в сделке; заявка без сделки — в «Заявки»", async () => {
    expect(await count("deals", "external_system = 'bitrix'")).toBe(4); // D101, D102, L56, L57
    expect(await dealByExt("lead:55")).toBeUndefined();
    const d101 = await dealByExt("deal:101");
    const [lref] = await db().select().from(S().externalRefs).where(and(eq(S().externalRefs.kind, "lead"), eq(S().externalRefs.externalId, "55")));
    expect(lref.localId).toBe(d101.id);
    const [task] = await db().select().from(S().tasks).where(eq(S().tasks.refKey, "bitrix:activity:7003"));
    expect(task.dealId).toBe(d101.id);
    expect(await count("activities", `ref = 'deal:${d101.id}' and kind = 'lead'`)).toBe(1);
    const l56 = await dealByExt("lead:56");
    expect(l56.stage).toBe("leads:JUNK");
    expect(l56.status).toBe("lost");
    expect(l56.lostReason).toBe("Некачественный");
  });

  it("две сделки из одной заявки — две сделки в панели: вторая не перезаписывает первую", async () => {
    const lost = { ...structuredClone(F.deals[0]), ID: "109", TITLE: "Повтор той же заявки", STAGE_ID: "LOSE", STAGE_SEMANTIC_ID: "F", CLOSED: "Y" };
    await imp.importBitrixBatch("deals", [lost] as Record<string, unknown>[]);
    const d101 = await dealByExt("deal:101"), d109 = await dealByExt("deal:109");
    expect(d109).toBeDefined();
    expect(d109.id).not.toBe(d101.id);
    expect(d101.status).toBe("open");
    expect(d109.status).toBe("lost");
    // убрать за собой: остальные проверки этого блока считают сделки фикстуры
    await db().delete(S().dealStageHistory).where(eq(S().dealStageHistory.dealId, d109.id));
    await db().delete(S().sourceArchive).where(and(eq(S().sourceArchive.kind, "deal"), eq(S().sourceArchive.externalId, "109")));
    await db().delete(S().externalRefs).where(and(eq(S().externalRefs.kind, "deal"), eq(S().externalRefs.externalId, "109")));
    await db().delete(S().deals).where(eq(S().deals.id, d109.id));
  });

  it("нулевые символы в названиях из Bitrix не ломают сохранение", async () => {
    const p = { ...structuredClone(F.products[0]), ID: "7893", NAME: "Lappartement CHICAGO \u0000\u0000 36-37 size" };
    const r = await imp.importBitrixBatch("products", [p] as Record<string, unknown>[]);
    expect(r.failed).toBe(0);
  });

  it("доска как в Bitrix: лиды первой вкладкой, затем воронки Bitrix; пустые встроенные скрыты; открывается «Шторы на заказ»; новая заявка — в лиды", async () => {
    const { boardPipelines, newLeadStage } = await import("@/lib/crm/pipelines");
    const { pipes, defaultKey } = await boardPipelines(["homestory"]);
    expect(pipes[0].key).toBe("leads");
    expect(pipes.slice(1, 3).map((p) => p.key)).toEqual(["bx0", "bx2"]);
    for (const p of pipes.filter((x) => x.source === "system")) expect(await count("deals", `stage like '${p.key}:%'`)).toBeGreaterThan(0);
    expect(defaultKey).toBe("bx0");
    const st = await newLeadStage("homestory");
    expect(st.startsWith("leads:")).toBe(true);
    expect(pipes[0].stages.find((s) => `leads:${s.key}` === st)?.semantics).toBe("process");
    expect(await newLeadStage("polar")).toBe("polar_sales:interest");
  });

  it("контакты: все телефоны в E.164, дубль Bitrix склеен, существующая карточка панели дополнена, поля разложены", async () => {
    const [ref12] = await db().select().from(S().externalRefs).where(and(eq(S().externalRefs.kind, "contact"), eq(S().externalRefs.externalId, "12")));
    const [ref13] = await db().select().from(S().externalRefs).where(and(eq(S().externalRefs.kind, "contact"), eq(S().externalRefs.externalId, "13")));
    expect(ref13.localId).toBe(ref12.localId);
    const [c] = await db().select().from(S().contacts).where(eq(S().contacts.id, ref12.localId!));
    expect(c.phones.map((p) => p.value)).toEqual(["+37120000001", "+37126111222"]);
    expect(c.phone).toBe("+37120000001");
    expect(c.email).toBe("ilze@example.lv");
    expect(c.name).toBe("Ilze Kalniņa");
    expect(c.birthday).toBe("1990-03-04");
    expect(c.language).toBe("lv");
    expect(c.sourceDetail).toBe("Рекомендация дизайнера Ильзе");
    expect(c.address).toBe("Rīga, Elizabetes iela 10");
    const [anna] = await db().select().from(S().users).where(eq(S().users.email, "anna@homestory.test"));
    expect(c.ownerId).toBe(anna.id);
    const [ref14] = await db().select().from(S().externalRefs).where(and(eq(S().externalRefs.kind, "contact"), eq(S().externalRefs.externalId, "14")));
    expect(ref14.localId).toBe(mariaId);
    const [maria] = await db().select().from(S().contacts).where(eq(S().contacts.id, mariaId));
    expect(maria.name).toBe("Мария (панель)");
    expect(maria.businesses.sort()).toEqual(["homestory", "polar"]);
    expect((await dealByExt("lead:57")).contactId).toBe(mariaId);
  });

  it("компания с реквизитами, связь с контактом; счёт — только шифротекстом", async () => {
    const [co] = await db().select().from(S().companies);
    expect(co).toMatchObject({ name: "SIA Dizains", regNo: "LV40003000001", legalAddress: "Brīvības iela 1, Rīga", bank: "Swedbank AS", phone: "+37167000000", email: "info@dizains.test" });
    expect(co.accountEnc).toBeTruthy();
    expect(crypto.decrypt(co.accountEnc!)).toBe(F.IBAN);
    expect(await count("contact_companies", `company_id = '${co.id}'`)).toBe(1);
    expect((await dealByExt("deal:101")).companyId).toBe(co.id);
  });

  it("товарные строки, товары каталога, письма, звонки, дела, чаты, комментарии, подпроцессы", async () => {
    const d = await dealByExt("deal:101");
    const rows = await db().select().from(S().dealProductRows).where(eq(S().dealProductRows.dealId, d.id)).orderBy(S().dealProductRows.sort);
    expect(rows.map((r) => [r.name, Number(r.quantity), r.priceCents, r.unit])).toEqual([["Ткань блэкаут", 12.5, 2500, "м"], ["Пошив и монтаж", 1, 15000, "усл"]]);
    const [pi] = await db().select().from(S().priceItems);
    expect(pi).toMatchObject({ name: "Ткань блэкаут", group: "Ткани", price: "25.00", business: "homestory" });
    const [call] = await db().select().from(S().callEvents);
    expect(call).toMatchObject({ durationSec: 180, sourceManual: "bitrix", contactId: d.contactId, business: "homestory" });
    expect(call.callerHash).toBe(crypto.hashPersonal("+37120000001"));
    const [conv] = await db().select().from(S().conversations);
    expect(conv).toMatchObject({ channel: "email", externalId: "ilze@example.lv", status: "closed", unread: 0, contactId: d.contactId });
    const [msg] = await db().select().from(S().messages);
    expect(msg.direction).toBe("out");
    expect(msg.text).toBe("Расчёт штор\n\nДобрый день, Ильзе!\nРасчёт во вложении.\n\n--\nHomeStory");
    const [task] = await db().select().from(S().tasks);
    expect(task).toMatchObject({ title: "Перезвонить по замеру", status: "todo", labels: ["bitrix"], description: "Важно: уточнить ширину" });
    const d102 = await dealByExt("deal:102");
    expect(await count("activities", `ref = 'deal:${d102.id}' and kind = 'chat'`)).toBe(1);
    const [cm] = await db().select().from(S().comments);
    expect(cm).toMatchObject({ entityType: "deal", entityId: d.id, body: "Замер согласован на пятницу", authorKind: "user" });
    const [smart] = await db().select().from(S().externalRefs).where(eq(S().externalRefs.kind, "smartItem"));
    expect(smart.localId).toBe(d.id);
  });

  it("сотрудники Bitrix — люди без входа: доступ закрыт, пароля нет, приглашений нет; владелец сопоставлен по почте", async () => {
    const [anna] = await db().select().from(S().users).where(eq(S().users.email, "anna@homestory.test"));
    expect(anna).toMatchObject({ name: "Анна Берзиня", active: false, role: "staff" });
    const auth = await import("@/lib/auth");
    expect(await auth.verifyLogin("anna@homestory.test", "!bitrix-no-login")).toBeNull();
    expect(await count("team_invites")).toBe(0);
    expect(await count("users")).toBe(2);
    const [ref1] = await db().select().from(S().externalRefs).where(and(eq(S().externalRefs.kind, "user"), eq(S().externalRefs.externalId, "1")));
    expect(ref1.localId).toBe(ownerId);
  });

  it("чувствительное только шифротекстом: в сделках, контактах, архиве, ленте и комментариях открытого текста нет", async () => {
    for (const secret of [F.PCODE, F.IBAN, "120587-10001"]) {
      for (const [table, col] of [["deals", "custom::text || title"], ["contacts", "custom::text || note"], ["source_archive", "data::text"], ["activities", "text"], ["comments", "body"],
        ["companies", "custom::text || coalesce(bank, '')"], ["messages", "text"], ["tasks", "coalesce(description, '')"], ["audit_log", "changes::text"]]) {
        expect(await count(table, `${col} like '%${secret}%'`), `${secret} в ${table}`).toBe(0);
      }
    }
    const d = await dealByExt("deal:101");
    expect(d.custom.UF_CRM_1690000001).toEqual({ label: "Персональный код *паспортные данные", type: "string", sensitive: true });
    expect(d.custom.UF_CRM_1690000009).toMatchObject({ sensitive: true });
    const vals = await db().select().from(S().sensitiveValues).where(and(eq(S().sensitiveValues.entityType, "deal"), eq(S().sensitiveValues.entityId, d.id)));
    expect(vals.map((v) => v.field).sort()).toEqual(["UF_CRM_1690000001", "UF_CRM_1690000009"]);
    expect(crypto.decrypt(vals.find((v) => v.field === "UF_CRM_1690000001")!.cipher)).toBe(F.PCODE);
    const [arch] = await db().select().from(S().sourceArchive).where(and(eq(S().sourceArchive.kind, "deal"), eq(S().sourceArchive.externalId, "101")));
    expect(arch.data.UF_CRM_1690000001).toEqual({ $sensitive: true });
    const l56 = await dealByExt("lead:56");
    expect(await count("sensitive_values", `entity_id = '${l56.id}' and field = 'lead:UF_CRM_1700000002'`)).toBe(1);
  });

  it("ИИ: сделка с чувствительным полем в контексте не уходит в модель (C4), строки без него проходят", async () => {
    const { scanForForbidden } = await import("@/lib/ai/classes");
    const d = await dealByExt("deal:101");
    expect(scanForForbidden({ deal: d }).forbiddenKeys).toContain("deal.custom.UF_CRM_1690000001");
    const [co] = await db().select().from(S().companies);
    expect(scanForForbidden({ company: co }).forbiddenKeys).toContain("company.accountEnc");
    expect(scanForForbidden({ stage: d.stage, value: d.value }).forbiddenKeys).toEqual([]);
  });

  it("на импорт ничего не срабатывает: нет событий, уведомлений, конверсий, ИИ, сообщений клиентам, заданий очереди", async () => {
    for (const t of ["domain_events", "notifications", "conversion_events", "conversion_deliveries", "ai_runs", "approvals", "ai_proposals", "automation_runs", "subscriptions"]) {
      expect(await count(t), t).toBe(0);
    }
    expect(await count("messages", "delivery <> 'sent'")).toBe(0);
    expect(await count("tasks", "kind <> 'normal' or draft is not null")).toBe(0);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("напоминания и «сделка застряла» не будят перенесённое (пока источник правды — Bitrix)", async () => {
    const E = await import("@/lib/engine");
    const sw = await import("@/lib/engine/sweeps");
    for (const k of ["crm.deal_stale", "team.task_overdue", "team.task_due_reminder"]) await E.setRuleEngine(k, true);
    // открытые дело и сделка из Bitrix «в возрасте» срабатывания, плюс контрольная сделка панели
    const now = new Date();
    const d101 = await dealByExt("deal:101");
    await db().update(S().deals).set({ stageChangedAt: new Date(now.getTime() - 10 * 86_400_000) }).where(eq(S().deals.id, d101.id));
    await db().update(S().tasks).set({ dueAt: new Date(now.getTime() - 30 * 3600_000) }).where(eq(S().tasks.refKey, "bitrix:activity:7003"));
    const [ctl] = await db().insert(S().deals).values({ business: "homestory", contactId: mariaId, title: "контроль", stage: "hs_sewing:lead", stageChangedAt: new Date(now.getTime() - 10 * 86_400_000) }).returning();
    await sw.sweepDeals(now);
    await sw.sweepTasks(now);
    const ev = (await db().execute(sql`select entity_id from domain_events`)) as unknown as { entity_id: string }[];
    expect(ev.map((e) => e.entity_id)).toContain(ctl.id);
    const [task] = await db().select().from(S().tasks).where(eq(S().tasks.refKey, "bitrix:activity:7003"));
    expect(ev.map((e) => e.entity_id)).not.toContain(d101.id);
    expect(ev.map((e) => e.entity_id)).not.toContain(task.id);
    await db().execute(sql`truncate domain_events, automation_rules restart identity cascade`);
    await db().delete(S().deals).where(eq(S().deals.id, ctl.id));
  });

  it("повторный импорт ничего не задваивает и не меняет", async () => {
    const tables = ["deals", "contacts", "companies", "contact_companies", "users", "messages", "conversations", "tasks", "call_events", "comments", "activities",
      "deal_product_rows", "price_items", "sensitive_values", "source_archive", "external_refs", "pipelines", "pipeline_stages", "deal_stage_history", "custom_field_defs"];
    const before = Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)] as const)));
    const r = await runAll();
    for (const [k, v] of Object.entries(r)) expect(v.failed, k).toBe(0);
    expect(r.deals.skipped).toBe(2);
    expect(r.contacts.skipped).toBe(3);
    const after = Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)] as const)));
    expect(after).toEqual(before);
    expect(await count("domain_events")).toBe(0);
  });

  it("изменение в Bitrix обновляет ту же сделку и пишет историю этапа", async () => {
    const changed = { ...structuredClone(F.deals[0]), STAGE_ID: "WON", STAGE_SEMANTIC_ID: "S", OPPORTUNITY: "1300", MOVED_TIME: "2024-04-01T10:00:00+03:00" };
    const r = await imp.importBitrixBatch("deals", [changed]);
    expect(r.saved).toBe(1);
    const d = await dealByExt("deal:101");
    expect(d).toMatchObject({ stage: "bx0:WON", status: "won", value: "1300.00" });
    const h = await db().select().from(S().dealStageHistory).where(eq(S().dealStageHistory.dealId, d.id));
    expect(h.some((x) => x.fromStage === "bx0:EXECUTING" && x.toStage === "bx0:WON")).toBe(true);
    expect(await count("deals", "external_system = 'bitrix'")).toBe(4);
  });
});

describe("порядок: сделки раньше заявок — заявка всё равно не дублирует сделку", () => {
  beforeAll(async () => { await seedPanel(); });
  it("заявка приходит после своей сделки", async () => {
    const order = F.ORDER.filter(([k]) => k !== "leads");
    await runAll(order);
    await imp.importBitrixBatch("leads", structuredClone(F.leads) as Record<string, unknown>[]);
    expect(await count("deals", "external_system = 'bitrix'")).toBe(4);
    const d101 = await dealByExt("deal:101");
    const [lref] = await db().select().from(S().externalRefs).where(and(eq(S().externalRefs.kind, "lead"), eq(S().externalRefs.externalId, "55")));
    expect(lref.localId).toBe(d101.id);
    expect(await count("activities", `ref = 'deal:${d101.id}' and kind = 'lead'`)).toBe(1);
  });
});

describe("записи без описаний полей не принимаются", () => {
  beforeEach(async () => { await seedPanel(); });
  it("сделки до полей сделки — fields_first", async () => {
    await expect(imp.importBitrixBatch("deals", structuredClone(F.deals) as Record<string, unknown>[])).rejects.toBeInstanceOf(imp.FieldsFirstError);
    expect(await count("deals")).toBe(0);
  });
});

// ------------------------------------------------------------------ API

describe("POST /api/import/bitrix", () => {
  let route: typeof import("@/app/api/import/bitrix/route");
  beforeAll(async () => { await seedPanel(); route = await import("@/app/api/import/bitrix/route"); });
  const post = (body: unknown, raw?: string) => route.POST(new Request("https://polar.example.com/api/import/bitrix", { method: "POST", headers: { "content-type": "application/json" }, body: raw ?? JSON.stringify(body) }));

  it("только владелец", async () => {
    box.s = null;
    expect((await post({ kind: "users", items: F.users })).status).toBe(401);
    box.s = { userId: ownerId, role: "manager", name: "m", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true } };
    expect((await post({ kind: "users", items: F.users })).status).toBe(403);
    expect(await count("external_refs")).toBe(0);
    box.s = { userId: ownerId, role: "owner", name: "Глеб", businesses: ["polar", "homestory"] };
    const r = await post({ kind: "users", items: F.users });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ kind: "users", saved: 2, failed: 0 });
    expect(await count("audit_log", "entity_type = 'import'")).toBe(1);
  });
  it("форма тела проверяется; больше 5 МБ — 413; записи до полей — 409", async () => {
    box.s = { userId: ownerId, role: "owner", name: "Глеб", businesses: ["polar", "homestory"] };
    expect((await post({ kind: "orders", items: [] })).status).toBe(400);
    expect((await post({ kind: "deals", items: [{ TITLE: "без ID" }] })).status).toBe(400);
    expect((await post({ kind: "productRows", items: [{ ownerType: "X", ownerId: "1", rows: [] }] })).status).toBe(400);
    expect((await post(null, "{not json")).status).toBe(400);
    expect((await post(null, JSON.stringify({ kind: "users", items: [{ ID: "1", X: "y".repeat(5 * 1024 * 1024) }] }))).status).toBe(413);
    const r = await post({ kind: "deals", items: F.deals });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: "fields_first", entity: "deal" });
  });
  it("GET — сводка только владельцу", async () => {
    box.s = { userId: ownerId, role: "manager", name: "m" };
    expect((await route.GET()).status).toBe(403);
    box.s = { userId: ownerId, role: "owner", name: "Глеб" };
    const r = await route.GET();
    expect(r.status).toBe(200);
    expect((await r.json()).kinds.user).toBe(2);
  });
});
