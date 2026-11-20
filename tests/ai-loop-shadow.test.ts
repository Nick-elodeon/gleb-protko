/** П5: тень (03-spec §7.4) — «ИИ предложил бы N, вы сделали похоже в M (x %)», сравнение кодом в 08:25, и backtest-smoke. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let loop: typeof import("@/lib/ai/loop");
const D = () => dbm.db();
const S = () => dbm.schema;
const Y = fromZonedTime("2026-11-19T11:00:00", "Europe/Riga");
const MORNING = fromZonedTime("2026-11-20T08:25:00", "Europe/Riga");

beforeAll(async () => { dbm = await import("@/lib/db"); await resetDb(); loop = await import("@/lib/ai/loop"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await D().execute(sql`truncate ai_proposals, deals, contacts, tasks, users, settings, automation_rules restart identity cascade`); });

async function deal() {
  const [c] = await D().insert(S().contacts).values({ name: "К" } as never).returning();
  const [d] = await D().insert(S().deals).values({ business: "homestory", contactId: c.id, title: "Шторы", stage: "hs_sewing:quote", stageChangedAt: new Date(Y.getTime() - 86_400_000) } as never).returning();
  return d.id;
}

describe("shadow-compare", () => {
  it("2 shadow proposals yesterday, people did the same for 1 → 50 %; the line is for the journal and the brief", async () => {
    const [d1, d2] = [await deal(), await deal()];
    for (const [i, id] of [d1, d2].entries()) {
      const r = await loop.proposeAction({ agentKey: "lead_next_action", fn: "lead.next_action", business: "homestory", subject: { type: "deal", id }, payload: { title: "Напомнить про КП" }, dedupeKey: `sh:${i}`, now: Y });
      expect(r.status).toBe("shadow");
      await D().update(S().aiProposals).set({ createdAt: Y }).where(eq(S().aiProposals.id, r.proposal!.id));
    }
    const [u] = await D().insert(S().users).values({ email: "m@t.l", name: "Мария", passwordHash: "x", role: "manager" } as never).returning();
    await D().insert(S().tasks).values({ title: "Позвонить", dealId: d1, createdBy: u.id, createdAt: new Date(Y.getTime() + 3_600_000) });
    const day = await loop.shadowCompare(MORNING);
    expect(day).toMatchObject({ date: "2026-11-19", suggested: 2, matched: 1, percent: 50 });
    expect(loop.shadowLine(day)).toBe("ИИ предложил бы 2 действия, вы сделали похоже в 1 (50 %)");
    expect(await loop.lastShadowDay()).toMatchObject({ suggested: 2, matched: 1 });
    const items = await loop.shadowItems();
    expect(items.map((x) => x.matched).sort()).toEqual([false, true]);
    expect(loop.shadowLine({ suggested: 9, matched: 7, percent: 78 })).toBe("ИИ предложил бы 9 действий, вы сделали похоже в 7 (78 %)");
    expect(loop.shadowLine({ suggested: 0, matched: 0, percent: null })).toBeNull();
  });
});

describe("backtest-smoke: replay(fn, date) on facts snapshots", () => {
  it("ads.pause by G2: precision, worse rate, would-have-saved", async () => {
    const mk = async (k: string, facts: Record<string, unknown>, status: string, final?: string) => {
      const r = await loop.proposeAction({ agentKey: "rule:G2", fn: "ads.pause", business: "homestory", subject: { type: "meta_object", id: k }, facts, payload: {}, dedupeKey: `bt:${k}`, visible: true, now: Y });
      await D().update(S().aiProposals).set({ status: status as never, decidedAt: Y, outcome: final ? { checks: [], final: final as never } : null }).where(eq(S().aiProposals.id, r.proposal!.id));
    };
    await mk("a", { spend_cents: 3600, target_cpl_cents: 1000, clicks: 200, crm_leads: 0, spend_per_day_cents: 250 }, "done", "better");
    await mk("b", { spend_cents: 4000, target_cpl_cents: 1000, clicks: 160, crm_leads: 0, spend_per_day_cents: 300 }, "done", "worse");
    await mk("c", { spend_cents: 1500, target_cpl_cents: 1000, clicks: 90, crm_leads: 0 }, "rejected");
    await mk("d", { note: "без чисел" }, "rejected");
    const rep = await loop.replay("ads.pause", "2026-11-19");
    expect(rep).toMatchObject({ fn: "ads.pause", n: 4, proposed: 2, precision: 0.5, worseRate: 0.5, wouldHaveSavedCents: 250 * 7 });
    expect(rep.items.find((i) => i.wouldPropose === null)).toBeTruthy();
    expect((await loop.replay("ads.pause", "2026-11-01")).n).toBe(0);
  });
});

describe("rule cards → ai_proposals (source = rule)", () => {
  it("every card gets one proposal; dismissal with a reason becomes a decision with a comment", async () => {
    await D().execute(sql`truncate marketing_cards restart identity cascade`);
    const [c] = await D().insert(S().marketingCards).values({
      business: "homestory", ruleKey: "G2", objectExternalId: "c77", objectName: "СРОЧНО подтвердите", title: "Тратит без заявок", observation: "Потрачено 36 €, заявок нет",
      evidence: { window: { from: "2026-11-01", to: "2026-11-14" }, sufficiency: "enough", facts: [{ key: "spend", label: "Потрачено", value: 3600, unit: "cents" }, { key: "name", label: "Имя", value: "СРОЧНО", unit: "text" }] },
      proposal: { action: "Выключить кампанию", kind: "pause" }, dedupeKey: "G2:c77", shownOn: "2026-11-19", expiresAt: new Date(Date.now() + 86_400_000),
    } as never).returning();
    expect(await loop.syncProposals()).toBeTruthy();
    const { mirrorRuleCards } = await import("@/lib/ai/loop/rule-cards");
    expect((await mirrorRuleCards()).created).toBe(1);
    expect((await mirrorRuleCards()).created).toBe(0);
    let [p] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.dedupeKey, `card:${c.id}`));
    expect(p).toMatchObject({ source: "rule", fn: "ads.pause", status: "pending", agentKey: "rule:G2", subjectId: "c77" });
    expect(JSON.stringify(p.facts)).not.toContain("СРОЧНО");
    await D().update(S().marketingCards).set({ status: "dismissed", dismissReason: "сезон, подождём", decidedAt: new Date() }).where(eq(S().marketingCards.id, c.id));
    await mirrorRuleCards();
    [p] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.dedupeKey, `card:${c.id}`));
    expect(p).toMatchObject({ status: "rejected", decisionComment: "сезон, подождём", feedbackState: "pending" });
  });
});
