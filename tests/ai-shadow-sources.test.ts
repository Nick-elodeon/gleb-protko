/**
 * Находка 5 проверки W2: тень наполняется реальными источниками без своих карточек.
 *   (а) G2/M6 «выключите убыточное» на уровне 1 → тень `ads.pause`; совпадение — владелец поставил паузу в кабинете.
 *   (б) черновик ответа HomeStory (`inbound_triage`) → тень `reply.draft`; совпадение — человек отправил похожий текст.
 * `ai-shadow-compare` даёт ненулевую строку; Polar в тень ответов не попадает; без данных — честное пустое состояние.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let loop: typeof import("@/lib/ai/loop");
let src: typeof import("@/lib/ai/loop/shadow-sources");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
const Y = fromZonedTime("2026-11-19T11:00:00", "Europe/Riga");
const MORNING = fromZonedTime("2026-11-20T08:25:00", "Europe/Riga");
let staffId = "", seq = 0;

beforeAll(async () => {
  dbm = await import("@/lib/db"); loop = await import("@/lib/ai/loop"); src = await import("@/lib/ai/loop/shadow-sources");
  client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  await D().execute(sql`truncate ai_proposals, automation_rules, settings, conversations, messages, approvals, ads_objects, ads_activity restart identity cascade`);
  (await import("@/lib/auth/flags")).clearFeatureFlagCache();
  staffId = (await D().insert(S().users).values({ email: "m@t.l", name: "Мария", passwordHash: "x", role: "owner" }).returning())[0].id;
});

const cand = (id: string, rule = "G2") => ({ ruleKey: rule, objectPlatform: "meta", objectId: id, objectName: `Кампания ${id}`, observation: "Потрачено 90 € без заявок.", proposal: { kind: "pause" }, evidence: { sufficiency: "enough" } });
async function adsObject(ext: string, status = "ACTIVE") {
  await D().insert(S().adsObjects).values({ platform: "meta", accountId: "act_1", level: "campaign", externalId: ext, business: "homestory", name: `Кампания ${ext}`, status, effectiveStatus: status, syncedAt: Y });
}

describe("(а) тень паузы рекламы G2/M6", () => {
  it("уровень 1: записано как тень (без карточки); владелец выключил одну в кабинете → 1 из 2 (50 %)", async () => {
    await adsObject("c1"); await adsObject("c2");
    expect(await src.recordAdsPauseShadow("homestory", [cand("c1"), cand("c2", "M6")], "2026-11-19", Y)).toBe(2);
    const rows = await D().select().from(S().aiProposals);
    expect(rows.every((r) => r.status === "shadow" && r.fn === "ads.pause" && r.approvalId === null)).toBe(true);
    expect(await D().select().from(S().approvals)).toHaveLength(0);
    // владелец сам поставил паузу в Ads Manager, ночная синхронизация это увидела
    await D().update(S().adsObjects).set({ status: "PAUSED", effectiveStatus: "PAUSED", syncedAt: new Date(Y.getTime() + 5 * 3_600_000) }).where(eq(S().adsObjects.externalId, "c1"));
    const day = await loop.shadowCompare(MORNING);
    expect(day).toMatchObject({ suggested: 2, matched: 1, percent: 50 });
    expect(loop.shadowLine(day)).toBe("ИИ предложил бы 2 действия, вы сделали похоже в 1 (50 %)");
    const items = await loop.shadowItems();
    expect(items.find((x) => x.title === "Остановить «Кампания c1»")?.matched).toBe(true);
  });

  it("событие статуса в журнале кабинета (ads_activity) тоже считается", async () => {
    await adsObject("c3");
    await src.recordAdsPauseShadow("homestory", [cand("c3")], "2026-11-19", Y);
    await D().insert(S().adsActivity).values({ business: "homestory", accountId: "act_1", platform: "meta", category: "status", eventType: "update_campaign_run_status", objectId: "c3", occurredAt: new Date(Y.getTime() + 3_600_000) });
    expect(await loop.shadowCompare(MORNING)).toMatchObject({ suggested: 1, matched: 1 });
  });

  it("уровень не 1 — тень не пишется", async () => {
    await loop.setFnLevel("ads.pause", "homestory", 3, null);
    expect(await src.recordAdsPauseShadow("homestory", [cand("c1")], "2026-11-19", Y)).toBe(0);
  });
});

async function hsDialog(business: "homestory" | "polar" = "homestory") {
  const [c] = await D().insert(S().contacts).values({ name: "Ирина", language: "ru" as never, businesses: [business] }).returning();
  const [v] = await D().insert(S().conversations).values({ business, channel: "whatsapp", externalId: `3712${++seq}`, contactId: c.id }).returning();
  const [m] = await D().insert(S().messages).values({ conversationId: v.id, direction: "in", text: "Когда будут готовы шторы?", delivery: "delivered", createdAt: Y }).returning();
  return { convId: v.id, msgId: m.id };
}

describe("(б) тень черновиков ответов HomeStory", () => {
  it("человек отправил почти то же → совпало; написал своё → нет", async () => {
    const a = await hsDialog(), b = await hsDialog();
    const draft = "Здравствуйте! Шторы будут готовы в пятницу, привезём и повесим сами.";
    expect(await src.recordReplyShadow({ business: "homestory", conversationId: a.convId, messageId: a.msgId, draft, aiRunId: null, now: Y })).toBe(true);
    expect(await src.recordReplyShadow({ business: "homestory", conversationId: b.convId, messageId: b.msgId, draft, aiRunId: null, now: Y })).toBe(true);
    await D().insert(S().messages).values([
      { conversationId: a.convId, direction: "out", authorId: staffId, text: "Здравствуйте! Шторы будут готовы в пятницу, привезём и повесим.", delivery: "sent", createdAt: new Date(Y.getTime() + 600_000) },
      { conversationId: b.convId, direction: "out", authorId: staffId, text: "Добрый день, уточню у швеи и перезвоню.", delivery: "sent", createdAt: new Date(Y.getTime() + 600_000) },
    ]);
    expect(await loop.shadowCompare(MORNING)).toMatchObject({ suggested: 2, matched: 1, percent: 50 });
  });

  it("Polar в тень ответов не попадает", async () => {
    const p = await hsDialog("polar");
    expect(await src.recordReplyShadow({ business: "polar" as never, conversationId: p.convId, messageId: p.msgId, draft: "Привет", aiRunId: null, now: Y })).toBe(false);
    expect(await D().select().from(S().aiProposals)).toHaveLength(0);
  });

  it("разбор входящего HomeStory пишет тень черновика", async () => {
    process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
    const f = fixture(() => ({ intent: "question", language: "ru", urgency: "normal", summary: "Спрашивает срок.", reply: "Здравствуйте! Уточню срок и напишу.", next_action: "Ответить." }));
    client.setFixtureClient(f.client);
    const a = await hsDialog();
    const r = await (await import("@/lib/messaging/triage")).triageConversation(a.convId, { kind: "user", id: staffId });
    expect(r.mode).toBe("ai");
    const [p] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.fn, "reply.draft"));
    expect(p).toMatchObject({ status: "shadow", business: "homestory", subjectId: a.convId });
  });
});

describe("пустое состояние", () => {
  it("нет тени — строки нет (в брифе и в «Что бы сделал ИИ» честное «пока нечего сравнить»)", async () => {
    const day = await loop.shadowCompare(MORNING);
    expect(day.suggested).toBe(0);
    expect(loop.shadowLine(day)).toBeNull();
  });
  it("похожесть текстов", () => {
    expect(src.textSimilarity("Шторы будут готовы в пятницу", "шторы готовы в пятницу!")).toBeGreaterThan(0.5);
    expect(src.textSimilarity("Шторы будут готовы", "Перезвоню завтра")).toBe(0);
  });
});
