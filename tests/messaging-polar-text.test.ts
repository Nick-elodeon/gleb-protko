/**
 * S9 (03-spec §8): текст клиентов Polar не уходит в ИИ ни одним путём — понимание клиента, резюме переписки, разбор входящего,
 * правка карточки, прямой runAgent (ручной повтор шага) и прямой вызов шлюза. Клиент Polar — диалог Polar, сделка Polar
 * или отметка polar на контакте. Включает старое поведение только флаг `ai.polar_triage_text`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "", seq = 0;
const SECRET = "Хочу прийти в субботу вечером с мужем, он решает";
const owner = () => ({ kind: "user" as const, id: ownerId });

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); flags = await import("@/lib/auth/flags");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate approvals, consent_records, settings, conversations, messages, deals restart identity cascade`);
  flags.clearFeatureFlagCache(); client.setFixtureClient(null);
  for (const k of ["ai.profile_extractor", "ai.thread_summary", "ai.inbound_triage"] as const) await flags.setFeatureFlag(k, true);
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  ownerId = u.id;
});

/** Контакт + диалог `business` + входящее сообщение. `mark` — отметка на контакте. */
async function dialog(business: "polar" | "homestory", mark: ("polar" | "homestory")[] = [business]) {
  const [c] = await D().insert(S().contacts).values({ name: "Анна Петрова", phone: "+371 29 123 456", language: "ru" as never, businesses: mark }).returning();
  const [v] = await D().insert(S().conversations).values({ business, channel: "whatsapp", externalId: `37119${++seq}`, contactId: c.id }).returning();
  await D().insert(S().messages).values({ conversationId: v.id, direction: "in", text: SECRET, delivery: "delivered" });
  return { contactId: c.id, convId: v.id };
}
const sawSecret = (f: ReturnType<typeof fixture>) => f.calls.some((c) => JSON.stringify(c.params).includes("субботу"));
const summaryOut = { summary: "Клиент хочет прийти.", decisions: [], open_questions: [], action_items: [] };

describe("понимание клиента (profile_extractor)", () => {
  it("клиент Polar: модель не вызвана, текст не передан, запуска нет", async () => {
    const { contactId } = await dialog("polar");
    const f = fixture(() => ({ facts: [] })); client.setFixtureClient(f.client);
    const { extractProfile, POLAR_PROFILE_TEXT } = await import("@/lib/messaging/profile");
    const r = await extractProfile(contactId, owner());
    expect(r).toMatchObject({ mode: "manual", reason: "polar_client", reasonText: POLAR_PROFILE_TEXT });
    expect(f.calls).toHaveLength(0);
    expect(await D().select().from(S().aiRuns)).toHaveLength(0);
  });
  it("клиент HomeStory: модель вызвана", async () => {
    const { contactId } = await dialog("homestory");
    const f = fixture(() => ({ facts: [] })); client.setFixtureClient(f.client);
    const { extractProfile } = await import("@/lib/messaging/profile");
    expect((await extractProfile(contactId, owner())).mode).toBe("ai");
    expect(f.calls).toHaveLength(1);
  });
  it("диалог HomeStory, но у контакта есть сделка Polar — тоже не уходит", async () => {
    const { contactId } = await dialog("homestory", []);
    await D().insert(S().deals).values({ contactId, business: "polar", title: "Абонемент", stage: "new" } as never);
    const f = fixture(() => ({ facts: [] })); client.setFixtureClient(f.client);
    const { extractProfile } = await import("@/lib/messaging/profile");
    expect(await extractProfile(contactId, owner())).toMatchObject({ reason: "polar_client" });
    expect(f.calls).toHaveLength(0);
  });
});

describe("резюме переписки (thread_summary)", () => {
  it("диалог Polar: честный ответ, модель не вызвана", async () => {
    const { convId } = await dialog("polar", []);
    const f = fixture(() => summaryOut); client.setFixtureClient(f.client);
    const { summarizeThread } = await import("@/lib/messaging/summary");
    const r = await summarizeThread(convId, owner());
    expect(r).toMatchObject({ mode: "manual", reason: "polar_client", reasonText: "Для Polar резюме не делается: переписка не уходит в ИИ." });
    expect(f.calls).toHaveLength(0);
  });
  it("диалог HomeStory у клиента с отметкой polar — не уходит", async () => {
    const { convId } = await dialog("homestory", ["homestory", "polar"]);
    const f = fixture(() => summaryOut); client.setFixtureClient(f.client);
    const { summarizeThread } = await import("@/lib/messaging/summary");
    expect(await summarizeThread(convId, owner())).toMatchObject({ reason: "polar_client" });
    expect(f.calls).toHaveLength(0);
  });
  it("флаг ai.polar_triage_text — единственный способ включить", async () => {
    const { convId } = await dialog("polar");
    await flags.setFeatureFlag("ai.polar_triage_text", true);
    const f = fixture(() => summaryOut); client.setFixtureClient(f.client);
    const { summarizeThread } = await import("@/lib/messaging/summary");
    expect((await summarizeThread(convId, owner())).mode).toBe("ai");
    expect(sawSecret(f)).toBe(true);
  });
});

