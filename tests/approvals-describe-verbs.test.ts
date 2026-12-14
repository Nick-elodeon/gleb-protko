/** П3: honest verbs (03-spec §4.3): the button names the real effect; a post cannot be recalled; no «Подпись к посту 7». */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { verbsFor } from "@/lib/approvals/verbs";
import { postName } from "@/lib/approvals/describe";

useTestEnv();
vi.mock("@/lib/queue", () => ({
  Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post" },
  enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(),
}));

describe("verbsFor: pure", () => {
  it("post.publish with Instagram: names the platform and the time; cancel until the minute before; after it went out only by hand", () => {
    const v = verbsFor("post.publish", { instagram: true, slotLabel: "завтра 12:00", cancelUntil: "11:59" });
    expect(v.type).toBe("yesno");
    expect(v.yes).toBe("Одобрить и выложить в Instagram завтра 12:00");
    expect(v.undo).toBe("Отменить можно до 11:59, после выхода только вручную в Instagram.");
    expect(v.irreversible).toBe(true);
  });
  it("post.publish without Instagram is a «do it yourself» card", () => {
    const v = verbsFor("post.publish", { instagram: false });
    expect(v).toMatchObject({ type: "manual", yes: "Опубликуйте сами: пакет готов", manualPrimary: "Скачать пакет" });
  });
  it("ads.* with read-only access is manual and points to Ads Manager; with write access it is a normal card", () => {
    const m = verbsFor("ads.pause", { adsWrite: false, name: "Lunch offer" });
    expect(m.type).toBe("manual");
    expect(m.yes).toBe("Поставьте на паузу «Lunch offer» в Ads Manager");
    expect(m.manualPrimary).toBe("Открыть Ads Manager");
    expect(m.effect).toMatch(/только право чтения Meta/);
    const y = verbsFor("ads.pause", { adsWrite: true, name: "Lunch offer" });
    expect(y.type).toBe("yesno");
    expect(y.undo).toMatch(/1 тап/);
  });
  it("«Сделайте сами» по рекламе: ссылка на нужный кабинет, подпись «Поставьте на паузу»", () => {
    const g = verbsFor("ads.pause", { adsWrite: false, name: "Search brand", cabinet: "google" });
    expect(g).toMatchObject({ type: "manual", yes: "Поставьте на паузу «Search brand» в Google Ads", manualPrimary: "Открыть Google Ads", undo: "Сделайте в Google Ads и нажмите «Сделано»." });
    expect(g.effect).not.toMatch(/Meta/);
    expect(verbsFor("ads.budget", { adsWrite: false, name: "Reels" }).yes).toBe("Сделайте в Ads Manager: «Reels»");
  });
  it("lab.decision: подпись «Да» зависит от решения", () => {
    expect(verbsFor("lab.decision", { name: "карусель с ценой", decision: "scale" }).yes).toBe("Оставить «карусель с ценой» везде");
    expect(verbsFor("lab.decision", { name: "карусель с ценой", decision: "iterate" }).yes).toBe("Доработать «карусель с ценой»");
    expect(verbsFor("lab.decision", { name: "карусель с ценой", decision: "kill" }).yes).toBe("Убрать «карусель с ценой»");
    expect(verbsFor("lab.decision", { name: "x", decision: "kill" }).effect).not.toBe(verbsFor("lab.decision", { name: "x", decision: "scale" }).effect);
    expect(verbsFor("lab.decision", { name: "x", decision: "kill" }).undo).toMatch(/Что попробовать/);
  });
  it("КП: что будет и отмена не повторяют друг друга", () => {
    const q = verbsFor("quote.send", { amount: "2 300 €" });
    expect(q.undo).toBe("Отправленное вернуть нельзя.");
    expect(q.undo).not.toContain(q.effect);
  });
  it("message.send without a sending channel is manual: «Отправите вы»", () => {
    const v = verbsFor("message.send", { to: "Анне" });
    expect(v.type).toBe("manual");
    expect(v.yes).toBe("Одобрить текст ответа Анне");
    expect(v.undo).toMatch(/Отправите вы/);
  });
  it("quote.send and campaign.send say that it cannot be returned", () => {
    expect(verbsFor("quote.send", { amount: "2 300 €" })).toMatchObject({ yes: "Отправить предложение на 2 300 € клиенту", undo: "Отправленное вернуть нельзя.", irreversible: true });
    const c = verbsFor("campaign.send", { recipients: 48 });
    expect(c.yes).toBe("Отправить рассылку 48 клиентам");
    expect(c.irreversible).toBe(true);
  });
  it("content.plan: the post count and the honest «каждый пост спросит отдельно»", () => {
    const v = verbsFor("content.plan", { count: 5 });
    expect(v.yes).toBe("Одобрить план: 5 постов на неделю");
    expect(v.undo).toMatch(/каждый пост спросит отдельно/i);
  });
  it("irreversible kinds say so before the tap; month.close and data.delete too", () => {
    for (const k of ["quote.send", "campaign.send", "month.close", "data.delete"]) expect(verbsFor(k).undo).toMatch(/нельзя|только вручную/);
  });
  it("tips fit the «?» limit", () => {
    for (const k of ["post.publish", "ads.pause"]) { const m = verbsFor(k, { instagram: true, adsWrite: false }).more; if (m) expect(m.length).toBeLessThanOrEqual(240); }
  });
});

