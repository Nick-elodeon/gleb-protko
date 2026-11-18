/**
 * M6-7: marketing chat — only read-only tools, only the user's business (server side), money only with `ads.read`; numbers only as
 * references to snapshot facts (a raw digit → the deterministic answer); flag off → 404; rate limit. The model is a mock (no network).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers } from "./helpers/seed";
import { flags } from "./m6-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const modelText = { value: "Расход {f:spend_total}, заявок {f:step_lead}." };
vi.mock("@/lib/ai/run-agent", () => ({ runAgent: vi.fn(async () => ({ mode: "ai", output: { text: modelText.value }, runId: "r1" })) }));

let dbm: typeof import("@/lib/db"); let chat: typeof import("@/lib/marketing/chat");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); chat = await import("@/lib/marketing/chat"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seedUsers(); await flags({ "marketing.chat": true }); });

describe("scope", () => {
  it("a manager of Polar cannot read HomeStory; SMM gets no money tools; an unknown / write tool is refused", () => {
    expect(() => chat.assertChatTool(u.mgrPolar, "get_funnel", "homestory")).toThrow(/доступа/);
    expect(() => chat.assertChatTool(u.mgrPolar, "get_funnel", "polar")).not.toThrow();
    expect(() => chat.assertChatTool(u.smm, "get_summary", "polar")).toThrow(/денег/);
    expect(() => chat.assertChatTool(u.smm, "get_cards", "polar")).not.toThrow();
    for (const t of ["pause_campaign", "set_budget", "send_message", "get_contacts"]) expect(() => chat.assertChatTool(u.owner, t, "polar")).toThrow(/только чтение/);
  });
  it("askChat for a foreign business → 403 before any data is read", async () => {
    await expect(chat.askChat(u.mgrHs, { business: "polar", question: "сколько заявок?" })).rejects.toMatchObject({ status: 403 });
  });
  it("flag off → 404", async () => {
    await flags({ "marketing.chat": false });
    await expect(chat.askChat(u.owner, { business: "polar", question: "сколько заявок?" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("numbers validator", () => {
  it("references are replaced by the server; a raw number from the model → the deterministic answer", async () => {
    modelText.value = "Расход {f:spend_total}, заявок {f:step_lead}.";
    const a = await chat.askChat(u.owner, { business: "polar", question: "Сколько потратили?" });
    expect(a.mode).toBe("ai"); expect(a.text).toContain("0 €"); expect(a.text).not.toContain("{f:");
    modelText.value = "Потрачено 500 € и пришло двадцать заявок.";
    const b = await chat.askChat(u.owner, { business: "polar", question: "Сколько потратили?" });
    expect(b.mode).toBe("template");
    expect(b.text).toContain("Расход на рекламу за период");
  });
  it("advice to change money (imperative) or an external link → rejected", async () => {
    modelText.value = "Поднимите бюджет: {f:spend_total} мало.";
    expect((await chat.askChat(u.owner, { business: "polar", question: "Что делать?" })).mode).toBe("template");
    modelText.value = "Смотрите https://evil.example {f:spend_total}";
    expect((await chat.askChat(u.owner, { business: "polar", question: "?" })).mode).toBe("template");
  });
  it("rate limit: 20 questions in 10 minutes", async () => {
    modelText.value = "Расход {f:spend_total}.";
    let last: unknown = null;
    for (let i = 0; i < 21; i++) { try { await chat.askChat(u.mgrPolar, { business: "polar", question: "Сколько?" }); } catch (e) { last = e; } }
    expect(last).toMatchObject({ status: 429 });
  });
});
