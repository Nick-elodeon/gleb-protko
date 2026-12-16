/** Acceptance fixes of wave 1 on a database: card words, one counter everywhere, one definition of «Новые заявки». */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({
  Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post" },
  enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn(),
}));

let dbm: typeof import("@/lib/db");
let ap: typeof import("@/lib/approvals");
let mut: typeof import("@/lib/mutate");
let auth: typeof import("@/lib/auth");
let tf: typeof import("@/lib/decisions/today-feed");
let feed: typeof import("@/lib/decisions/feed");
let N: typeof import("@/lib/numbers");
let iv: typeof import("@/lib/messaging/inbox-views");
const D = () => dbm.db();
const S = () => dbm.schema;
const MIN = 60_000;

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  mut = await import("@/lib/mutate"); ap = await import("@/lib/approvals"); auth = await import("@/lib/auth");
  tf = await import("@/lib/decisions/today-feed"); feed = await import("@/lib/decisions/feed");
  N = await import("@/lib/numbers"); iv = await import("@/lib/messaging/inbox-views");
});
const CLEAN = sql`truncate approvals, users, tasks, notifications, audit_log, domain_events, settings, posts, post_events, assets, integration_credentials, social_connections, publication_deliveries, conversations, messages, deals, contacts restart identity cascade`;
afterAll(async () => { await D().execute(CLEAN); });
let owner: Awaited<ReturnType<typeof auth.sessionFromUser>>;
beforeEach(async () => {
  await D().execute(CLEAN);
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  owner = await auth.sessionFromUser(u);
});

const ask = async (kind: string, over: Record<string, unknown> = {}) => {
  const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: kind as never, entity: null, title: `t-${kind}`, payload: {}, risk: "low", requestedBy: null, dedupeKey: `${kind}:${Math.random()}`, ...over }));
  await D().update(S().approvals).set({ createdAt: new Date(Date.now() - 20 * MIN) }).where(eq(S().approvals.id, a.id));
  return a;
};
const post = async (over: Partial<typeof dbm.schema.posts.$inferInsert> = {}) => {
  const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: "x/y.jpg", mime: "image/jpeg" }).returning();
  const [p] = await D().insert(S().posts).values({ format: "post", language: "ru", caption: "Кухня в Иманте\nдо и после", status: "ready", outputAssetIds: [a.id], business: "homestory", ...over }).returning();
  return p;
};

describe("defect 2: no raw «task.stuck» on a card", () => {
  it("task.stuck card: human topic, a verb on «Да», a real «Что будет»", async () => {
    await ask("task.stuck", { title: "Предложить пакет на 6 человек Андрею", business: "homestory" });
    const [c] = (await tf.buildTodayFeed(owner)).cards;
    expect(c.model.topic).toBe("Застрявшая задача");
    expect(c.model.yesLabel).not.toBe("Да");
    expect(c.model.yesLabel).not.toMatch(/[a-z]+\.[a-z]+/i);
    expect(c.model.effect).not.toMatch(/Решение будет выполнено/);
    expect(JSON.stringify(c.model)).not.toMatch(/task\.stuck(?!")/); // the kind id itself stays in `kind`, nowhere in the words
    expect(c.model.title).toBe("Предложить пакет на 6 человек Андрею");
  });
  it("a raw key as a title is replaced by the human label", async () => {
    await ask("task.stuck", { title: "task.stuck" });
    const [c] = (await tf.buildTodayFeed(owner)).cards;
    expect(c.model.title).toBe("Застрявшая задача");
  });
});

describe("defect 4: «Ждёт вас», «ИИ за сутки — ждёт шага» and the menu badge are ONE number", () => {
  it("counts only what can be decided now; the rest is shown apart", async () => {
    await post(); await post({ caption: "Старый без файлов", outputAssetIds: [] }); await post({ caption: "Ещё без файлов", outputAssetIds: [] });
    await ask("task.stuck", { title: "Задача" });
    const f = await tf.buildTodayFeed(owner);
    expect(f.cards).toHaveLength(2);
    expect(f.blocked).toHaveLength(2);
    expect(await feed.decisionsCount(owner, { hideUnmet: true })).toBe(f.cards.length);
    // the old definition counted the not-ready ones too (the badge showed 4 above «Всё решено»)
    expect(await feed.decisionsCount(owner)).toBeGreaterThan(f.cards.length);
  });
});

// 16.12 (Main.dc.html): «Новые» в /inbox — диалоги, чья заявка ждёт «Принять» (inbox-routing.test.ts); «Сегодня» считает людей, как раньше.
describe("defect 5: «Новые заявки» on «Сегодня» count people with a conversation", () => {
  it("a Meta form lead (contact + conversation, even without a deal) is counted; the chip and the list use the same people", async () => {
    const now = new Date();
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(now);
    const mk = async (name: string, withDeal: boolean, business: "polar" | "homestory" = "polar") => {
      const [c] = await D().insert(S().contacts).values({ name, businesses: withDeal ? [business] : [], createdAt: new Date(now.getTime() - 3_600_000) } as never).returning();
      await D().insert(S().conversations).values({ business, channel: "instagram", externalId: `x-${name}`, contactId: c.id, unread: 1, slaDueAt: new Date(now.getTime() + 3_600_000) } as never);
      if (withDeal) await D().insert(S().deals).values({ business, contactId: c.id, title: "d", stage: "new", source: "meta_lead" as never });
      return c;
    };
    await mk("Ирина", true); await mk("Anna", false);
    const line = await N.ownerLine(owner, today, { business: "polar" });
    const chips = await iv.inboxChipCounts(["polar"], null);
    expect(line.leads!.value).toBe(2);
    expect(chips.unread).toBe(2); // оба ждут ответа; заявок «Принять» здесь нет (диалоги вставлены напрямую)
    expect(chips.new).toBe(0);
  });
});