describe("postName: never «Пост 7»", () => {
  it("first line of the caption, else slide 1 headline, else the brief", () => {
    expect(postName({ caption: "\n  Кухня в Иманте: до и после\nвторая строка" })).toBe("Кухня в Иманте: до и после");
    expect(postName({ caption: "", composition: { slides: [{ copy: { headline: "Холод бодрит" } }] } })).toBe("Холод бодрит");
    expect(postName({ caption: "", brief: "Акция на абонементы" })).toBe("Акция на абонементы");
    expect(postName({ caption: "" })).toBe("без названия");
    expect(postName({ caption: "x".repeat(200) }).length).toBeLessThanOrEqual(40);
  });
});

describe("describePost (database)", () => {
  let dbm: typeof import("@/lib/db");
  let desc: typeof import("@/lib/approvals/describe");
  beforeAll(async () => { dbm = await import("@/lib/db"); await resetDb(); desc = await import("@/lib/approvals/describe"); });
  afterAll(async () => { await dbm.db().execute(sql`truncate posts, assets, social_connections restart identity cascade`); });

  it("title has the post name and the real verb; a post is not reversible; the title is ≤90 chars", async () => {
    const D = dbm.db(), S = dbm.schema;
    const [a] = await D.insert(S.assets).values({ kind: "image", storageKey: "x/y.jpg", mime: "image/jpeg" }).returning();
    const [p] = await D.insert(S.posts).values({ format: "post", language: "ru", caption: "Новая сессия холода\nвторая строка", status: "ready", outputAssetIds: [a.id], business: "polar" }).returning();
    const d = (await desc.describePost(p.id))!;
    expect(d.reversible).toBe(false);
    expect(d.title.length).toBeLessThanOrEqual(90);
    expect(d.title).toMatch(/«Новая сессия холода»/);
    expect(d.title).not.toMatch(/Подпись к посту|Пост \d/);
    expect(d.title).toMatch(/^(Опубликовать «.*» в Instagram|Опубликуйте сами: «.*» \(пакет готов\))$/);
    expect(d.preview.name).toBe("Новая сессия холода");
  });

  it("a post without files has the unmet condition (the feed will keep it out)", async () => {
    const D = dbm.db(), S = dbm.schema;
    const [p] = await D.insert(S.posts).values({ format: "post", language: "ru", caption: "Пост без картинок", status: "ready", outputAssetIds: [], business: "polar" }).returning();
    const d = (await desc.describePost(p.id))!;
    const { unmetRequirement } = await import("@/lib/decisions/rank");
    expect(unmetRequirement(d)).toBe("Файлы готовы (0)");
  });
});
