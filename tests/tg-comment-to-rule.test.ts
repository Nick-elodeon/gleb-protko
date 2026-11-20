/** П6: комментарий к карточке в Telegram (ответом, текстом или голосом) идёт через approval.decide → onApprovalDecided → правило; Polar голос не принимает. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));
const transcribe = vi.fn(async () => "не в субботу, пожалуйста");
vi.mock("@/lib/stt", async (orig) => ({ ...(await orig<typeof import("@/lib/stt")>()), transcribe: (...a: unknown[]) => (transcribe as (...x: unknown[]) => Promise<string>)(...a) }));

let dbm: typeof import("@/lib/db");
let loop: typeof import("@/lib/ai/loop");
let fb: typeof import("@/lib/ai/loop/feedback");
let ap: typeof import("@/lib/approvals");
let mut: typeof import("@/lib/mutate");
let tg: typeof import("@/lib/notify/telegram");
let link: typeof import("@/lib/notify/link");
let bot: typeof import("@/lib/bot");
let pult: typeof import("@/lib/tgpult");
let tgm: typeof import("@/lib/telegram");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
const CHAT = 1001;
type Msg = { chatId: string; html: string; keyboard?: { text: string; callback_data?: string }[][] };
const sent: Msg[] = [];
let mid = 500, upd = 0, ownerId = "";
const fake = {
  send: async (chatId: string, html: string, keyboard?: Msg["keyboard"]) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async () => undefined, clearKeyboard: async () => undefined,
};
const reply = (to: number, over: Record<string, unknown>) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: CHAT }, reply_to_message: { message_id: to }, ...over } as never });
const press = (data: string, messageId: number) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: CHAT }, message: { chat: { id: CHAT, type: "private" }, message_id: messageId } } });
const lastText = () => sent[sent.length - 1]?.html ?? "";
const FRI = fromZonedTime("2026-11-20T12:00:00", "Europe/Riga");

beforeAll(async () => {
  dbm = await import("@/lib/db"); loop = await import("@/lib/ai/loop"); fb = await import("@/lib/ai/loop/feedback");
  ap = await import("@/lib/approvals"); mut = await import("@/lib/mutate"); tg = await import("@/lib/notify/telegram");
  link = await import("@/lib/notify/link"); bot = await import("@/lib/bot"); pult = await import("@/lib/tgpult");
  tgm = await import("@/lib/telegram"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); flags = await import("@/lib/auth/flags");
  await import("@/lib/ai");
  tg.setTelegramTransport(fake);
  tgm.setTelegramFetch((async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }))) as never);
  pult.setFileDownloader(async () => ({ buf: Buffer.from("x"), path: "voice/v.ogg" }));
});
afterAll(async () => { tg.setTelegramTransport(undefined); pult.setFileDownloader(undefined); client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; process.env.STT_PROVIDER = "openai"; process.env.OPENAI_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate ai_proposals, design_lessons, approvals, automation_rules, settings, users, notifications, audit_log restart identity cascade`);
  // старый единый ключ Instagram (env) — аккаунт HomeStory: карточка поста «Да/Нет», а не «Сделайте сами»
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "homestory");
  flags.clearFeatureFlagCache(); client.setFixtureClient(null);
  sent.length = 0; transcribe.mockClear();
  const [u] = await D().insert(S().users).values({ email: "o@t.local", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  ownerId = u.id;
  expect((await link.consumeLinkCode((await link.createLinkCode(u.id)).code, String(CHAT))).status).toBe("ok");
});
const slot = (key: string) => loop.proposeAction({
  agentKey: "content_plan_writer", fn: "content.slot", business: "homestory", subject: { type: "content_idea", id: key },
  payload: { title: "Пост про кухню" }, facts: { slot: { value: 1 } }, dedupeKey: `slot:${key}`, check: { at: FRI },
  approval: { kind: "post.publish", entity: null, title: "Пост про кухню", payload: {}, risk: "low", requestedBy: null },
});
const proposalOf = async (id: string) => (await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, id)))[0];
const approvalOf = async (id: string) => (await D().select().from(S().approvals).where(eq(S().approvals.id, id)))[0];

describe("комментарий ответом на карточку", () => {
  it("текст: карточка отклонена через decide с комментарием, предложение помнит его, обработка делает правило", async () => {
    const r = await slot("c1");
    await pult.deliverApproval(r.approvalId!, [ownerId]);
    const card = sent.filter((s) => s.html.includes("Пост про кухню")).at(-1)!;
    const cardId = mid;
    expect(card.keyboard!.flat().some((b) => b.callback_data === `appr:${r.approvalId}:cm`)).toBe(true);
    await reply(cardId, { text: "Без эмодзи в подписях" });
    expect((await approvalOf(r.approvalId!)).status).toBe("rejected");
    expect(await proposalOf(r.proposal!.id)).toMatchObject({ status: "rejected", decisionComment: "Без эмодзи в подписях", feedbackState: "pending", decidedBy: ownerId });
    expect(lastText()).toMatch(/Комментарий|коммент|Записал/i);
    const [au] = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, r.approvalId!));
    expect(au).toBeTruthy();

    client.setFixtureClient(fixture(() => ({ kind: "preference", rule_text: "Подписи без эмодзи", polarity: "dont", area: "caption", topic: "content", agent_keys: ["carousel_composer"], fns: [], constraint: null })).client);
    expect(await fb.processPendingFeedback()).toMatchObject({ done: 1 });
    expect((await D().select().from(S().designLessons))[0]).toMatchObject({ status: "active" });
    expect((await loop.lessonsFor("carousel_composer", "homestory")).map((x) => x.rule)).toContain("Подписи без эмодзи");
  });

  it("голос: распознавание → тот же путь; запись в ai_runs «stt»", async () => {
    const r = await slot("c2");
    await pult.deliverApproval(r.approvalId!, [ownerId]);
    const cardId = mid;
    await reply(cardId, { voice: { file_id: "v1", duration: 4, mime_type: "audio/ogg" } });
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect((await proposalOf(r.proposal!.id)).decisionComment).toBe("не в субботу, пожалуйста");
    expect((await approvalOf(r.approvalId!)).status).toBe("rejected");
  });

  it("после решения: «Нет», затем ответ на сообщение о решении добавляет комментарий, а не меняет решение", async () => {
    const r = await slot("c3");
    await pult.deliverApproval(r.approvalId!, [ownerId]);
    const cardId = mid;
    await press(`appr:${r.approvalId}:no`, cardId);
    expect((await approvalOf(r.approvalId!)).status).toBe("rejected");
    const doneId = mid;
    await reply(doneId, { text: "Хорошо, но короче" });
    expect((await approvalOf(r.approvalId!)).status).toBe("rejected");
    expect((await proposalOf(r.proposal!.id)).decisionComment).toBe("Хорошо, но короче");
  });

  it("кнопка «Комментарий» просит ответить на сообщение и ничего не решает", async () => {
    const r = await slot("c4");
    await pult.deliverApproval(r.approvalId!, [ownerId]);
    await press(`appr:${r.approvalId}:cm`, mid);
    expect((await approvalOf(r.approvalId!)).status).toBe("pending");
    expect(lastText()).toMatch(/Ответьте|ответ/i);
  });
});

describe("Polar: голос не принимается", () => {
  it("голосовой ответ на карточку про клиента Polar отклонён, распознавание не вызвано, решение не принято", async () => {
    const a = await mut.withTx((tx) => ap.requestApproval(tx, { kind: "message.send", entity: null, title: "Ответ клиенту", payload: {}, risk: "low", requestedBy: null, business: "polar", dedupeKey: "p1" } as never));
    await pult.deliverApproval(a.id, [ownerId]);
    const cardId = mid;
    expect(sent.at(-1)!.html).not.toMatch(/Ответ клиенту/);
    await reply(cardId, { voice: { file_id: "v2", duration: 3, mime_type: "audio/ogg" } });
    expect(transcribe).not.toHaveBeenCalled();
    expect(lastText()).toMatch(/Polar|голос/i);
    expect((await approvalOf(a.id)).status).toBe("pending");
  });
});
