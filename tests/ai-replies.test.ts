/**
 * «ИИ-ответ на первое сообщение» (16.12, решение владельца): черновик на первое сообщение новой заявки (днём и ночью), режим
 * одобрения никогда не отправляет сам, правка → строка обратной связи → правило → правило и похожий пример в следующем черновике,
 * причины «Не отправлять», готовность к «Отправлять сам», защиты «Отправлять сам» (не писать, пауза, окно 24 ч, канал, Polar
 * здоровье → человеку), пуш Polar без текста, RU / LV. Модель — фикстура, сеть не трогаем.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { SignJWT } from "jose";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const sent: { channel: string; to: string; text: string }[] = [];
const ready = { on: false };
vi.mock("@/lib/crm/channels", async (orig) => ({
  ...(await orig<typeof import("@/lib/crm/channels")>()),
  channelReady: async () => ready.on,
  sendOut: async (conv: { channel: string; externalId: string }, _c: unknown, text: string) => { sent.push({ channel: conv.channel, to: conv.externalId, text }); return `out-${sent.length}`; },
}));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }), headers: async () => new Headers() }));

let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/crm/service");
let routing: typeof import("@/lib/crm/routing");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let fr: typeof import("@/lib/messaging/first-reply");
let rl: typeof import("@/lib/messaging/reply-learn");
let mut: typeof import("@/lib/mutate");
let ap: typeof import("@/lib/approvals");
const D = () => dbm.db();
const S = () => dbm.schema;
const riga = (s: string) => new Date(`${s}+02:00`);
const OPEN = riga("2026-12-23T12:00:00"); // среда, обе компании открыты
const NIGHT = riga("2026-12-25T23:00:00"); // пятница ночью: HomeStory откроется в субботу в 10:00
let owner = "", anna = "", polarAdmin = "";
let seq = 0;

type Calls = { draft: number; learn: number; prompts: string[] };
const calls: Calls = { draft: 0, learn: 0, prompts: [] };
let draftReply: (n: number, prompt: string) => Record<string, unknown> = () => ({});
let learnRules: { rule: string; same: string | null }[] = [];
const isLearner = (p: string) => p.includes("поправил или не отправил черновик");
function useModel() {
  client.setFixtureClient(fixture((params) => {
    const p = promptText({ params, opts: { timeoutMs: 1 } });
    if (isLearner(p)) { calls.learn++; return { rules: learnRules }; }
    calls.draft++; calls.prompts.push(p);
    return draftReply(calls.draft, p);
  }).client as never);
}
const GOOD = {
  language: "ru", understood: "римская штора в спальню 2,40×1,60 и тюль до пола",
  reply: "Здравствуйте! Спасибо за обращение. Поняли: римская штора в спальню 2,40×1,60 и тюль до пола. Посмотрим и пришлём расчёт сегодня до 18:00. Пришлите, пожалуйста, фото окна и район.",
  missing: ["фото окна", "район"], next_step: "сделать расчёт", confidence: 0.9,
};

beforeAll(async () => {
  dbm = await import("@/lib/db"); svc = await import("@/lib/crm/service"); routing = await import("@/lib/crm/routing");
  client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); mut = await import("@/lib/mutate");
  fr = await import("@/lib/messaging/first-reply"); rl = await import("@/lib/messaging/reply-learn"); ap = await import("@/lib/approvals");
  await import("@/lib/ai");
});
afterAll(async () => { cookieValue = ""; client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate approvals, consent_records, settings, conversations, messages, deals, inbox_leads, webhook_events, notifications, ai_reply_drafts, ai_reply_feedback, design_lessons restart identity cascade`);
  await D().execute(sql`update inbox_routing set auto_reply_on = true, auto_lead = true, skip_off_shift = true, ai_reply_mode = 'approval', ai_reply_forced_at = null`);
  routing.clearRoutingCache();
  sent.length = 0; ready.on = false;
  calls.draft = 0; calls.learn = 0; calls.prompts = []; learnRules = [];
  draftReply = () => GOOD;
  useModel();
  const u = async (name: string, role: string, job: string, businesses: string[]) => (await D().insert(S().users).values({ email: `${name}@t.l`, name, passwordHash: "x", role: role as never, job: job as never, businesses: businesses as never }).returning())[0].id;
  owner = await u("Глеб", "owner", "owner", ["polar", "homestory"]);
  anna = await u("Анна Б.", "manager", "manager", ["homestory"]);
  polarAdmin = await u("Марта", "manager", "admin", ["polar"]);
});

const wa = async (business: "homestory" | "polar", text: string, at = OPEN, o: { thread?: string; lang?: "ru" | "lv" } = {}) => {
  const r = await svc.ingestInbound({ business, channel: "whatsapp", threadId: o.thread ?? `3712000${++seq}`, contact: { name: "Илзе Берзиня", phone: `+3712000${seq}`, language: o.lang ?? "ru" }, text, externalMessageId: `wa:${++seq}`, at });
  if (r.duplicate) throw new Error("dup");
  return r;
};
const draftsOf = (convId: string) => D().select().from(S().aiReplyDrafts).where(eq(S().aiReplyDrafts.conversationId, convId));
const outOf = (convId: string) => D().select().from(S().messages).where(and(eq(S().messages.conversationId, convId), eq(S().messages.direction, "out")));
const setMode = async (b: "homestory" | "polar", m: "off" | "approval" | "auto") => { await D().execute(sql`update inbox_routing set ai_reply_mode = ${m} where business = ${b}`); routing.clearRoutingCache(); };

describe("черновик на первое сообщение (режим «Черновик на одобрение», по умолчанию)", () => {
  it("днём: черновик с тем, что ИИ понял, карточка в «Решениях», пуш тому, кто на смене; клиенту ничего не ушло", async () => {
    ready.on = true;
    const r = await wa("homestory", "Здравствуйте! Нужна римская штора в спальню 2,40×1,60 и тюль до пола");
    expect((await routing.routingSettings("homestory")).aiReplyMode).toBe("approval");
    expect(await fr.firstReplyCase(r.conversation.id)).toBe(true);
    const out = await fr.firstReplyFor(r.conversation.id, { at: OPEN });
    expect(out.status).toBe("draft");
    const [d] = await draftsOf(r.conversation.id);
    expect(d).toMatchObject({ status: "pending", source: "ai", night: false, mode: "approval", understood: GOOD.understood });
    expect(d.missing).toEqual(["фото окна", "район"]);
    // модель видела: когда ответим (по часам бизнеса), что дальше, что спрашивать; цен в каталоге для неё нет
    const p = calls.prompts[0];
    expect(p).toContain("сегодня до 18:00");
    expect(p).toContain("пришлём расчёт");
    expect(p).toContain("фото окна");
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "inbox.first_reply"));
    expect(a.status).toBe("pending");
    expect((a.payload as { draftId: string }).draftId).toBe(d.id);
    const pushes = await D().select().from(S().notifications).where(eq(S().notifications.kind, "ai_reply"));
    expect(pushes.map((n) => n.userId)).toContain(anna);
    expect(pushes[0].body).toBe(GOOD.understood); // HomeStory: что понял ИИ, не переписка; в пуш на телефон уходит только имя
    expect(await outOf(r.conversation.id)).toHaveLength(0);
    expect(sent).toHaveLength(0);
    // повтор того же события — тот же черновик; новое сообщение клиента — новый черновик вместо прежнего, без второго пуша
    expect((await fr.firstReplyFor(r.conversation.id, { at: OPEN })).status).toBe("skipped");
    const later = new Date(OPEN.getTime() + 60_000);
    await wa("homestory", "И карниз тоже", later, { thread: r.conversation.externalId });
    expect(await fr.firstReplyFor(r.conversation.id, { at: later })).toMatchObject({ status: "draft" });
    const all = await draftsOf(r.conversation.id);
    expect(all.map((x) => x.status).sort()).toEqual(["pending", "superseded"]);
    expect(await D().select().from(S().approvals).where(eq(S().approvals.kind, "inbox.first_reply"))).toHaveLength(1);
    expect(await D().select().from(S().notifications).where(and(eq(S().notifications.kind, "ai_reply"), eq(S().notifications.userId, anna)))).toHaveLength(1);
    expect(sent).toHaveLength(0);
  });

  it("ночью: прежний шаблон «закрыты, ответим утром» не уходит, черновик ждёт утра со временем открытия", async () => {
    ready.on = true;
    draftReply = () => ({ ...GOOD, reply: "Здравствуйте! Спасибо за обращение. Поняли: римская штора в спальню. Пришлём расчёт завтра утром, с 10:00. Пришлите фото окна." });
    const r = await wa("homestory", "Римская штора в спальню", NIGHT);
    expect(sent).toHaveLength(0); // автоответ «Распределения» уступил ИИ-ответу
    const out = await fr.firstReplyFor(r.conversation.id, { at: NIGHT });
    expect(out.status).toBe("draft");
    const [d] = await draftsOf(r.conversation.id);
    expect(d.night).toBe(true);
    expect(calls.prompts[0]).toContain("завтра утром, с 10:00");
    expect(sent).toHaveLength(0);
    expect(await outOf(r.conversation.id)).toHaveLength(0);
  });

  it("режим «Выключено»: черновика нет, ночью работает прежний шаблон", async () => {
    ready.on = true;
    await setMode("homestory", "off");
    const r = await wa("homestory", "Римская штора", NIGHT);
    expect((await fr.firstReplyFor(r.conversation.id, { at: NIGHT })).status).toBe("skipped");
    expect(calls.draft).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/ответим утром/);
  });

  it("ИИ недоступен в режиме одобрения: ничего не отправляется и черновика нет (ответит человек)", async () => {
    ready.on = true;
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache(); client.setFixtureClient(null);
    const r = await wa("homestory", "Жалюзи на кухню", NIGHT);
    const out = await fr.firstReplyFor(r.conversation.id, { at: NIGHT });
    expect(out.status).toBe("skipped");
    expect(await draftsOf(r.conversation.id)).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("проверка кода: цены, подтверждение записи, «в течение часа» ночью и здоровье — отклоняются; модель исправляет со второй попытки", () => {
    const corpus = { catalog: [], knowledge: [], extra: ["сегодня до 18:00"] };
    expect(fr.checkFirstReply("Римская штора стоит 120 €", { corpus, business: "homestory", open: true }).join()).toMatch(/цен/);
    expect(fr.checkFirstReply("Отлично, вы записаны на субботу", { corpus, business: "polar", open: true }).join()).toMatch(/не подтверждаем/);
    expect(fr.checkFirstReply("Ответим в течение часа", { corpus, business: "homestory", open: false }).join()).toMatch(/закрыто/);
    expect(fr.checkFirstReply("При давлении сауна не противопоказана", { corpus, business: "polar", open: true }).length).toBeGreaterThan(0);
    expect(fr.checkFirstReply(GOOD.reply, { corpus: { ...corpus, extra: ["сегодня до 18:00", "римская штора 2,40×1,60"] }, business: "homestory", open: true })).toEqual([]);
  });

  it("цена в ответе модели → повтор с причиной; во второй раз без цены — черновик", async () => {
    draftReply = (n) => (n === 1 ? { ...GOOD, reply: "Здравствуйте! Римская штора будет около 120 €. Пришлём расчёт сегодня до 18:00." } : GOOD);
    const r = await wa("homestory", "Римская штора 2,40×1,60 в спальню");
    expect((await fr.firstReplyFor(r.conversation.id, { at: OPEN })).status).toBe("draft");
    expect(calls.draft).toBe(2);
    expect(calls.prompts[1]).toMatch(/не называем цен/);
    const [d] = await draftsOf(r.conversation.id);
    expect(d.text).not.toMatch(/€/);
  });
});

describe("человек решает, ИИ учится", () => {
  it("«Отправить» как есть: уходит клиенту от имени человека, обратная связь «как есть», карточка в «Решениях» закрыта", async () => {
    ready.on = true;
    const r = await wa("homestory", "Римская штора 2,40×1,60 в спальню и тюль до пола");
    const o = await fr.firstReplyFor(r.conversation.id, { at: OPEN });
    if (o.status !== "draft") throw new Error(o.status);
    const res = await fr.sendDraft(o.draftId, { who: { userId: anna, name: "Анна Б." } });
    expect(res.verdict).toBe("sent");
    expect(sent.at(-1)?.text).toBe(GOOD.reply);
    const [m] = await outOf(r.conversation.id);
    expect(m.authorId).toBe(anna);
    const [f] = await D().select().from(S().aiReplyFeedback);
    expect(f).toMatchObject({ verdict: "sent", finalText: GOOD.reply, editRatio: 0, learnDueAt: null, example: true });
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "inbox.first_reply"));
    expect(a.status).toBe("cancelled");
    await expect(fr.sendDraft(o.draftId, { who: { userId: anna } })).rejects.toThrow(/уже/);
    expect(await fr.firstReplyCase(r.conversation.id)).toBe(false);
  });

  it("правка → строка обратной связи → правило в «Ответы клиентам» → правило и похожий пример в следующем черновике", async () => {
    ready.on = true;
    const r = await wa("homestory", "Римская штора 2,40×1,60 в спальню и тюль до пола");
    const o = await fr.firstReplyFor(r.conversation.id, { at: OPEN });
    if (o.status !== "draft") throw new Error(o.status);
    const edited = "Добрый день! Спасибо, что написали. Римская штора в спальню 2,40×1,60 и тюль до пола — посчитаем и пришлём расчёт сегодня до 18:00. Пришлите, пожалуйста, фото окна.";
    const res = await fr.sendDraft(o.draftId, { text: edited, who: { userId: anna, name: "Анна Б." } });
    expect(res.verdict).toBe("heavy");
    const [f] = await D().select().from(S().aiReplyFeedback);
    expect(f.verdict).toBe("heavy");
    expect(f.learnDueAt).not.toBeNull();
    expect(f.clientText).not.toContain("+371");
    learnRules = [{ rule: "Всегда проси фото окна", same: null }];
    const run = await rl.runDueReplyLearning(new Date(Date.now() + 1000));
    expect(run).toMatchObject({ feedback: 1, rules: 1 });
    const lessons = await rl.replyLessons("homestory");
    expect(lessons.map((l) => l.rule)).toEqual(["Всегда проси фото окна"]);
    const [row] = await D().select().from(S().designLessons);
    expect(row).toMatchObject({ area: "inbox_replies", business: "homestory", status: "active" });
    // правило того же смысла — усиливается, не копируется
    learnRules = [{ rule: "Всегда проси фото окна", same: "r1" }];
    await rl.learnFromFeedback({ ...f, verdict: "light" }, new Date());
    expect(await rl.replyLessons("homestory")).toHaveLength(1);
    // следующий клиент с похожей заявкой: правило и пример ушли в черновик
    const r2 = await wa("homestory", "Нужна римская штора в спальню, размеры 2×1,5");
    await fr.firstReplyFor(r2.conversation.id, { at: OPEN });
    const p = calls.prompts.at(-1)!;
    expect(p).toContain("Всегда проси фото окна");
    expect(p).toContain("посчитаем и пришлём расчёт");
    const [d2] = await draftsOf(r2.conversation.id);
    expect(d2.lessonIds).toHaveLength(1);
    expect(d2.exampleIds).toHaveLength(1);
    // Polar правил HomeStory не видит
    expect(await rl.replyLessons("polar")).toHaveLength(0);
  });

  it("лёгкая правка считается «лёгкой»; «Не отправлять» с причиной — отказ записан; слова владельца — правило сразу", async () => {
    expect(fr.verdictOf(fr.editRatio(GOOD.reply, GOOD.reply.replace("Пришлите, пожалуйста,", "Пришлите")))).toBe("light");
    const r = await wa("homestory", "Римская штора в спальню");
    const o = await fr.firstReplyFor(r.conversation.id, { at: OPEN });
    if (o.status !== "draft") throw new Error(o.status);
    await fr.rejectDraft(o.draftId, { reason: "tone", reasonText: "Не пиши «в течение часа» ночью", who: { userId: owner, owner: true } });
    const [f] = await D().select().from(S().aiReplyFeedback);
    expect(f).toMatchObject({ verdict: "rejected", reason: "tone", finalText: "" });
    expect((await rl.replyLessons("homestory")).map((l) => l.rule)).toEqual(["Не пиши «в течение часа» ночью"]);
    expect(await outOf(r.conversation.id)).toHaveLength(0);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "inbox.first_reply"));
    expect(a.status).toBe("rejected");
    // отклонённый — новых черновиков в этом диалоге нет
    expect(await fr.firstReplyCase(r.conversation.id)).toBe(false);
  });

  it("«Отклонить» в «Решениях» = «Не отправлять»; «Отправить» в «Решениях» с правкой текста — уходит клиенту", async () => {
    ready.on = true;
    const r1 = await wa("homestory", "Римская штора");
    const o1 = await fr.firstReplyFor(r1.conversation.id, { at: OPEN });
    if (o1.status !== "draft") throw new Error(o1.status);
    await mut.withTx((tx) => ap.decideApproval(tx, o1.approvalId!, "reject", mut.userActor(owner), "слишком длинно"));
    const [d1] = await draftsOf(r1.conversation.id);
    expect(d1.status).toBe("rejected");
    const r2 = await wa("homestory", "Тюль в гостиную");
    const o2 = await fr.firstReplyFor(r2.conversation.id, { at: OPEN });
    if (o2.status !== "draft") throw new Error(o2.status);
    await mut.withTx((tx) => ap.decideApproval(tx, o2.approvalId!, "approve", mut.userActor(owner), undefined, { editedPayload: { text: "Спасибо! Пришлём расчёт сегодня до 18:00." } }));
    await ap.settleApproval(o2.approvalId!);
    expect(sent.at(-1)?.text).toBe("Спасибо! Пришлём расчёт сегодня до 18:00.");
    const [d2] = await draftsOf(r2.conversation.id);
    expect(d2.status).toBe("edited");
    const fb = await D().select().from(S().aiReplyFeedback);
    expect(fb.map((x) => x.verdict).sort()).toEqual(["heavy", "rejected"]);
  });

  it("человек ответил сам из поля ввода, пока черновик ждал: это тоже вердикт, черновик закрыт", async () => {
    ready.on = true;
    const r = await wa("homestory", "Римская штора");
    await fr.firstReplyFor(r.conversation.id, { at: OPEN });
    await svc.sendMessage(r.conversation.id, "Добрый день! Когда удобно принять замерщика?", { authorId: anna });
    await fr.settleOnHumanReply(r.conversation.id, "Добрый день! Когда удобно принять замерщика?", { userId: anna });
    const [d] = await draftsOf(r.conversation.id);
    expect(d.status).toBe("edited");
    const [f] = await D().select().from(S().aiReplyFeedback);
    expect(f.verdict).toBe("heavy");
  });
});

describe("готовность к «Отправлять сам»", () => {
  async function verdicts(b: "homestory" | "polar", list: string[]) {
    const [c] = await D().insert(S().contacts).values({ name: "X", businesses: [b] }).returning();
    const [v] = await D().insert(S().conversations).values({ business: b, channel: "whatsapp", externalId: `r${++seq}`, contactId: c.id }).returning();
    for (const verdict of list) {
      const [d] = await D().insert(S().aiReplyDrafts).values({ business: b, conversationId: v.id, contactId: c.id, text: "x", status: "sent" }).returning();
      await D().insert(S().aiReplyFeedback).values({ business: b, draftId: d.id, conversationId: v.id, verdict: verdict as never });
    }
  }
  const many = (n: number, v: string) => Array.from({ length: n }, () => v);

  it("от 30 черновиков и ≥ 80 % «как есть» или «лёгкая правка»", async () => {
    await verdicts("homestory", [...many(20, "sent"), ...many(4, "light"), ...many(5, "rejected")]);
    let r = await rl.replyReadiness("homestory");
    expect(r).toMatchObject({ total: 29, ready: false, need: 1 });
    await verdicts("homestory", ["sent"]);
    r = await rl.replyReadiness("homestory");
    expect(r.total).toBe(30);
    expect(r.okShare).toBeCloseTo(25 / 30);
    expect(r.ready).toBe(true);
    await verdicts("polar", [...many(20, "sent"), ...many(10, "heavy")]);
    expect((await rl.replyReadiness("polar")).ready).toBe(false);
  });

  it("«Отправлять сам» до готовности — 409; владелец подтверждает — включено с пометкой", async () => {
    const { PUT } = await import("@/app/api/settings/routing/route");
    cookieValue = await new SignJWT({ userId: owner, role: "owner", name: "Глеб" }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(envm.env().AUTH_SECRET));
    const put = (body: unknown) => PUT(new Request("https://polar.example.com/api/settings/routing", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    const no = await put({ business: "homestory", aiReplyMode: "auto" });
    expect(no.status).toBe(409);
    expect(JSON.stringify(await no.json())).toMatch(/не готов/);
    expect((await routing.routingSettings("homestory")).aiReplyMode).toBe("approval");
    const yes = await put({ business: "homestory", aiReplyMode: "auto", force: true });
    expect(yes.status).toBe(200);
    const cfg = await routing.routingSettings("homestory");
    expect(cfg.aiReplyMode).toBe("auto");
    expect(cfg.aiReplyForcedAt).not.toBeNull();
    cookieValue = "";
  });
});

describe("«Отправлять сам»: защиты", () => {
  beforeEach(async () => { await setMode("homestory", "auto"); await setMode("polar", "auto"); ready.on = true; });

  it("всё в порядке — уходит сам, с честной пометкой «Автоответ», один раз", async () => {
    const r = await wa("homestory", "Римская штора 2,40×1,60 в спальню и тюль до пола");
    const o = await fr.firstReplyFor(r.conversation.id, { at: OPEN });
    expect(o.status).toBe("auto_sent");
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain(GOOD.reply);
    expect(sent[0].text).toMatch(/\(Автоответ\)$/);
    const [d] = await draftsOf(r.conversation.id);
    expect(d.status).toBe("auto_sent");
    expect(await D().select().from(S().approvals)).toHaveLength(0);
    // автоответ не снимает «ждёт ответа»
    const [c] = await D().select().from(S().conversations).where(eq(S().conversations.id, r.conversation.id));
    expect(c.slaDueAt).not.toBeNull();
    expect((await fr.firstReplyFor(r.conversation.id, { at: OPEN })).status).toBe("skipped");
  });

  it("клиент просил не писать / пауза исходящих / окно 24 ч закрыто / канал не подключён — черновик человеку", async () => {
    const a = await wa("homestory", "Римская штора");
    await D().update(S().contacts).set({ unsubscribedAt: new Date() }).where(eq(S().contacts.id, a.contact.id));
    const oa = await fr.firstReplyFor(a.conversation.id, { at: OPEN });
    expect(oa).toMatchObject({ status: "draft", holdReason: expect.stringMatching(/просил не писать/) });

    const b = await wa("homestory", "Тюль в гостиную");
    const { setPause, clearPause } = await import("@/lib/autopilot/pause");
    await setPause({ until: null }, { id: owner });
    expect(await fr.firstReplyFor(b.conversation.id, { at: OPEN })).toMatchObject({ status: "draft", holdReason: expect.stringMatching(/пауз/) });
    await clearPause({ id: owner });

    const c = await wa("homestory", "Жалюзи на кухню");
    await D().update(S().conversations).set({ windowEndsAt: new Date(Date.now() - 60_000) }).where(eq(S().conversations.id, c.conversation.id));
    expect(await fr.firstReplyFor(c.conversation.id, { at: new Date() })).toMatchObject({ status: "draft", holdReason: expect.stringMatching(/окно 24/) });

    ready.on = false;
    const d = await wa("homestory", "Карниз в спальню");
    expect(await fr.firstReplyFor(d.conversation.id, { at: OPEN })).toMatchObject({ status: "draft", holdReason: expect.stringMatching(/канал/) });
    expect(sent).toHaveLength(0);
  });

  it("Polar: клиент пишет о здоровье — модель не видит текст, черновик «администратор уточнит» всегда человеку; пуш без текста", async () => {
    const r = await wa("polar", "Можно на субботу в 18:00 двоих? У меня давление, можно ли в купель?");
    const o = await fr.firstReplyFor(r.conversation.id, { at: OPEN });
    expect(o).toMatchObject({ status: "draft", source: "template" });
    expect(calls.draft).toBe(0);
    const [d] = await draftsOf(r.conversation.id);
    expect(d.healthFlag).toBe(true);
    expect(d.text).toMatch(/Администратор уточнит/);
    expect(d.text).not.toMatch(/давлен/);
    expect(sent).toHaveLength(0);
    const pushes = await D().select().from(S().notifications).where(eq(S().notifications.kind, "ai_reply"));
    expect(pushes.length).toBeGreaterThan(0);
    for (const n of pushes) { expect(n.title).toBe("ИИ предлагает ответ · Polar"); expect(n.body).toBe(""); }
    expect(pushes.map((n) => n.userId)).toContain(polarAdmin);
    const { buildPayload } = await import("@/lib/push/deliver");
    const pl = buildPayload({ kind: "ai_reply", locale: "ru", business: "polar", clientName: "Илзе", url: "/inbox", id: "x" });
    expect(pl.title).toBe("ИИ предлагает ответ · Polar");
    expect(pl.body).not.toMatch(/давлен|купел/);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "inbox.first_reply"));
    expect(a.title).not.toMatch(/Илзе/);
  });

  it("Polar без здоровья: запись не подтверждается, ответ на латышском с латышской пометкой", async () => {
    draftReply = () => ({ language: "lv", understood: "запись в субботу 18:00 на двоих", reply: "Labdien! Paldies par ziņu. Sapratām: sestdien 18:00 diviem. Administrators pārbaudīs brīvos laikus un apstiprinās pierakstu šodien līdz 22:00.", missing: [], next_step: "", confidence: 0.9 });
    const r = await wa("polar", "Labdien! Vai sestdien 18:00 diviem var?", OPEN, { lang: "lv" });
    expect(await fr.firstReplyFor(r.conversation.id, { at: OPEN })).toMatchObject({ status: "auto_sent" });
    expect(sent[0].text).toMatch(/\(Automātiskā atbilde\)$/);
    expect(calls.prompts[0]).toContain("šodien līdz 22:00");
    expect(calls.prompts[0]).toContain("подтвердит запись");
  });

  it("ИИ недоступен, ночь, «Отправлять сам» — прежний шаблон из «Распределения»; днём — ничего", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache(); client.setFixtureClient(null);
    const n = await wa("homestory", "Римская штора", NIGHT);
    const o = await fr.firstReplyFor(n.conversation.id, { at: NIGHT });
    expect(o).toMatchObject({ status: "auto_sent", source: "template" });
    expect(sent.at(-1)?.text).toMatch(/ответим утром/);
    const before = sent.length;
    const d = await wa("homestory", "Тюль", OPEN);
    expect((await fr.firstReplyFor(d.conversation.id, { at: OPEN })).status).toBe("skipped");
    expect(sent).toHaveLength(before);
  });
});

describe("когда ответим — по часам бизнеса, RU / LV", () => {
  it("открыто, ночь до открытия, выходной", () => {
    const h = routing.DEFAULT_HOURS.homestory;
    expect(fr.whenWeAnswer(OPEN, h, "ru").text).toBe("сегодня до 18:00");
    expect(fr.whenWeAnswer(OPEN, h, "lv").text).toBe("šodien līdz 18:00");
    expect(fr.whenWeAnswer(riga("2026-12-23T07:00:00"), h, "ru").text).toBe("утром, с 9:00");
    expect(fr.whenWeAnswer(riga("2026-12-22T23:00:00"), h, "ru").text).toBe("завтра утром, с 9:00");
    expect(fr.whenWeAnswer(riga("2026-12-26T15:00:00"), h, "ru").text).toBe("в понедельник с 9:00");
    expect(fr.whenWeAnswer(riga("2026-12-26T15:00:00"), h, "lv").text).toBe("pirmdien no 9:00");
    expect(fr.HEALTH_TEXT.lv).toMatch(/Administrators/);
    expect(fr.withAutoMark("Paldies!", "lv")).toBe("Paldies!\n(Automātiskā atbilde)");
  });
});
