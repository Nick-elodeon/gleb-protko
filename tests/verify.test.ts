/**
 * M3-4 «Проверка эффекта»: 3 and 7 days after an applied action the windows before/after on the campaign give a verdict; it is written
 * to the action, the card and the journal; Telegram type 5; `worse` → a card «Вернуть как было?»; 7 days `better`/`worse` → a lesson
 * candidate (owner decides). Acceptance: every applied card has a 7-day verdict.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { OWNER_ID } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db"), V: typeof import("@/lib/ads/actions/verify"), J: typeof import("@/lib/ads/actions/journal"), mut: typeof import("@/lib/mutate");
const D = () => dbm.db();
const NOW = new Date("2026-11-18T09:00:00Z");
const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => { dbm = await import("@/lib/db"); V = await import("@/lib/ads/actions/verify"); J = await import("@/lib/ads/actions/journal"); mut = await import("@/lib/mutate"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  await D().insert(dbm.schema.users).values({ id: OWNER_ID, email: "o@t.l", name: "Owner", passwordHash: "x", role: "owner", job: "owner" });
});

/** campaign c1: `cplBefore` € per lead before `at`, `cplAfter` after; 30 € a day, every day ±10 days. */
async function stats(at: string, cplBefore: number, cplAfter: number) {
  const rows = [];
  for (let i = -10; i <= 10; i++) {
    if (i === 0) continue;
    const d = dayAdd(at, i);
    const cpl = i < 0 ? cplBefore : cplAfter;
    rows.push({ platform: "meta" as const, accountId: "act_111", level: "ad" as const, objectExternalId: "a1", campaignExternalId: "c1", business: "polar" as const, date: d, source: "api" as const, spendCents: 3000, impressions: 3000, clicks: 60, leads: Math.round(30 / cpl), currency: "EUR" });
  }
  await D().insert(dbm.schema.adsStatsDaily).values(rows);
}

async function applied(executedAt: Date, cardId: string | null = null) {
  const a = await mut.withTx((tx) => J.insertAction(tx, {
    business: "polar", platform: "meta", accountId: "act_111", kind: "budget", targetLevel: "campaign", targetExternalId: "c1", campaignExternalId: "c1",
    before: { budgetDailyCents: 3000 }, after: { budgetDailyCents: 2400 }, requestKey: `k:${Math.random()}`, requestHash: "h", initiator: "user", requestedBy: OWNER_ID, status: "ok", cardId, createdAt: executedAt,
  }));
  await D().update(dbm.schema.adsActions).set({ executedAt }).where(eq(dbm.schema.adsActions.id, a.id));
  return a;
}

async function mkCard() {
  const [c] = await D().insert(dbm.schema.marketingCards).values({
    business: "polar", ruleKey: "G3", objectPlatform: "meta", objectExternalId: "c1", title: "Цена заявки хуже цели", evidence: { window: { from: "2026-11-01", to: "2026-11-07" }, facts: [], sufficiency: "enough" },
    proposal: { action: "Снизить бюджет", kind: "budget" }, status: "applied", dedupeKey: "d", shownOn: "2026-11-08", expiresAt: new Date("2026-11-15"),
  }).returning();
  return c;
}

describe("effect check", () => {
  it("3 days: `better` when the campaign became cheaper; the card and the action get the verdict; Telegram type 5", async () => {
    const at = "2026-11-11";
    await stats(at, 10, 5);
    const card = await mkCard();
    const a = await applied(new Date(`${at}T10:00:00Z`), card.id);
    const r = await V.runVerify(new Date("2026-11-14T12:00:00Z"));
    expect(r.checked).toBe(1);
    const [row] = await D().select().from(dbm.schema.adsActions).where(eq(dbm.schema.adsActions.id, a.id));
    expect(row.verify3d).toMatchObject({ days: 3, verdict: "better" });
    expect(row.verify7d).toBeNull();
    const [c] = await D().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, card.id));
    expect((c.verify as Record<string, { verdict: string }>).d3.verdict).toBe("better");
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_result"));
    expect(n).toHaveLength(1);
    expect(n[0].title).toMatch(/через 3 дн\. стало лучше/);
    // a second run is idempotent
    expect((await V.runVerify(new Date("2026-11-14T13:00:00Z"))).checked).toBe(0);
  });

  it("7 days `worse` → a card «Вернуть как было?» and a lesson candidate in «Решения»; the Telegram message opens the panel only", async () => {
    const at = "2026-11-10";
    await stats(at, 5, 15);
    const a = await applied(new Date(`${at}T10:00:00Z`));
    const r = await V.runVerify(NOW);
    expect(r.worse).toBeGreaterThanOrEqual(1);
    const [row] = await D().select().from(dbm.schema.adsActions).where(eq(dbm.schema.adsActions.id, a.id));
    expect(row.verify7d).toMatchObject({ verdict: "worse" });
    const cards = await D().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.ruleKey, "VERIFY_WORSE"));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ title: "Вернуть как было?", actionId: a.id, status: "active" });
    const lessons = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "content.lesson"));
    expect(lessons).toHaveLength(1);
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_result"));
    expect(n.some((x) => /вернуть как было/i.test(x.body ?? "") && (x.actions as { key: string }[]).every((b) => !["revert", "resume", "apply"].includes(b.key)))).toBe(true);
  });

  it("too little data → `too_little_data`, no revert card, no lesson", async () => {
    const a = await applied(new Date("2026-11-10T10:00:00Z"));
    await V.runVerify(NOW);
    const [row] = await D().select().from(dbm.schema.adsActions).where(eq(dbm.schema.adsActions.id, a.id));
    expect(row.verify7d).toMatchObject({ verdict: "too_little_data" });
    expect(await D().select().from(dbm.schema.marketingCards)).toHaveLength(0);
    expect(await D().select().from(dbm.schema.approvals)).toHaveLength(0);
  });

  it("acceptance: every applied card has a 7-day verdict in the journal", async () => {
    await stats("2026-11-05", 8, 8);
    const cards = [await mkCard()];
    await applied(new Date("2026-11-05T10:00:00Z"), cards[0].id);
    await V.runVerify(NOW);
    const journal = await V.decisionJournal(["polar"]);
    const withCards = journal.filter((j) => j.cardId);
    expect(withCards.length).toBe(1);
    expect(withCards.every((j) => j.verify7d && j.verify3d)).toBe(true);
  });
});
