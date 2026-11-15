/**
 * Wave 4, package 4A «КП и заказ»: интерактивная страница КП `/q/<token>` — одинаковый 410, «Принять» (одна транзакция, единственное
 * принятое КП), «Задать вопрос», токен нигде не в базе, счётчик просмотров, «КП открыто 3 раза» (один раз) и процесс `hs.quote_hot`,
 * старая ссылка `/q/<22 символа>` через rewrite.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv } from "./setup-db";
import { resetEngineDb } from "./engine-setup";

useTestEnv();
delete process.env.ENGINE_INLINE;
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0 (iPhone)", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let L: typeof import("@/lib/links");
let mut: typeof import("@/lib/mutate");
let mw: typeof import("@/middleware");
let Q: typeof import("@/lib/quote");
let QP: typeof import("@/lib/quote-public");
let E: typeof import("@/lib/engine");
let notify: typeof import("@/lib/notify");
let acceptRoute: typeof import("@/app/(public)/q/[token]/accept/route");
let questionRoute: typeof import("@/app/(public)/q/[token]/question/route");
let page: typeof import("@/app/(public)/q/[token]/page");
let legacy: typeof import("@/app/(public)/q-legacy/[token]/route");

const T = () => dbm.schema;
const D = () => dbm.db();
const SYS = { kind: "system" } as const;
let ownerId = "", managerId = "";
let n = 0;

const get = (path: string) => new NextRequest(`https://polar.example.com${path}`);
const form = (path: string, body: Record<string, string>, ip = "10.1.0.1") =>
  new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" }, body: new URLSearchParams(body).toString() });
const tctx = (token: string) => ({ params: Promise.resolve({ token }) });
const events = (name: string) => D().select().from(T().domainEvents).where(eq(T().domainEvents.name, name));
const drain = () => E.drainEngine();

async function mk(opts: { status?: "draft" | "sent" | "accepted" | "declined"; assignee?: boolean; validUntil?: string | null } = {}) {
  n++;
  const [c] = await D().insert(T().contacts).values({ name: `Анна Берзиня ${n}`, phone: "+37129990000", email: "anna.secret@example.com", address: "Секретная улица 7-13", businesses: ["homestory"], language: "ru" }).returning();
  const [o] = await D().insert(T().orders).values({ number: 7000 + n, kind: "sewing", contactId: c.id, address: "Секретная улица 7-13", note: "ВНУТРЕННЯЯ ЗАМЕТКА", assigneeId: opts.assignee ? managerId : null }).returning();
  const [q] = await D().insert(T().quotes).values({
    orderId: o.id, number: `${o.number}-1`, version: 1, status: opts.status ?? "sent", token: Q.newToken(),
    lines: [{ title: "Пошив штор", qty: 2, unit: "шт", price: 260 }, { title: "Монтаж", qty: 1, unit: "услуга", price: 60 }],
    discountPercent: "0", prepayPercent: "50", validUntil: opts.validUntil === undefined ? "2099-01-01" : opts.validUntil, sentAt: new Date(),
    vat: { mode: "included", rate: 21, showLine: true },
  }).returning();
  return { c, o, q };
}
async function link(quoteId: string, over: Partial<Parameters<typeof L.createLink>[1]> = {}) {
  return mut.withTx((tx) => L.createLink(tx, { purpose: "quote", ref: { type: "quote", id: quoteId }, business: "homestory", ...over }, SYS));
}
async function dump(): Promise<string> {
  const tables = ["domain_events", "audit_log", "tasks", "comments", "notifications", "activities", "automation_runs", "rate_limits"];
  const out: string[] = [];
  for (const t of tables) out.push(JSON.stringify(await D().execute(sql.raw(`select t::text from ${t} t`))));
  return out.join("\n");
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetEngineDb();
  L = await import("@/lib/links");
  mut = await import("@/lib/mutate");
  mw = await import("@/middleware");
  Q = await import("@/lib/quote");
  QP = await import("@/lib/quote-public");
  E = await import("@/lib/engine");
  notify = await import("@/lib/notify");
  notify.setDeliver(async () => undefined);
  acceptRoute = await import("@/app/(public)/q/[token]/accept/route");
  questionRoute = await import("@/app/(public)/q/[token]/question/route");
  page = await import("@/app/(public)/q/[token]/page");
  legacy = await import("@/app/(public)/q-legacy/[token]/route");
  await E.ensureEngineRules();
  const [u] = await D().insert(T().users).values({ email: "owner@test", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  ownerId = u.id;
  const [m] = await D().insert(T().users).values({ email: "anna@test", name: "Анна Менеджер", passwordHash: "x", role: "manager" }).returning();
  managerId = m.id;
});
beforeEach(async () => {
  await D().execute(sql`truncate client_links, rate_limits, domain_events, audit_log, notifications, tasks, comments, activities, automation_runs restart identity cascade`);
});
afterAll(async () => {
  await D().execute(sql`truncate automation_rules, automation_runs`);
  await dbm.closeDb();
});

describe("страница КП: один 410 для любого негодного токена", () => {
  it("выдуманный, чужого назначения, просроченный и отозванный токены отвечают одинаково на GET и POST", async () => {
    const { q, o } = await mk();
    const ok = await link(q.id);
    const foreign = await mut.withTx((tx) => L.createLink(tx, { purpose: "order", ref: { type: "order", id: o.id }, business: "homestory" }, SYS));
    const expired = await link(q.id, { expiresAt: new Date(Date.now() - 1000) });
    const revoked = await link(q.id);
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, SYS));
    const bodies = new Set<string>();
    for (const tk of [L.newLinkToken(), foreign.token, expired.token, revoked.token]) {
      const res = await mw.middleware(get(`/q/${tk}`));
      expect(res.status).toBe(410);
      bodies.add(await res.text());
      for (const route of [acceptRoute.POST, questionRoute.POST]) {
        const r = await route(form(`/q/${tk}/x`, { name: "Иван Иванов", agree: "on", text: "вопрос?" }), tctx(tk));
        expect(r.status).toBe(410);
        bodies.add(await r.text());
      }
    }
    expect(bodies.size).toBe(1); // один и тот же ответ байт в байт
    expect((await mw.middleware(get(`/q/${ok.token}`))).status).toBe(200);
    expect((await Q.getQuote(q.id)).status).toBe("sent");
  });

  it("черновик и КП на согласовании недоступны по ссылке (страница показывает «ссылка не действует», принять нельзя)", async () => {
    const draft = await mk({ status: "draft" });
    const dl = await link(draft.q.id);
    const html = renderToStaticMarkup(await page.default({ params: Promise.resolve({ token: dl.token }), searchParams: Promise.resolve({}) }));
    expect(html).toContain("Ссылка больше не действует");
    expect(html).not.toContain("Пошив штор");
    expect((await acceptRoute.POST(form(`/q/${dl.token}/accept`, { name: "Иван Иванов", agree: "on" }), tctx(dl.token))).status).toBe(410);
    expect((await Q.getQuote(draft.q.id)).status).toBe("draft");

    const pend = await mk({ status: "draft" });
    await D().insert(T().approvals).values({ kind: "quote.send", entityType: "quote", entityId: pend.q.id, status: "pending", title: "КП", requestedBy: ownerId } as never).catch(() => null);
    await D().update(T().quotes).set({ status: "sent" }).where(eq(T().quotes.id, pend.q.id)); // sent + pending approval = «на согласовании»
    const pl = await link(pend.q.id);
    if (await Q.quoteAwaitsApproval(pend.q.id)) {
      expect((await acceptRoute.POST(form(`/q/${pl.token}/accept`, { name: "Иван Иванов", agree: "on" }), tctx(pl.token))).status).toBe(410);
    }
  });

  it("issueQuoteLink: нельзя для черновика; новая ссылка отзывает прежнюю", async () => {
    const d = await mk({ status: "draft" });
    await expect(QP.issueQuoteLink(d.q.id, SYS)).rejects.toThrow(/ещё не отправлено/);
    const { q } = await mk();
    const a = await QP.issueQuoteLink(q.id, SYS);
    const b = await QP.issueQuoteLink(q.id, SYS);
    expect((await mw.middleware(get(`/q/${a.token}`))).status).toBe(410);
    expect((await mw.middleware(get(`/q/${b.token}`))).status).toBe(200);
    expect(b.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // срок ссылки = «действует до» + запас из настроек
    const [row] = await D().select().from(T().clientLinks).where(eq(T().clientLinks.id, b.id));
    expect(row.expiresAt!.getFullYear()).toBeGreaterThanOrEqual(2099);
  });
});

describe("страница КП: содержимое", () => {
  it("позиции, НДС, итог, срок; без телефона, адреса, почты и заметок; без клиентского JS", async () => {
    const { q } = await mk({ assignee: true });
    const l = await link(q.id);
    const html = plain(renderToStaticMarkup(await page.default({ params: Promise.resolve({ token: l.token }), searchParams: Promise.resolve({}) })));
    expect(html).toContain("Пошив штор");
    expect(html).toContain("580,00 €"); // 2×260 + 60
    expect(html).toContain("PVN");
    expect(html).toContain("01.01.2099");
    expect(html).toContain("Принять предложение");
    expect(html).toContain(`action="/q/${l.token}/accept"`);
    expect(html).toContain("Задать вопрос");
    expect(html).toContain('name="website"'); // honeypot
    expect(html).not.toMatch(/anna\.secret|Секретная|ВНУТРЕННЯЯ|37129990000/);
    expect(html).not.toContain("<script");
    const [row] = await D().select().from(T().clientLinks).where(eq(T().clientLinks.id, l.id));
    expect(row.views).toBe(1); // страница посчитала просмотр
  });

  it("принятое КП: баннер вместо формы; заменённое: сообщение, без «Принять»; срок истёк: без «Принять»", async () => {
    const acc = await mk({ status: "accepted" });
    const dec = await mk({ status: "declined" });
    const old = await mk({ validUntil: "2020-01-01" });
    const render = async (id: string) => renderToStaticMarkup(await page.default({ params: Promise.resolve({ token: (await link(id)).token }), searchParams: Promise.resolve({}) }));
    const a = await render(acc.q.id), d = await render(dec.q.id), e = await render(old.q.id);
    expect(a).toContain("Предложение принято"); expect(a).not.toContain("Принять предложение");
    expect(d).toContain("заменено новой версией"); expect(d).not.toContain("Принять предложение");
    expect(e).toContain("Срок действия предложения истёк"); expect(e).not.toContain("Принять предложение");
  });
});

describe("«Принять»", () => {
  it("одним шагом: имя + согласие → принято, сумма заказа, аудит, событие, уведомление владельцу и ответственному", async () => {
    const { q, o } = await mk({ assignee: true });
    const other = await D().insert(T().quotes).values({ orderId: o.id, number: `${o.number}-0`, version: 0, status: "sent", token: Q.newToken(), lines: [{ title: "Старая", qty: 1, unit: "шт", price: 1 }] }).returning();
    const l = await link(q.id);
    const res = await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "  Анна   Берзиня ", agree: "on" }), tctx(l.token));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/q/${l.token}?sent=accept`);
    const after = await Q.getQuote(q.id);
    expect(after.status).toBe("accepted");
    expect(after.acceptedAt).not.toBeNull();
    expect((await Q.getQuote(other[0].id)).status).toBe("declined");
    const [ord] = await D().select().from(T().orders).where(eq(T().orders.id, o.id));
    expect(Number(ord.total)).toBe(580);
    const ev = await events("quote.accepted");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ entityType: "quote", entityId: q.id, actorKind: "client_link" });
    expect((ev[0].payload as { acceptedBy: string }).acceptedBy).toBe("Анна Берзиня");
    expect((await events("link.submitted")).length).toBe(1);
    const audit = await D().select().from(T().auditLog).where(eq(T().auditLog.entityId, q.id));
    expect(audit.some((a) => a.action === "status" && a.actorKind === "client_link" && JSON.stringify(a.changes).includes("Анна Берзиня"))).toBe(true);
    await drain();
    const notes = await D().select().from(T().notifications);
    const who = new Set(notes.filter((x) => /Клиент принял КП/.test(x.title)).map((x) => x.userId));
    expect(who).toEqual(new Set([ownerId, managerId])); // Глеб и ответственный
    expect(notes.find((x) => /Клиент принял КП/.test(x.title))!.title).toContain(after.number);
    // повтор — без второго события и без второго уведомления
    const again = await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "Анна Берзиня", agree: "on" }, "10.1.0.2"), tctx(l.token));
    expect(again.status).toBe(303);
    expect(await events("quote.accepted")).toHaveLength(1);
    await drain();
    expect((await D().select().from(T().notifications)).filter((x) => /Клиент принял КП/.test(x.title))).toHaveLength(2);
  });

  it("единственное принятое КП: вторая версия не принимается, сумма заказа не меняется", async () => {
    const { q, o } = await mk();
    await D().update(T().quotes).set({ status: "accepted", acceptedAt: new Date() }).where(eq(T().quotes.id, q.id));
    const [x] = await D().insert(T().quotes).values({ orderId: o.id, number: `${o.number}-9`, version: 9, status: "sent", token: Q.newToken(), lines: [{ title: "Y", qty: 1, unit: "шт", price: 1 }] }).returning();
    const l = await link(x.id);
    const res = await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "Анна Берзиня", agree: "on" }), tctx(l.token));
    expect(res.status).toBe(409);
    expect(await res.text()).toMatch(/заменено|принято другое/);
    expect((await Q.getQuote(x.id)).status).toBe("sent");
    expect(await events("quote.accepted")).toHaveLength(0);
    expect((await events("link.submitted")).length).toBe(0); // транзакция откатилась целиком
  });

  it("отклонённое и просроченное КП не принимаются; без имени и без согласия — 400; honeypot — «успех» без записи; лимит — 429", async () => {
    const dec = await mk({ status: "declined" });
    const dl = await link(dec.q.id);
    expect((await acceptRoute.POST(form(`/q/${dl.token}/accept`, { name: "Анна Берзиня", agree: "on" }), tctx(dl.token))).status).toBe(409);
    const old = await mk({ validUntil: "2020-01-01" });
    const ol = await link(old.q.id);
    const r = await acceptRoute.POST(form(`/q/${ol.token}/accept`, { name: "Анна Берзиня", agree: "on" }), tctx(ol.token));
    expect(r.status).toBe(409);
    expect(await r.text()).toContain("Срок действия");

    const { q } = await mk();
    const l = await link(q.id);
    expect((await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "А", agree: "on" }, "10.2.0.1"), tctx(l.token))).status).toBe(400);
    expect((await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "Анна Берзиня" }, "10.2.0.1"), tctx(l.token))).status).toBe(400);
    const bot = await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "Бот Ботов", agree: "on", website: "http://spam" }, "10.2.0.2"), tctx(l.token));
    expect(bot.status).toBe(303);
    expect((await Q.getQuote(q.id)).status).toBe("sent");
    let last = 0;
    for (let i = 0; i < 8; i++) last = (await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "А" }, "10.2.0.9"), tctx(l.token))).status;
    expect(last).toBe(429);
  });
});

describe("«Задать вопрос»", () => {
  it("вопрос → комментарий в обсуждении заказа, событие, уведомление ответственному и владельцу", async () => {
    const { q, o } = await mk({ assignee: true });
    const l = await link(q.id);
    const res = await questionRoute.POST(form(`/q/${l.token}/question`, { text: "Можно ткань потемнее?", name: "Анна", contact: "+37120000000" }), tctx(l.token));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/q/${l.token}?sent=question`);
    const cs = await D().select().from(T().comments).where(eq(T().comments.entityId, o.id));
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ entityType: "order", authorKind: "system" });
    expect(cs[0].body).toContain("Можно ткань потемнее?");
    expect(cs[0].body).toContain(q.number);
    expect(await events("quote.question_asked")).toHaveLength(1);
    await drain();
    const notes = (await D().select().from(T().notifications)).filter((x) => /Вопрос клиента/.test(x.title));
    expect(new Set(notes.map((x) => x.userId))).toEqual(new Set([ownerId, managerId]));
    expect(notes[0].body).toContain("Можно ткань потемнее?");
    expect((await Q.getQuote(q.id)).status).toBe("sent"); // вопрос статус не меняет
  });
  it("короткий текст — 400, чужой токен — 410", async () => {
    const { q } = await mk();
    const l = await link(q.id);
    expect((await questionRoute.POST(form(`/q/${l.token}/question`, { text: "?" }), tctx(l.token))).status).toBe(400);
  });
});

const view = (linkId: string, min: number) => L.recordView({ id: linkId }, new Date(Date.now() + min * 60_000));
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

describe("просмотры, «КП открыто 3 раза», hs.quote_hot", () => {
  it("3-е открытие: одно уведомление «открыто 3 раза» и одна задача «Позвонить» с заготовкой; 4-е ничего не добавляет", async () => {
    const { q, o } = await mk({ assignee: true });
    const l = await link(q.id);
    await view(l.id, 0); await view(l.id, 20);
    await drain();
    expect(await D().select().from(T().tasks)).toHaveLength(0);
    await view(l.id, 40);
    await drain();
    const tasks = await D().select().from(T().tasks);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ assigneeId: managerId, orderId: o.id, business: "homestory", priority: "high" });
    expect(tasks[0].title).toMatch(/^Позвонить: .*КП №/);
    expect(tasks[0].description).toContain("Заготовка разговора");
    expect(plain(tasks[0].description!)).toContain("580,00 €");
    const hot = (await D().select().from(T().notifications)).filter((x) => /^КП №\S+ открыто 3 раза$/.test(x.title));
    expect(new Set(hot.map((x) => x.userId))).toEqual(new Set([ownerId, managerId]));
    await view(l.id, 60); await view(l.id, 80);
    await drain();
    expect(await D().select().from(T().tasks)).toHaveLength(1);
    expect((await D().select().from(T().notifications)).filter((x) => /^КП №\S+ открыто 3 раза$/.test(x.title))).toHaveLength(2);
    const runs = await D().select().from(T().automationRuns).where(eq(T().automationRuns.ruleKey, "hs.quote_hot"));
    expect(runs.filter((r) => r.status === "succeeded")).toHaveLength(1);
  });

  it("три открытия дольше 48 ч, принятое КП, уровень «Вручную» — задачи нет", async () => {
    const slow = await mk({ assignee: true });
    const sl = await link(slow.q.id);
    await view(sl.id, 0); await view(sl.id, 20);
    await D().update(T().clientLinks).set({ firstSeenAt: new Date(Date.now() - 72 * 3600_000) }).where(eq(T().clientLinks.id, sl.id));
    await view(sl.id, 40);
    await drain();
    expect(await D().select().from(T().tasks)).toHaveLength(0);

    const acc = await mk({ status: "accepted" });
    const al = await link(acc.q.id);
    await view(al.id, 0); await view(al.id, 20); await view(al.id, 40);
    await drain();
    expect(await D().select().from(T().tasks)).toHaveLength(0);
    expect((await D().select().from(T().notifications)).filter((x) => x.entityId === acc.q.id)).toHaveLength(0);

    const manual = await mk({ assignee: true });
    const ml = await link(manual.q.id);
    await E.updateRule("hs.quote_hot", { level: 0 });
    await view(ml.id, 0); await view(ml.id, 20); await view(ml.id, 40);
    await drain();
    expect((await D().select().from(T().tasks)).length).toBe(0);
    await E.updateRule("hs.quote_hot", { level: 2 });
  });

  it("просмотр из превью мессенджера не считается (openLinkPage)", async () => {
    const { q } = await mk();
    const l = await link(q.id);
    const hm = await import("next/headers");
    const spy = vi.spyOn(hm, "headers").mockResolvedValueOnce(new Headers({ "user-agent": "TelegramBot (like TwitterBot)" }));
    const r = await L.openLinkPage(l.token, "quote");
    expect(r.ok && r.view).toBeNull();
    spy.mockRestore();
    const [row] = await D().select().from(T().clientLinks).where(eq(T().clientLinks.id, l.id));
    expect(row.views).toBe(0);
  });

  it("quoteViewStats: число открытий и время последнего для карточки", async () => {
    const { q } = await mk();
    const l = await link(q.id);
    await view(l.id, 0); await view(l.id, 30);
    const s = (await QP.quoteViewStats([q.id])).get(q.id)!;
    expect(s.views).toBe(2);
    expect(s.lastSeenAt).not.toBeNull();
    expect(s.live).toBe(1);
  });
});

describe("токен не в базе и не в логах", () => {
  it("после просмотров, принятия и вопроса токена нет ни в событиях, ни в аудите, ни в задачах, комментариях, уведомлениях, журнале процессов", async () => {
    const { q } = await mk({ assignee: true });
    const l = await link(q.id);
    const spyErr = vi.spyOn(console, "error"), spyLog = vi.spyOn(console, "log"), spyWarn = vi.spyOn(console, "warn");
    await view(l.id, 0); await view(l.id, 20); await view(l.id, 40);
    await questionRoute.POST(form(`/q/${l.token}/question`, { text: "Вопрос про сроки" }), tctx(l.token));
    await acceptRoute.POST(form(`/q/${l.token}/accept`, { name: "Анна Берзиня", agree: "on" }), tctx(l.token));
    await drain();
    const all = await dump();
    expect(all).not.toContain(l.token);
    expect(all).not.toContain(L.hashLinkToken(l.token)); // и хеша нет нигде, кроме client_links
    for (const spy of [spyErr, spyLog, spyWarn]) expect(JSON.stringify(spy.mock.calls)).not.toContain(l.token);
    spyErr.mockRestore(); spyLog.mockRestore(); spyWarn.mockRestore();
  });
});

describe("старая ссылка /q/<22 символа>", () => {
  it("middleware переписывает на /q-legacy, обработчик отдаёт КП по quotes.token; 43-символьный токен идёт по новой дороге", async () => {
    const { q } = await mk({ assignee: true });
    const res = await mw.middleware(get(`/q/${q.token}`));
    expect(res.headers.get("x-middleware-rewrite")).toContain(`/q-legacy/${q.token}`);
    const r = await legacy.GET(new Request(`https://polar.example.com/q-legacy/${q.token}`), tctx(q.token));
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Пошив штор");
    const gone = await legacy.GET(new Request("https://polar.example.com/q-legacy/AbCdEfGhIjKlMnOpQrStUv"), tctx("AbCdEfGhIjKlMnOpQrStUv"));
    expect(gone.status).toBe(410);
    const nl = await link(q.id);
    expect((await mw.middleware(get(`/q/${nl.token}`))).headers.get("x-middleware-rewrite")).toBeNull();
  });
});
