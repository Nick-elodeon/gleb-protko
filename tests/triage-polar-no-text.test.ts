/** S9 (03-spec §8): текст клиента Polar не уходит в модель. Триаж Polar — ручной, язык из карточки контакта; HomeStory как раньше. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let triage: typeof import("@/lib/messaging/triage");
let flags: typeof import("@/lib/auth/flags");
let classes: typeof import("@/lib/ai/classes");
const D = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "", convId = "", seq = 0;
const good = { intent: "price", language: "ru", urgency: "normal", summary: "Спрашивает цену.", reply: "Здравствуйте! Подскажем.", next_action: "Ответить." };

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  triage = await import("@/lib/messaging/triage"); flags = await import("@/lib/auth/flags"); classes = await import("@/lib/ai/classes");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate approvals, consent_records, settings, conversations, messages restart identity cascade`);
  flags.clearFeatureFlagCache(); client.setFixtureClient(null);
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  ownerId = u.id;
});
async function dialog(business: "polar" | "homestory", text: string, language = "lv") {
  const [c] = await D().insert(S().contacts).values({ name: "Анна Петрова", phone: "+371 29 123 456", language: language as never, businesses: [business] }).returning();
  const [v] = await D().insert(S().conversations).values({ business, channel: "whatsapp", externalId: `3711${++seq}`, contactId: c.id }).returning();
  await D().insert(S().messages).values({ conversationId: v.id, direction: "in", text, delivery: "delivered" });
  convId = v.id;
}

describe("триаж Polar без текста клиента", () => {
  it("manual polar_no_text: модель не вызвана, ai_runs нет, карточки нет, язык взят из контакта", async () => {
    await dialog("polar", "Сколько стоит купель?", "lv");
    const f = fixture(() => good); client.setFixtureClient(f.client);
    const r = await triage.triageConversation(convId, { kind: "user", id: ownerId });
    expect(r).toMatchObject({ mode: "manual", reason: "polar_no_text", runId: null });
    expect((r as { reasonText: string }).reasonText).toMatch(/LV/);
    expect((r as { reasonText: string }).reasonText).toMatch(/сами/);
    expect(f.calls).toHaveLength(0);
    expect(await D().select().from(S().aiRuns)).toHaveLength(0);
    expect((await D().select().from(S().approvals).where(eq(S().approvals.kind, "message.send")))).toHaveLength(0);
  });

  it("повтор с force тоже не читает текст", async () => {
    await dialog("polar", "Привет");
    const f = fixture(() => good); client.setFixtureClient(f.client);
    expect(await triage.triageConversation(convId, { kind: "user", id: ownerId }, { force: true })).toMatchObject({ reason: "polar_no_text" });
    expect(f.calls).toHaveLength(0);
  });

  it("HomeStory как раньше: модель вызвана, карточка создана", async () => {
    await dialog("homestory", "Сколько стоит кухня?", "ru");
    const f = fixture(() => good); client.setFixtureClient(f.client);
    const r = await triage.triageConversation(convId, { kind: "user", id: ownerId });
    expect(r.mode).toBe("ai");
    expect(f.calls).toHaveLength(1);
  });

  it("явный флаг ai.polar_triage_text возвращает прежнее поведение", async () => {
    await dialog("polar", "Сколько стоит купель?", "ru");
    await flags.setFeatureFlag("ai.polar_triage_text", true);
    const f = fixture(() => good); client.setFixtureClient(f.client);
    expect((await triage.triageConversation(convId, { kind: "user", id: ownerId })).mode).toBe("ai");
    expect(f.calls).toHaveLength(1);
  });
});

describe("слова про спину и суставы — особая категория (S9)", () => {
  it.each(["болит спина", "боль в спине после купели", "У меня грыжа позвоночника", "skauj muguru mugura", "back pain, spine", "спину прихватило", "проблемы со спиной"])("«%s»", (t) => {
    expect(classes.textHasSpecialCategory(t)).toBe(true);
  });
  it("обычный вопрос не блокируется", () => {
    expect(classes.textHasSpecialCategory("Сколько стоит купель в субботу?")).toBe(false);
  });
});
