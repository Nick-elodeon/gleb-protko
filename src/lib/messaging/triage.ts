/**
 * `inbound_triage` (package 5A, SPEC §7 #38): for a new inbound message — language, topic, urgency and a DRAFT reply in the
 * client's language from the knowledge base and the catalog. Nothing is sent: the draft becomes an approval `message.send`
 * («Решения») and a «Подставить ответ» button in the dialog. A client with «не обрабатывать ИИ» and any text with signs of health
 * never reaches the model (gateway: `no_ai_contact` / `special_category`) — the person answers by hand.
 * 16.12 (переезд из Bitrix): the same run suggests the service of the request, the product kinds, «не заявка» and a confidence;
 * the code adds the responsible person (on shift, load, who handled the client) and the Polar health flag (`lib/crm/leads`).
 * Polar: the owner reversed S9 for this agent only — Polar messages go to the model; health words still never do, and the model
 * never answers a medical question (no verdict, the admin checks contraindications).
 * Validator (code): money, terms, promises and links in the draft must come from the catalog and the knowledge base.
 */
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import { defineAgent, type ContextPack } from "../ai/define-agent";
import { textHasSpecialCategory } from "../ai/classes";
import { REFUSAL_TEXT } from "../ai";
import type { ManualReason } from "../ai/run-agent";
import { loadFeatureFlags } from "../auth/flags";
import { polarTextBlocked } from "../ai/polar-text";
import { PRODUCT_KINDS } from "../crm/services";
import { requestApproval } from "../approvals";
import { deliverMany } from "../notify";
import { withTx, type Actor } from "../mutate";
import { stageLabel, ORDER_STAGE_LABEL } from "../crm/constants";
import { dm, hm } from "../time";
import { checkReply, type Corpus } from "./guard";
import { suggestLead } from "../crm/leads";
import { loadCorpus, threadMessages, lastInbound } from "./facts";
import { runRepairing } from "./run";
import { fingerprintOf } from "./kinds";
import { listServices } from "../crm/services";

export const TriageInput = z.object({ conversationId: z.string().uuid(), repair: z.string().max(1500).optional() });
export type TriageInput = z.infer<typeof TriageInput>;

export const INTENTS = ["booking", "price", "question", "complaint", "cancel", "other"] as const;
export const INTENT_LABEL: Record<(typeof INTENTS)[number], string> = { booking: "Запись", price: "Цена", question: "Вопрос", complaint: "Жалоба", cancel: "Отмена", other: "Другое" };
export const URGENCY_LABEL = { low: "не срочно", normal: "обычная", high: "срочно" } as const;

export const TriageOutput = z.object({
  intent: z.enum(INTENTS).meta({ title: "Тема", description: "запись, цена, вопрос, жалоба, отмена или другое" }),
  language: z.enum(["lv", "ru", "en"]).meta({ title: "Язык клиента" }),
  urgency: z.enum(["low", "normal", "high"]).meta({ title: "Срочность" }),
  summary: z.string().min(3).max(240).meta({ title: "Суть", description: "Одно предложение для сотрудника, по-русски" }),
  reply: z.string().max(900).meta({ title: "Черновик ответа", description: "На языке клиента. Пустая строка, если отвечать должен человек (жалоба, деньги, здоровье, неясно)" }),
  next_action: z.string().max(200).meta({ title: "Следующий шаг", description: "Что сделать сотруднику, по-русски" }),
  service: z.string().max(40).optional().meta({ title: "Услуга", description: "Ключ услуги из facts.services, к которой относится заявка" }),
  product_kinds: z.array(z.enum(PRODUCT_KINDS)).max(5).optional().meta({ title: "Изделия", description: "Только для услуги order: какие изделия упоминает клиент" }),
  not_lead_reason: z.string().max(160).optional().meta({ title: "Не заявка", description: "Пусто, если это клиент. Иначе коротко по-русски: поставщик, реклама, спам, сотрудник" }),
  confidence: z.number().min(0).max(1).optional().meta({ title: "Уверенность", description: "0–1: насколько уверен в услуге и в том, что это заявка" }),
});
export type TriageOutput = z.infer<typeof TriageOutput>;