describe("разбор входящего (inbound_triage)", () => {
  // 16.12: владелец разрешил разбору входящего читать клиентов Polar (слова о здоровье по-прежнему не уходят — шлюз).
  it("диалог HomeStory у клиента Polar — разбор читает (решение владельца 16.12), другие агенты — нет", async () => {
    const { convId } = await dialog("homestory", ["homestory", "polar"]);
    const f = fixture(() => ({ intent: "question", language: "ru", urgency: "normal", summary: "Вопрос.", reply: "", next_action: "Ответить." })); client.setFixtureClient(f.client);
    const { triageConversation } = await import("@/lib/messaging/triage");
    expect((await triageConversation(convId, owner())).mode).toBe("ai");
    expect(f.calls).toHaveLength(1);
    const { polarTextBlocked } = await import("@/lib/ai/polar-text");
    expect(await polarTextBlocked({ business: "polar", agentKey: "thread_summary" })).toBe(true);
    expect(await polarTextBlocked({ business: "polar", agentKey: "inbound_triage" })).toBe(false);
  });
});

describe("правка карточки ответа (card_reviser)", () => {
  it("ответ клиенту HomeStory, который ещё и клиент Polar: ИИ не переделывает", async () => {
    const { convId } = await dialog("homestory", ["homestory", "polar"]);
    const ap = await import("@/lib/approvals");
    const a = await D().transaction((tx) => ap.requestApproval(tx as never, { kind: "message.send", entity: { type: "conversation", id: convId }, title: "Ответ клиенту", payload: { text: "Здравствуйте! Ждём в субботу." }, risk: "low", requestedBy: null, business: "homestory", dedupeKey: "rv1" }));
    const f = fixture(() => ({ text: "Добрый день! Ждём в субботу.", changes: [] })); client.setFixtureClient(f.client);
    const { reviseApproval } = await import("@/lib/approvals/revise");
    const r = await reviseApproval({ userId: ownerId }, a.id, "Сделай теплее");
    expect(r).toMatchObject({ ok: false, code: "not_supported" });
    expect(f.calls).toHaveLength(0);
  });
});

describe("страховка в runAgent и шлюзе", () => {
  it("прямой runAgent (ручной повтор шага) с клиентом Polar: polar_client, текст не сохранён", async () => {
    const { convId } = await dialog("polar");
    const f = fixture(() => summaryOut); client.setFixtureClient(f.client);
    const { runAgent } = await import("@/lib/ai/run-agent");
    const r = await runAgent("thread_summary", { type: "conversation", id: convId }, { conversationId: convId }, owner());
    expect(r).toMatchObject({ mode: "manual", reason: "polar_client" });
    expect(f.calls).toHaveLength(0);
    const rows = await D().select().from(S().aiRuns);
    expect(rows.every((x) => x.input === null)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("субботу");
  });
  it("прямой runAgent профиля и замера с клиентом Polar: модель не вызвана", async () => {
    const { contactId } = await dialog("polar");
    const f = fixture(() => ({ facts: [] })); client.setFixtureClient(f.client);
    const { runAgent } = await import("@/lib/ai/run-agent");
    expect(await runAgent("profile_extractor", { type: "contact", id: contactId }, { contactId }, owner())).toMatchObject({ reason: "polar_client" });
    expect(f.calls).toHaveLength(0);
  });
  it("шлюз: прямой вызов модели с клиентом Polar отклонён", async () => {
    const { contactId } = await dialog("polar");
    const f = fixture(() => ({})); client.setFixtureClient(f.client);
    const gw = await import("@/lib/ai/gateway");
    await expect(gw.callModel({ agentKey: "t_direct", tier: "fast", maxTokens: 10, messages: [{ role: "user", content: SECRET }], contactIds: [contactId] }))
      .rejects.toMatchObject({ reason: "polar_client" });
    expect(f.calls).toHaveLength(0);
  });
});

/** Страж: любой модуль, который читает переписку клиентов и зовёт модель, обязан пройти проверку Polar. */
describe("страж: чтение переписки → модель только через проверку Polar", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : []; });
  const files = walk(join(process.cwd(), "src"));
  it("каждый такой файл проверяет клиента Polar (или шлюз видит контакт)", () => {
    const bad: string[] = [];
    for (const f of files) {
      const s = readFileSync(f, "utf8");
      const readsText = /schema\.messages\b|threadMessages\(|lastInbound\(/.test(s);
      const callsModel = /runAgent|runRepairing|callModel\(|defineAgent\(/.test(s);
      if (!readsText || !callsModel) continue;
      if (!/polarTextBlocked|polar-text/.test(s)) bad.push(f.replace(process.cwd() + "/", ""));
    }
    expect(bad).toEqual([]);
  });
  it("шлюз и runAgent проверяют клиента Polar", () => {
    for (const f of ["src/lib/ai/gateway.ts", "src/lib/ai/run-agent.ts"]) expect(readFileSync(join(process.cwd(), f), "utf8")).toMatch(/polarTextBlocked\(/);
  });
});
