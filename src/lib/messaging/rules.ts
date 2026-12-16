/**
 * Processes of package 5A (SPEC §6 #38–40, #n): `crm.inbound_triage`, `crm.night_autoreply`, `hs.quote_draft`, `crm.profile_extractor`.
 * Level meaning here: the AI steps prepare DRAFTS (approvals, chips) — they never send; the night auto-reply is a template.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { defineRule, type RunOutcome } from "../engine/registry";
import { skipped } from "../engine/actions";
import { isManualConversation } from "../crm/service";
import { triageConversation } from "./triage";
import { draftQuoteFromMeasure } from "./quote-draft";
import { extractProfile } from "./profile";
import { nightAutoreply, nightKey } from "./night";
import { ymd } from "../time";
import { SYSTEM } from "../mutate";

const cid = (ev: { payload: unknown }) => (ev.payload as { conversationId: string }).conversationId;
const aiOutcome = (mode: string, reason: string | undefined, text: string, entity: { type: string; id: string }, contactId?: string | null): RunOutcome =>
  mode === "ai"
    ? { status: "succeeded", entity, contactId: contactId ?? null, steps: [{ action: "agent.run", status: "ok", output: { text } }] }
    : { status: "skipped", entity, contactId: contactId ?? null, reason: reason ?? "ИИ не обработал: ответ вручную", steps: [{ action: "agent.run", status: "skipped", output: { reason } }] };

defineRule({
  key: "crm.inbound_triage", title: "Разбор входящего сообщения", business: null,
  on: ["conversation.message_received"], defaultLevel: 3, maxLevel: 3, requires: ["ИИ"], staleAfterMin: 6 * 60,
  idempotencyKey: (ev) => `crm.inbound_triage:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event }) => {
    if (cfg.level <= 0) return skipped("Режим «Вручную»");
    const id = cid(event);
    const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, id));
    if (!conv) return skipped("диалог не найден");
    if (isManualConversation(conv)) return skipped("ручной диалог (записанный звонок)");
    const r = await triageConversation(id, SYSTEM);
    const entity = { type: "conversation", id };
    return r.mode === "ai"
      ? aiOutcome("ai", undefined, r.approvalId ? "черновик ответа в «Решениях»" : "ответ человеку: черновика нет", entity, conv.contactId)
      : aiOutcome("manual", r.reasonText, "", entity, conv.contactId);
  },
});

defineRule({
  key: "crm.first_reply", title: "ИИ-ответ на первое сообщение", business: null,
  on: ["conversation.message_received"], defaultLevel: 3, maxLevel: 4, requires: ["ИИ"], staleAfterMin: 12 * 60,
  idempotencyKey: (ev) => `crm.first_reply:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event }) => {
    // Режим задаёт «Настройки → Распределение» (Выключено / Черновик на одобрение / Отправлять сам); уровень 0 — выключить процесс целиком.
    if (cfg.level <= 0) return skipped("Режим «Вручную»");
    const { firstReplyFor } = await import("./first-reply");
    // «когда ответим» и «ночь» — на момент черновика (обычно сразу после сообщения)
    const r = await firstReplyFor(cid(event));
    if (r.status === "skipped") return skipped(r.reason);
    return {
      status: "succeeded", entity: { type: "conversation", id: cid(event) }, effectiveLevel: r.status === "auto_sent" ? 4 : 3,
      steps: [{ action: r.status === "auto_sent" ? "message.send" : "message.draft", status: "ok", output: { source: r.source } }],
    };
  },
});

defineRule({
  key: "crm.night_autoreply", title: "Ночной автоответ", business: null,
  on: ["conversation.message_received"], defaultLevel: 0, maxLevel: 4, requires: ["канал"], staleAfterMin: 8 * 60,
  defaultParams: { quietFrom: 22, quietTo: 8, text: "" },
  idempotencyKey: (ev) => `crm.night_autoreply:${cid(ev)}:${nightKey(ev.occurredAt)}`,
  run: async ({ cfg, event }) => {
    const r = await nightAutoreply(cid(event), cfg.level, event.occurredAt, {
      quietFrom: cfg.params.quietFrom as number, quietTo: cfg.params.quietTo as number, text: typeof cfg.params.text === "string" ? cfg.params.text : "",
    });
    if (r.status === "skipped") return skipped(r.reason ?? "не нужен");
    return {
      status: "succeeded", entity: { type: "conversation", id: cid(event) }, effectiveLevel: r.status === "sent" ? 4 : 3, reason: r.reason,
      steps: [{ action: r.status === "sent" ? "message.send" : "message.draft", status: "ok", output: { template: "night" } }],
    };
  },
});

defineRule({
  key: "hs.quote_draft", title: "Черновик КП из замера", business: "homestory",
  on: ["order.measurement_recorded"], defaultLevel: 3, maxLevel: 3, requires: ["ИИ"], staleAfterMin: 24 * 60,
  idempotencyKey: (ev) => `hs.quote_draft:${ev.entityId}:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event }) => {
    if (cfg.level <= 0) return skipped("Режим «Вручную»");
    const r = await draftQuoteFromMeasure(event.entityId!, SYSTEM);
    const entity = { type: "order", id: event.entityId! };
    return r.mode === "ai" ? aiOutcome("ai", undefined, "черновик КП в «Решениях»", entity) : aiOutcome("manual", r.reasonText, "", entity);
  },
});

defineRule({
  key: "crm.profile_extractor", title: "Понимание клиента", business: null,
  on: ["conversation.message_received"], defaultLevel: 4, maxLevel: 4, requires: ["ИИ"], staleAfterMin: 24 * 60,
  idempotencyKey: (ev) => `crm.profile_extractor:${cid(ev)}:${ymd(ev.occurredAt)}`,
  run: async ({ cfg, event }) => {
    if (cfg.level <= 0) return skipped("Режим «Вручную»");
    const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, cid(event)));
    if (!conv) return skipped("диалог не найден");
    const r = await extractProfile(conv.contactId, SYSTEM, { idempotencyKey: `profile:${conv.contactId}:${ymd(event.occurredAt)}` });
    const entity = { type: "contact", id: conv.contactId };
    return r.mode === "ai" ? aiOutcome("ai", undefined, `предложений: ${r.added}`, entity, conv.contactId) : aiOutcome("manual", r.reasonText, "", entity, conv.contactId);
  },
});