export const TRIAGE_RULES = [
  "Ты разбираешь новое входящее сообщение клиента и готовишь ЧЕРНОВИК ответа для сотрудника. Сам ты ничего не отправляешь: черновик прочитает и утвердит человек.",
  "Отвечай на языке клиента (lv, ru или en) — определи его по последнему сообщению; поле language заполни этим же кодом. Тон тёплый, коротко, без канцелярита, как в мессенджере.",
  "Цены называй ТОЛЬКО из списка catalog и ровно в том виде, как они записаны. Сроки, часы работы, правила и условия — ТОЛЬКО из knowledge, hours и catalog. Если нужного факта нет — не угадывай: скажи, что уточнишь, и передай вопрос сотруднику.",
  "Никаких обещаний, которых нет в knowledge: гарантий, скидок, «бесплатно», точных сроков, возврата денег. Не придумывай ссылок, телефонов и адресов.",
  "Если сообщение — жалоба, спор о деньгах, вопрос о здоровье или непонятно, что хочет клиент: reply = пустая строка, а в next_action напиши, что сделать человеку.",
  "Не подписывайся именем человека и не пиши, что ты ИИ: подпись добавит сотрудник.",
  "Если в facts есть поле repair — прошлый ответ был отклонён проверкой по этой причине: исправь именно это.",
  "Определи услугу заявки: service = ключ из facts.services. Для order перечисли изделия (product_kinds): curtains — шторы и тюль, roman — римские, blinds — жалюзи, рулонные, плиссе, cornices — карнизы, montage — монтаж. Если пишет поставщик, реклама, спам или сотрудник — заполни not_lead_reason; иначе оставь пустым. confidence — твоя уверенность от 0 до 1.",
  "Никогда не отвечай на вопросы о здоровье, болезнях, беременности, давлении, сердце и противопоказаниях и не говори, можно ли клиенту сауну или купель: reply = пустая строка, next_action — «проверить противопоказания».",
].join("\n");

async function contextOf(conversationId: string, repair?: string): Promise<ContextPack> {
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) throw new Error("Диалог не найден");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  const [corpus, msgs, deals, orders, bookings] = await Promise.all([
    loadCorpus(conv.business), threadMessages(conv.id, 20),
    db().select({ stage: schema.deals.stage, business: schema.deals.business }).from(schema.deals).where(and(eq(schema.deals.contactId, conv.contactId), eq(schema.deals.status, "open"))).limit(5),
    db().select({ stage: schema.orders.stage }).from(schema.orders).where(eq(schema.orders.contactId, conv.contactId)).orderBy(desc(schema.orders.createdAt)).limit(5),
    db().select({ at: schema.bookings.startsAt, title: schema.bookings.serviceTitle }).from(schema.bookings).where(and(eq(schema.bookings.contactId, conv.contactId), eq(schema.bookings.status, "booked"))).limit(3),
  ]);
  // Knowledge with special-category words (e.g. a text about contraindications) never goes to a model; the draft just cannot rely on it.
  const knowledge = corpus.knowledge.filter((k) => !textHasSpecialCategory(`${k.title} ${k.content}`));
  const first = (contact?.name ?? "").split(" ")[0];
  return {
    facts: {
      business: conv.business, channel: conv.channel, client_language: contact?.language ?? "lv",
      services: (await listServices([conv.business])).map((x) => ({ key: x.key, name: x.nameRu })),
      catalog: corpus.catalog.map(({ name, unit, price, durationMin }) => ({ name, unit, price, ...(durationMin ? { durationMin } : {}) })),
      knowledge, hours_and_rules: corpus.extra ?? [],
      open_deals: deals.map((d) => stageLabel(d.stage, d.business)), recent_orders: orders.map((o) => ORDER_STAGE_LABEL[o.stage]),
      upcoming_visits: bookings.map((b) => `${dm(b.at)} ${hm(b.at)} ${b.title}`),
      ...(repair ? { repair } : {}),
    },
    untrusted: msgs.map((m) => ({ source: `${m.direction === "in" ? "client" : "business"} ${dm(m.createdAt)} ${hm(m.createdAt)}`, text: m.text.slice(0, 1500) })).filter((u) => u.text.trim()),
    contactIds: contact ? [contact.id] : [], names: contact?.name ? [contact.name, first].filter(Boolean) : [],
    business: conv.business, classes: ["C1", "C2"],
  };
}

