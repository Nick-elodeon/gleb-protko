/**
 * M1-9: names of campaigns, groups, audiences and UTM (state dictionary; `offer` only from the neutral list), and the connection of the
 * post linter to approval: «лечит» in a Polar post does not reach the approval; a warn needs the owner's reason and evidence link.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { lintName, NEUTRAL_OFFERS } from "@/lib/marketing/creative/lint";
import { seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

describe("names (pure)", () => {
  it("normal names pass", () => {
    for (const [k, n] of [["campaign", "Polar | Запись | LV | 2026-11"], ["group", "Рига 25-45 интересы: сауна"], ["audience", "Lookalike 1% клиенты"], ["utm", "utm_campaign=polar_booking_lv"], ["campaign", "HomeStory | Замер | больше трафика"]] as const)
      expect(lintName(k, n), n).toEqual([]);
  });
  it("a state or health word in a name is a block, in all three languages and every kind", () => {
    const cases: [Parameters<typeof lintName>[0], string, string][] = [
      ["campaign", "Для людей с депрессией", "депрессией"], ["audience", "Диабет 2 типа", "диабет"], ["group", "Бессонница | Рига", "бессонница"],
      ["campaign", "Anxiety relief", "anxiety"], ["audience", "People with diabetes", "diabetes"], ["utm", "utm_content=insomnia", "insomnia"],
      ["campaign", "Depresija un trauksme", "depresija"], ["audience", "Cilvēki ar aptaukošanos", "aptaukošanos"], ["campaign", "Лечит боль", "лечит"],
    ];
    for (const [k, n, term] of cases) { const f = lintName(k, n); expect(f.length, n).toBeGreaterThan(0); expect(f.every((x) => x.level === "block"), n).toBe(true); expect(f.map((x) => x.term).join(" ")).toContain(term.slice(0, 5)); }
  });
  it("exceptions hold in names too: «больше», «health»", () => {
    expect(lintName("campaign", "Больше клиентов")).toEqual([]);
    expect(lintName("campaign", "Healthy Home | Retarget")).toEqual([]);
  });
  it("offer: a neutral value passes, an invented one warns", () => {
    for (const o of NEUTRAL_OFFERS) expect(lintName("utm", `utm_campaign=x&offer=${o}`), o).toEqual([]);
    const f = lintName("utm", "utm_campaign=x&offer=minus10kg");
    expect(f).toHaveLength(1); expect(f[0]).toMatchObject({ code: "LINT_NAME_OFFER", level: "warn", term: "minus10kg" });
    expect(lintName("campaign", "Polar | offer:intro")).toEqual([]);
  });
});

describe("posts: approval and confirmation (database)", () => {
  let dbm: typeof import("@/lib/db"); let posts: typeof import("@/lib/posts"); let pl: typeof import("@/lib/marketing/creative/post-lint"); let desc: typeof import("@/lib/approvals/describe");
  let u: Awaited<ReturnType<typeof seedUsers>>;
  beforeAll(async () => { dbm = await import("@/lib/db"); posts = await import("@/lib/posts"); pl = await import("@/lib/marketing/creative/post-lint"); desc = await import("@/lib/approvals/describe"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => { await resetDb(); u = await seedUsers(); });
  const mk = async (caption: string, business: "polar" | "homestory" = "polar", extra: Record<string, unknown> = {}) => {
    const [p] = await dbm.db().insert(dbm.schema.posts).values({ business, format: "post", status: "ready", caption, outputAssetIds: ["00000000-0000-4000-8000-000000000001"], ...extra } as never).returning();
    return p;
  };

  it("«лечит» in a Polar post: approvePost refuses before anything is scheduled", async () => {
    const p = await mk("Ледяная вода лечит депрессию.");
    await expect(posts.approvePost(p.id, "now")).rejects.toThrow(/не прошёл проверку.*лечени/s);
    expect((await posts.getPost(p.id)).status).toBe("ready");
  });
  it("the approval card shows the finding as a failed check", async () => {
    const p = await mk("Ледяная вода лечит депрессию.");
    const d = await desc.describePost(p.id);
    expect(d!.checks.some((c) => !c.ok && /Стоп: Обещание лечения/.test(c.label))).toBe(true);
    expect(d!.risk).toBe("medium");
    const clean = await desc.describePost((await mk("Утро в клубе. Вода 3 °C.")).id);
    expect(clean!.checks.some((c) => /Стоп|Проверьте/.test(c.label))).toBe(false);
  });
  it("a block cannot be confirmed, even by the owner", async () => {
    const p = await mk("Ледяная вода лечит депрессию.");
    const term = pl.lintPostRow(p)[0].term;
    await expect(pl.ackLint(u.owner, p.id, { ruleCode: "LINT_HEALTH_PROMISE", term, reason: "Врач разрешил так писать", evidenceUrl: "https://example.com/doc" })).rejects.toMatchObject({ httpStatus: 422 });
  });
  it("a warn: stops Polar until the owner confirms with a reason and a link; a changed wording needs a new confirmation", async () => {
    const p = await mk("Купель укрепляет иммунитет.");
    const f = pl.lintPostRow(p)[0];
    expect(f).toMatchObject({ code: "LINT_HEALTH_CLAIM", level: "warn" });
    await expect(pl.assertPostLint(p)).rejects.toThrow(/подтвердите/);
    const ack = (o: Partial<{ reason: string; evidenceUrl: string }> = {}) => pl.ackLint(u.owner, p.id, { ruleCode: f.code, term: f.term, reason: "Исследование университета о холодовой адаптации", evidenceUrl: "https://example.com/study", ...o });
    await expect(ack({ reason: "ок" })).rejects.toMatchObject({ httpStatus: 422 });
    await expect(ack({ evidenceUrl: "нет ссылки" })).rejects.toMatchObject({ httpStatus: 422 });
    await expect(pl.ackLint(u.mgrPolar, p.id, { ruleCode: f.code, term: f.term, reason: "Исследование университета", evidenceUrl: "https://example.com/s" })).rejects.toMatchObject({ status: 403 });
    await ack();
    await expect(pl.assertPostLint(p)).resolves.toBeUndefined();
    expect((await dbm.db().select().from(dbm.schema.marketingLintAcks).where(eq(dbm.schema.marketingLintAcks.entityId, p.id)))[0]).toMatchObject({ ackedBy: u.owner.userId, evidenceUrl: "https://example.com/study" });
    // the text changes → a different wording → no longer confirmed
    const changed = { ...p, caption: "Купель повышает иммунитет." };
    await expect(pl.assertPostLint(changed)).rejects.toThrow(/подтвердите/);
  });
  it("HomeStory: a superlative is shown, not stopped", async () => {
    const p = await mk("Лучшие шторы в Риге.", "homestory");
    await expect(pl.assertPostLint(p)).resolves.toBeUndefined();
    expect(pl.lintPostRow(p)[0].level).toBe("warn");
  });
  it("a post of another business is not found for the confirmation", async () => {
    const p = await mk("Купель укрепляет иммунитет.");
    await expect(pl.ackLint(u.mgrHs, p.id, { ruleCode: "LINT_HEALTH_CLAIM", term: "x", reason: "Достаточно длинная причина", evidenceUrl: "https://a.bc" })).rejects.toThrow(/не найден/);
  });
  it("music: a reel without an answer shows a check; library music in the post is only a hint", async () => {
    const r = await mk("Тишина и вода.", "polar", { format: "reel" });
    expect(pl.lintPostRow(r).map((f) => f.code)).toEqual(["LINT_MUSIC"]);
    const ok = await mk("Тишина и вода.", "polar", { format: "reel", music: "own" });
    expect(pl.lintPostRow(ok)).toEqual([]);
    expect(pl.lintPostRow({ ...ok, music: "library" }, { forAd: true })[0].level).toBe("block");
  });
});
