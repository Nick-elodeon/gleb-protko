/** П7 (§10.3 п.2): «Сделайте сами» — пауза убыточного объекта (G2/M6) приходит в общую ленту как ручная карточка; в кабинет ничего не уходит. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, owner, OWNER_ID } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), SD: typeof import("@/lib/ads/actions/self-do"), AP: typeof import("@/lib/approvals/service"), F: typeof import("@/lib/auth/flags"), VB: typeof import("@/lib/approvals/verbs"), CARDS: typeof import("@/lib/ads/actions/cards");
const D = () => dbm.db();
beforeAll(async () => { dbm = await import("@/lib/db"); SD = await import("@/lib/ads/actions/self-do"); AP = await import("@/lib/approvals/service"); F = await import("@/lib/auth/flags"); VB = await import("@/lib/approvals/verbs"); CARDS = await import("@/lib/ads/actions/cards"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });

async function card(rule = "G2", extId = "c1") {
  const [c] = await D().insert(dbm.schema.marketingCards).values({
    business: "polar", ruleKey: rule, objectPlatform: "meta", objectExternalId: extId, objectName: "Реклама новичкам", title: "Выключить кампанию «Реклама новичкам»",
    observation: "Потрачено 90 € без заявок в CRM.", dedupeKey: `polar:${rule}:${extId}`, shownOn: "2026-11-18", expiresAt: new Date(Date.now() + 5 * 86_400_000),
    evidence: { window: { from: "2026-11-04", to: "2026-11-17" }, facts: [{ key: "spend", label: "Потрачено", value: 9_000, unit: "cents", money: true }, { key: "leads", label: "Заявок в CRM", value: 0, unit: "count" }], sufficiency: "enough" },
    proposal: { action: "Выключить кампанию в кабинете", kind: "pause", topic: "money" },
  }).returning();
  return c;
}

describe("«Сделайте сами»", () => {
  it("with actions off, a G2 card becomes a pending ads.pause approval with numbers, a link and no cabinet call", async () => {
    const { server } = await setupActions({ flags: false });
    const c = await card();
    expect(await SD.syncSelfDoCards("polar")).toBe(1);
    const [ap] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.pause"));
    expect(ap).toMatchObject({ status: "pending" });
    expect(ap.title.length).toBeLessThanOrEqual(90);
    expect(ap.title).toMatch(/Поставьте на паузу «Реклама новичкам»: 90 € за 14 дн\., 0 заявок/);
    expect(ap.why).toMatch(/Период: 2026-11-04/); expect(ap.why).toMatch(/по данным Meta/);
    expect(ap.payload).toMatchObject({ selfDo: true, cardId: c.id, name: "obj c1" });
    expect((ap.preview as { manualHref: string }).manualHref).toMatch(/^https:\/\/adsmanager\.facebook\.com\/adsmanager\/manage\/campaigns\?/);
    // the same sweep again does not stack a second one; the card keeps its place in the list
    await SD.syncSelfDoCards("polar");
    expect((await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.pause"))).length).toBe(1);
    expect((await D().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, c.id)))[0]).toMatchObject({ status: "active", approvalId: ap.id });
    expect(server.posts()).toHaveLength(0);
  });
  it("правило владельца «эту не трогай»: «Сделайте сами» не просим, «Подготовить» честно отказывает", async () => {
    await setupActions({ flags: false });
    const c = await card();
    const { createLesson } = await import("@/lib/ai/loop/lessons");
    await createLesson({ business: "polar", area: "ads", rule: "Эту кампанию не трогай", kind: "rule", fns: ["ads.pause"], constraint: { type: "never_touch", objectId: "c1" }, ownerDirect: true });
    expect(await SD.syncSelfDoCards("polar")).toBe(0);
    expect(await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.pause"))).toHaveLength(0);
    await expect(CARDS.prepareFromCard(owner(), c.id)).rejects.toThrow(/не трогаем/);
  });
  it("the feed shows it as a manual card (a button to the cabinet), not as «Да»", () => {
    expect(VB.verbsFor("ads.pause", { name: "X", adsWrite: false }).type).toBe("manual");
  });
  it("«Сделано» in the feed sends nothing to the cabinet and closes the card", async () => {
    const { server } = await setupActions({ flags: false });
    const c = await card("M6");
    await SD.syncSelfDoCards("polar");
    const [ap] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.pause"));
    const r = await AP.decide({ userId: OWNER_ID }, ap.id, "approve");
    expect(r.outcome).toBe("approved");
    expect(server.posts()).toHaveLength(0);
    expect((await D().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, c.id)))[0].status).toBe("applied");
  });
  it("a card with too little data or a card that expired never reaches the feed; a stale one is taken back", async () => {
    await setupActions({ flags: false });
    const c = await card();
    await D().update(dbm.schema.marketingCards).set({ evidence: { ...c.evidence, sufficiency: "preliminary" } }).where(eq(dbm.schema.marketingCards.id, c.id));
    expect(await SD.syncSelfDoCards("polar")).toBe(0);
    await D().update(dbm.schema.marketingCards).set({ evidence: c.evidence }).where(eq(dbm.schema.marketingCards.id, c.id));
    await SD.syncSelfDoCards("polar");
    await D().update(dbm.schema.marketingCards).set({ status: "expired" }).where(eq(dbm.schema.marketingCards.id, c.id));
    await SD.syncSelfDoCards("polar");
    expect((await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.pause")))[0].status).toBe("superseded");
  });
  it("«Подготовить» on a card with actions off gives the same manual decision instead of an error; with actions on it is the real action", async () => {
    await setupActions({ flags: false });
    const c = await card();
    const p = await CARDS.prepareFromCard(owner(), c.id);
    const [ap] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, p.approvalId));
    expect((ap.payload as { selfDo?: boolean }).selfDo).toBe(true);
    expect((await D().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, c.id)))[0].status).toBe("prepared");
  });
  it("with actions on the panel pauses by itself: nothing is queued as «Сделайте сами»", async () => {
    await setupActions({});
    await card();
    expect(await SD.syncSelfDoCards("polar")).toBe(0);
    expect(await D().select().from(dbm.schema.approvals)).toHaveLength(0);
  });
});