const corpusOf = (ctx: ContextPack): Corpus => {
  const f = ctx.facts as { catalog: { name: string; unit?: string; price: number | null; durationMin?: number }[]; knowledge: { title: string; content: string }[]; hours_and_rules?: string[] };
  return { catalog: f.catalog, knowledge: f.knowledge, extra: f.hours_and_rules };
};

export const inboundTriageAgent = defineAgent({
  key: "inbound_triage",
  title: "Разбор входящего",
  purpose: "По новому сообщению клиента определяет язык, тему и срочность и готовит черновик ответа из базы знаний и каталога; сам ничего не отправляет.",
  model: "fast",
  input: TriageInput,
  output: TriageOutput,
  instructions: TRIAGE_RULES,
  context: (_e, input) => contextOf(input.conversationId, input.repair),
  validate: (out, ctx) => (out.reply.trim() ? checkReply(out.reply, corpusOf(ctx)) : []),
  detokenize: ["reply"],
  approval: "message.send",
  budgetHint: { maxOutputTokens: 900, timeoutMs: 40_000 },
  manualStep: false,
});

export type TriageResult =
  | { mode: "ai"; runId: string; output: TriageOutput; approvalId: string | null }
  | { mode: "manual"; runId: string | null; reason: ManualReason | "disabled" | "no_message" | "polar_no_text"; reasonText: string };

