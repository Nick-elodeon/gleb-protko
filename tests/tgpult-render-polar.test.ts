/** S7 (03-spec §8): в Telegram нет имени и текста клиента Polar; текст клиента HomeStory ≤120 знаков без ссылок; новый вид карточки по умолчанию скрыт. */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let render: typeof import("@/lib/tgpult/render");
let pii: typeof import("@/lib/tgpult/pii");
let npii: typeof import("@/lib/notify/pii");
const D = () => dbm.db();
const S = () => dbm.schema;
type View = Parameters<typeof import("@/lib/tgpult/render")["renderApproval"]>[0];
const NAME = "Анна Петрова", TEXT = "У меня болит спина, можно ли в купель? Мой номер +371 29 123 456";

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  render = await import("@/lib/tgpult/render"); pii = await import("@/lib/tgpult/pii"); npii = await import("@/lib/notify/pii");
});
afterAll(async () => { await dbm.closeDb(); });

const view = (over: Partial<View>): View => ({ id: "a1", kind: "message.send", title: `Ответ клиенту ${NAME}: ${TEXT}`, summary: TEXT, risk: "low", amountCents: null, authorId: null, business: "polar", status: "pending", telegramButtons: true, ...over } as View);
const flat = (m: { html: string; keyboard: unknown }) => `${m.html}\n${JSON.stringify(m.keyboard)}`;

describe("карточка решения в Telegram", () => {
  it("Polar, ответ клиенту: ни имени, ни текста, ни номера; общая строка по теме и ссылка в панель", () => {
    for (const locale of ["ru", "lv"] as const) {
      const m = render.renderApproval(view({}), { locale });
      expect(flat(m)).not.toMatch(/Анна|Петрова|спина|купель|29 123|371/);
      expect(m.html).toMatch(/Polar/);
    }
    const ru = render.renderApproval(view({}), { openOnly: true });
    expect(JSON.stringify(ru.keyboard)).toContain("url");
    expect(JSON.stringify(ru.keyboard)).not.toMatch(/appr:a1:ok/);
  });

  it("Polar без бизнеса или «оба»: тоже общая строка, но без слова Polar", () => {
    const t = pii.safeTexts({ business: null, kind: "message.send", title: TEXT });
    expect(t).toMatchObject({ hidden: true });
    expect(t.title).not.toMatch(/спина|Polar/);
  });

  it("неизвестный вид у Polar скрыт по умолчанию (белый список); пост и реклама показываются", () => {
    expect(pii.safeTexts({ business: "polar", kind: "brand.new.kind", title: NAME }).hidden).toBe(true);
    expect(pii.safeTexts({ business: "polar", kind: "post.publish", title: "Пост про ритуал" })).toMatchObject({ hidden: false, title: "Пост про ритуал" });
    expect(pii.safeTexts({ business: "polar", kind: "ads.budget", title: "Бюджет рекламы" }).hidden).toBe(false);
  });

  it("HomeStory: текст клиента ≤120 знаков и без ссылок", () => {
    const long = `Хочу кухню ${"очень длинный текст ".repeat(20)} https://evil.example/x`;
    const m = render.renderApproval(view({ business: "homestory", title: long, summary: long }));
    expect(m.html).not.toMatch(/https?:\/\/evil/);
    const t = pii.safeTexts({ business: "homestory", kind: "message.send", title: long, summary: long });
    expect(t.title.length).toBeLessThanOrEqual(pii.MAX_CLIENT_TEXT);
    expect(t.summary!.length).toBeLessThanOrEqual(pii.MAX_CLIENT_TEXT);
    expect(t.title).toMatch(/…$/);
  });
});

describe("уведомления в Telegram (telegramSafe)", () => {
  const note = (over: Record<string, unknown>) => ({ id: "n1", userId: "u", kind: "x", title: `Сообщение от ${NAME}`, body: TEXT, entityType: "conversation", entityId: null, readAt: null, createdAt: new Date(), ...over }) as never;

  it("разговор Polar: общая строка, пустое тело", async () => {
    const [c] = await D().insert(S().contacts).values({ name: NAME, phone: "+371 29 123 456", businesses: ["polar"] }).returning();
    const [v] = await D().insert(S().conversations).values({ business: "polar", channel: "whatsapp", externalId: "371x1", contactId: c.id }).returning();
    const r = await npii.telegramSafe(note({ entityId: v.id }));
    expect(r.body).toBe("");
    expect(`${r.title}${r.body}`).not.toMatch(/Анна|спина|29 123/);
    expect(r.title).toMatch(/Polar/);
    expect((await npii.telegramSafe(note({ entityId: v.id }), "lv")).title).toMatch(/Polar/);
  });

  it("HomeStory обрезается, задача без клиента проходит как есть, запись Polar (id Altegio) скрыта", async () => {
    const [c] = await D().insert(S().contacts).values({ name: "Иван", businesses: ["homestory"] }).returning();
    const [v] = await D().insert(S().conversations).values({ business: "homestory", channel: "whatsapp", externalId: "371x2", contactId: c.id }).returning();
    const big = "слово ".repeat(80);
    const h = await npii.telegramSafe(note({ entityId: v.id, body: big }));
    expect(h.body.length).toBeLessThanOrEqual(pii.MAX_CLIENT_TEXT);
    const [t] = await D().insert(S().tasks).values({ title: "Заказать ткань", status: "todo" } as never).returning();
    const own = note({ entityType: "task", entityId: t.id, title: "Заказать ткань", body: "до пятницы" });
    expect(await npii.telegramSafe(own)).toMatchObject({ title: "Заказать ткань", body: "до пятницы" });
    const bk = await npii.telegramSafe(note({ entityType: "booking", entityId: "alt-123" }));
    expect(`${bk.title}${bk.body}`).not.toMatch(/Анна|спина/);
  });
});
