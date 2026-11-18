/**
 * M3-3 «Карточка → Решение»: the preview «было → станет» is built by the server, the card becomes `prepared` → `applied`; the author
 * never approves; a manager approves within the limit; a card with «мало данных» never becomes a decision; Telegram: only a pause,
 * and only after a second confirmation screen; a budget decision is «Открыть» only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, author, OWNER_ID, MGR_APPROVER, MGR_AUTHOR } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), C: typeof import("@/lib/ads/actions/cards"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags"), tg: typeof import("@/lib/notify/telegram"), TA: typeof import("@/lib/tgpult/approvals");
const D = () => dbm.db();
const sent: { chatId: string; html: string; keyboard?: { text: string; callback_data?: string }[][] }[] = [];
const answers: (string | undefined)[] = [];
const fake = { send: async (chatId: string, html: string, keyboard?: never) => { sent.push({ chatId, html, keyboard }); return { message_id: 1 }; }, answer: async (_id: string, t?: string) => { answers.push(t); }, clearKeyboard: async () => undefined };

beforeAll(async () => {
  dbm = await import("@/lib/db"); C = await import("@/lib/ads/actions/cards"); AP = await import("@/lib/approvals/service"); http = await import("@/lib/integrations/http");
  F = await import("@/lib/auth/flags"); tg = await import("@/lib/notify/telegram"); TA = await import("@/lib/tgpult/approvals");
  await import("@/lib/tgpult/wiring");
  tg.setTelegramTransport(fake as never);
});
afterAll(async () => { tg.setTelegramTransport(undefined); await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); sent.length = 0; answers.length = 0; });
afterEach(() => { http.setMetaFetch(null); });

async function card(o: { ruleKey?: string; ext?: string; kind?: "pause" | "budget"; sufficiency?: "enough" | "preliminary" } = {}) {
  const [c] = await D().insert(dbm.schema.marketingCards).values({
    business: "polar", ruleKey: o.ruleKey ?? "G2", objectPlatform: "meta", objectExternalId: o.ext ?? "s1", objectName: "obj", title: "Тратит без заявок",
    evidence: { window: { from: "2026-11-04", to: "2026-11-17" }, facts: [{ key: "spend", label: "Потрачено", value: 6000, unit: "cents", money: true }], sufficiency: o.sufficiency ?? "enough" },
    proposal: { action: "Выключить", kind: o.kind ?? "pause", topic: "money" }, dedupeKey: `k:${Math.random()}`, shownOn: "2026-11-18", expiresAt: new Date(Date.now() + 86_400_000),
  }).returning();
  return c;
}
const cardRow = async (id: string) => (await D().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, id)))[0];
const user = async (id: string) => (await D().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, id)))[0];
const q = (data: string) => ({ id: "cb", data, from: { id: 1 }, message: { chat: { id: 1, type: "private" }, message_id: 5 } }) as never;

describe("card → decision", () => {
  it("pause card: preview rows, card prepared → applied; the author cannot approve; the approver can", async () => {
    const { server } = await setupActions();
    const c = await card();
    const p = await C.prepareFromCard(author(), c.id);
    expect((p.preview.rows as [string, string][])[0]).toEqual(["Статус", "Активно → Пауза"]);
    expect((await cardRow(c.id))).toMatchObject({ status: "prepared", approvalId: p.approvalId });
    await expect(AP.decide({ userId: MGR_AUTHOR }, p.approvalId, "approve")).rejects.toThrow(/Свой запрос/);
    await AP.decide({ userId: MGR_APPROVER }, p.approvalId, "approve");
    expect(server.posts()).toHaveLength(1);
    expect(await cardRow(c.id)).toMatchObject({ status: "applied", actionId: p.actionId });
  });

  it("budget card: −20 % suggestion within the step; a manager over the limit cannot approve a raise", async () => {
    await setupActions({ ceilingCents: 1_000_000 });
    const cut = await card({ ruleKey: "G3", ext: "c1", kind: "budget" });
    const p = await C.prepareFromCard(author(), cut.id);
    expect((p.preview.after as { budgetDailyCents: number }).budgetDailyCents).toBe(1600);
    const raise = await card({ ruleKey: "G4", ext: "s1", kind: "budget" });
    await expect(C.prepareFromCard(author(), raise.id)).rejects.toThrow(/группах объявлений|бюджета/);
    // a raise of c1 by hand: 20 → 24 € = 120 € a month, within Анна's 300 €
    await D().update(dbm.schema.approvals).set({ status: "cancelled" }).where(eq(dbm.schema.approvals.id, p.approvalId));
    const raise2 = await card({ ruleKey: "G4", ext: "c1", kind: "budget" });
    const r2 = await C.prepareFromCard(author(), raise2.id);
    expect(r2.plan.amountCents).toBe(400 * 30);
    await AP.decide({ userId: MGR_APPROVER }, r2.approvalId, "approve");
  });

  it("a rejected decision returns the card to «active» (reconciler), its action is cancelled", async () => {
    await setupActions();
    const c = await card();
    const p = await C.prepareFromCard(author(), c.id);
    await AP.decide({ userId: MGR_APPROVER }, p.approvalId, "reject", { reason: "не сейчас" });
    const { reconcile } = await import("@/lib/ads/actions/reconciler");
    await reconcile();
    expect(await cardRow(c.id)).toMatchObject({ status: "active", approvalId: null });
  });

  it("«мало данных» or an expired card never becomes a decision", async () => {
    await setupActions();
    const low = await card({ sufficiency: "preliminary" });
    await expect(C.prepareFromCard(author(), low.id)).rejects.toThrow(/Данных мало/);
    const old = await card();
    await D().update(dbm.schema.marketingCards).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(dbm.schema.marketingCards.id, old.id));
    await expect(C.prepareFromCard(author(), old.id)).rejects.toThrow(/устарела/);
  });
});

describe("Telegram: only a pause, with a second screen", () => {
  it("«Одобрить» on a pause asks again; «Да, пауза» executes; the first press sent nothing", async () => {
    const { server } = await setupActions();
    const c = await card();
    const p = await C.prepareFromCard(author(), c.id);
    const u = await user(OWNER_ID);
    const { sessionFromUser } = await import("@/lib/auth");
    const s = await sessionFromUser(u);
    await TA.handleApprovalCallback(q(`appr:${p.approvalId}:ok`), "1", u, s, p.approvalId, "ok");
    expect(server.posts()).toHaveLength(0);
    const confirm = sent.at(-1)!;
    expect(confirm.html).toMatch(/Поставить на паузу/);
    expect(confirm.keyboard!.flat().map((b) => b.callback_data)).toEqual([`appr:${p.approvalId}:okc`, `appr:${p.approvalId}:no2`]);
    await TA.handleApprovalCallback(q(`appr:${p.approvalId}:okc`), "1", u, s, p.approvalId, "okc");
    expect(server.posts()).toHaveLength(1);
    expect(answers.at(-1)).toMatch(/Одобрено/);
  });

  it("a budget decision is «Открыть» only in Telegram, even with a forged «ok»", async () => {
    const { server, id } = await setupActions();
    const S = await import("@/lib/ads/actions/service");
    const p = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 1800 });
    const u = await user(OWNER_ID);
    const { sessionFromUser } = await import("@/lib/auth");
    await TA.handleApprovalCallback(q(`appr:${p.approvalId}:okc`), "1", u, await sessionFromUser(u), p.approvalId, "okc");
    await TA.handleApprovalCallback(q(`appr:${p.approvalId}:ok`), "1", u, await sessionFromUser(u), p.approvalId, "ok");
    expect(server.posts()).toHaveLength(0);
    expect(answers.join(" ")).toMatch(/только в панели/);
    // and the service refuses a Telegram approval of a money kind outright
    await expect(AP.decide({ userId: OWNER_ID }, p.approvalId, "approve", { via: "telegram" })).rejects.toThrow(/только на сайте/);
  });
});
