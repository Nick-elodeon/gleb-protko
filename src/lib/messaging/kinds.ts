/**
 * Approval kinds of package 5A: `message.send` (an AI draft of a reply) and `quote.draft` (an AI draft of a quote).
 * No import of the approvals registry here (circular): the registry registers these specs.
 * `message.send` never sends by itself in 5A: approving puts the text into «Отправить вручную» (an outbox task with the draft);
 * package 5B switches the effect to the channel when it is connected.
 */
import { createHash } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Approval } from "../db/schema";
import type { KindSpec } from "../approvals/registry";
import { markReview } from "./review";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

/** Fingerprint of a dialog for «Устарел»: the id of the last client message. A newer client message makes the draft stale. */
export async function fingerprintOf(conversationId: string): Promise<string | null> {
  if (!UUID.test(conversationId)) return null;
  const [m] = await db().select({ id: schema.messages.id }).from(schema.messages)
    .where(eq(schema.messages.conversationId, conversationId)).orderBy(desc(schema.messages.createdAt)).limit(1);
  return m ? sha(m.id) : null;
}

/** Fingerprint of the measurement of an order: changing the measurement makes the quote draft stale. */
export async function measureFingerprint(orderId: string): Promise<string | null> {
  if (!UUID.test(orderId)) return null;
  const [o] = await db().select({ items: schema.orders.items }).from(schema.orders).where(eq(schema.orders.id, orderId));
  return o ? sha(o.items) : null;
}

async function runSend(a: Approval) {
  if (a.entityType !== "conversation" || !a.entityId) return;
  const text = String(((a.editedPayload ?? a.payload) as { text?: unknown }).text ?? "").trim();
  if (!text) return;
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, a.entityId));
  if (!conv) return;
  const [contact] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  const { createAutoTask } = await import("../crm/tasks");
  const { inWindow } = await import("../crm/tasks");
  await createAutoTask({
    refKey: `msg:${a.id}`, title: `Отправить ответ: ${contact?.name || "клиент"}`, dueAt: await inWindow(new Date()), business: conv.business,
    contactId: conv.contactId, draft: text, channel: conv.channel,
  });
}

async function runQuote(a: Approval, ctx: { actorId: string | null; actorName: string | null }) {
  const { applyQuoteDraft } = await import("./quote-draft");
  await applyQuoteDraft(a, { id: ctx.actorId, name: ctx.actorName ?? undefined });
}

export const MESSAGING_KINDS: Record<string, KindSpec> = {
  "message.send": { label: "Ответ клиенту", primary: "Утвердить ответ", group: "Сообщения клиентам", version: fingerprintOf, run: (a) => runSend(a) },
  // 16.12: первый ответ новой заявке, который написал ИИ; «Отправить» отправляет клиенту (правка текста — урок), «Отклонить» = «Не отправлять».
  "inbox.first_reply": {
    label: "Первый ответ клиенту", primary: "Отправить", group: "Сообщения клиентам", editable: ["text"],
    run: async (a, ctx) => (await import("./first-reply")).runFirstReplyApproval(a, ctx),
  },
  "quote.draft": { label: "Черновик коммерческого предложения", primary: "Сделать черновик предложения", group: "Предложения и скидки", version: measureFingerprint, run: (a, ctx) => runQuote(a, ctx) },
};

/** The first human verdict of an approval is the review of the AI run behind it. */
export async function reviewApproval(a: Pick<Approval, "aiRunId" | "status" | "editedPayload">): Promise<void> {
  if (!a.aiRunId) return;
  if (a.status === "rejected") await markReview(a.aiRunId, "rejected");
  else if (a.status === "approved") await markReview(a.aiRunId, a.editedPayload && Object.keys(a.editedPayload).length ? "edited" : "accepted");
}
