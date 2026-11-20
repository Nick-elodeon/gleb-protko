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
let ownerId = "", convId = "", contactId = "";

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); flags = await import("@/lib/auth/flags");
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
  const [c] = await D().insert(S().contacts).values({ name: "Анна Петрова", phone: "+371 29 123 456", language: "ru" as never, businesses: ["polar"] }).returning();
  contactId = c.id;
  const [v] = await D().insert(S().conversations).values({ business: "polar", channel: "whatsapp", externalId: `37119`, contactId: c.id }).returning();
  await D().insert(S().messages).values({ conversationId: v.id, direction: "in", text: "Хочу прийти в субботу вечером с мужем, он решает", delivery: "delivered" });
  convId = v.id;
});

describe("Polar: текст клиентов не уходит в ИИ (профиль и резюме)", () => {
  it("profile_extractor не вызывает модель для клиента Polar", async () => {
    await flags.setFeatureFlag("ai.profile_extractor", true); await flags.setFeatureFlag("ai.thread_summary", true); flags.clearFeatureFlagCache();
    const f = fixture(() => ({ facts: [] })); client.setFixtureClient(f.client);
    const { extractProfile } = await import("@/lib/messaging/profile");
    const r = await extractProfile(contactId, { kind: "user", id: ownerId });
    expect(r.mode).toBe("manual");
    expect(f.calls.length).toBe(0);
  });
  it("thread_summary не вызывает модель для диалога Polar", async () => {
    await flags.setFeatureFlag("ai.thread_summary", true); flags.clearFeatureFlagCache();
    const f = fixture(() => ({ summary: "x", decisions: [], open_questions: [], action_items: [] })); client.setFixtureClient(f.client);
    const { summarizeThread } = await import("@/lib/messaging/summary");
    const r = await summarizeThread(convId, { kind: "user", id: ownerId });
    expect(r.mode).toBe("manual");
    expect(f.calls.length).toBe(0);
  });
});