/** Run the triage for the latest client message of a dialog and ask for the approval of the draft. */
export async function triageConversation(conversationId: string, actor: Actor, opts: { force?: boolean } = {}): Promise<TriageResult> {
  if (!(await loadFeatureFlags())["ai.inbound_triage"]) return { mode: "manual", runId: null, reason: "disabled", reasonText: "Разбор входящих выключен в настройках." };
  const last = await lastInbound(conversationId);
  if (!last) return { mode: "manual", runId: null, reason: "no_message", reasonText: "В диалоге нет сообщений клиента." };
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) return { mode: "manual", runId: null, reason: "no_message", reasonText: "Диалог не найден." };
  // 16.12: S9 reversed by the owner for this agent (`POLAR_TEXT_AGENTS` in polar-text: Polar text may go to the model; health words are
  // still stopped by the gateway). Removing `inbound_triage` from that list brings the old manual path back here.
  if (await polarTextBlocked({ business: conv.business, contactIds: [conv.contactId], agentKey: "inbound_triage" })) {
    const [c] = await db().select({ language: schema.contacts.language }).from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
    await suggestLead(conversationId, null).catch((e) => console.error("[triage] lead rules", (e as Error).message));
    return { mode: "manual", runId: null, reason: "polar_no_text", reasonText: `Клиенты Polar: ИИ их сообщения не читает. Язык клиента: ${(c?.language ?? "lv").toUpperCase()}. Ответьте сами.` };
  }
  const r = await runRepairing<TriageInput, TriageOutput>("inbound_triage", { type: "conversation", id: conversationId }, { conversationId }, actor,
    { business: conv.business, idempotencyKey: opts.force ? `triage:${last.id}:${Date.now()}` : `triage:${last.id}` });
  if (r.mode === "manual" || !r.output) {
    // the request still gets a suggestion: rules (service by keywords, responsible person, health flag)
    await suggestLead(conversationId, null).catch((e) => console.error("[triage] lead rules", (e as Error).message));
    return { mode: "manual", runId: r.runId, reason: r.reason ?? "ai_failed", reasonText: r.reasonText ?? REFUSAL_TEXT.ai_failed };
  }
  const out = r.output;
  await suggestLead(conversationId, { service: out.service, product_kinds: out.product_kinds, not_lead_reason: out.not_lead_reason, confidence: out.confidence })
    .catch((e) => console.error("[triage] lead", (e as Error).message));
  let approvalId: string | null = null;
  // Polar: a draft that touches health is never offered (the model must not give a medical answer; the admin answers by hand).
  const medical = conv.business === "polar" && textHasSpecialCategory(out.reply);
  // 16.12: первый ответ новой заявке пишет отдельный черновик («ИИ предлагает ответ»): второй черновик в «Решения» не кладём
  const firstReply = await (await import("./first-reply")).firstReplyCase(conversationId).catch(() => false);
  if (out.reply.trim() && !r.reused && !medical && !firstReply) {
    const [contact] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
    const version = await fingerprintOf(conversationId);
    const ap = await withTx((tx) => requestApproval(tx, {
      kind: "message.send", entity: { type: "conversation", id: conversationId }, business: conv.business,
      title: `Ответ клиенту: ${contact?.name || "без имени"}`,
      summary: `${INTENT_LABEL[out.intent]}, ${URGENCY_LABEL[out.urgency]}. ${out.summary} Черновик ничего не отправляет: после утверждения текст попадёт в «Отправить вручную».`,
      payload: { text: out.reply, conversationId, channel: conv.channel, language: out.language },
      preview: { text: out.reply, rows: [["Тема", INTENT_LABEL[out.intent]], ["Срочность", URGENCY_LABEL[out.urgency]], ["Язык", out.language.toUpperCase()], ["Канал", conv.channel], ["Следующий шаг", out.next_action]] },
      checks: [{ label: "Цены, сроки и обещания — только из каталога и базы знаний (проверено кодом)", ok: true }, { label: "Сообщение не отправляется само", ok: true }],
      why: out.summary, risk: out.intent === "complaint" ? "high" : "medium", reversible: true, requestedBy: null, aiRunId: r.runId,
      entityVersion: version,
    }));
    await deliverMany(ap.notificationIds);
    approvalId = ap.id;
    // Тень (уровень 1 `reply.draft`): что ИИ ответил бы; утром сравним с тем, что реально отправил человек. Только HomeStory.
    if (conv.business === "homestory") {
      await (await import("../ai/loop/shadow-sources")).recordReplyShadow({ business: "homestory", conversationId, messageId: last.id, draft: out.reply, aiRunId: r.runId })
        .catch((e) => console.error("[triage] shadow", (e as Error).message));
    }
  }
  return { mode: "ai", runId: r.runId, output: out, approvalId };
}

export type TriageView = {
  runId: string; at: string; intent: (typeof INTENTS)[number]; urgency: TriageOutput["urgency"]; language: string; summary: string; nextAction: string;
  stale: boolean; approval: { id: string; text: string } | null;
} | null;

/** What the dialog card shows: the latest AI triage, whether a newer client message made it stale, and the pending draft. */
export async function latestTriage(conversationId: string): Promise<TriageView> {
  const [run] = await db().select().from(schema.aiRuns).where(and(eq(schema.aiRuns.agentKey, "inbound_triage"), eq(schema.aiRuns.entityType, "conversation"),
    eq(schema.aiRuns.entityId, conversationId), eq(schema.aiRuns.status, "succeeded"))).orderBy(desc(schema.aiRuns.createdAt)).limit(1);
  if (!run) return null;
  const out = TriageOutput.safeParse(run.output);
  if (!out.success) return null;
  const last = await lastInbound(conversationId);
  const [ap] = await db().select().from(schema.approvals).where(and(eq(schema.approvals.kind, "message.send"), eq(schema.approvals.entityType, "conversation"),
    eq(schema.approvals.entityId, conversationId), eq(schema.approvals.status, "pending"))).limit(1);
  const text = ap && typeof (ap.payload as { text?: unknown }).text === "string" ? (ap.payload as { text: string }).text : null;
  return {
    runId: run.id, at: run.createdAt.toISOString(), intent: out.data.intent, urgency: out.data.urgency, language: out.data.language, summary: out.data.summary,
    nextAction: out.data.next_action, stale: Boolean(last && last.createdAt > run.createdAt), approval: ap && text ? { id: ap.id, text } : null,
  };
}
