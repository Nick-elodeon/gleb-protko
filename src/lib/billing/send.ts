/**
 * «Отправить клиенту» (wave 5C). Money towards a client always passes a person (Q3): an approver sends at once, anyone else
 * asks the approval `outbox.send` (entity = invoice) and the decision carries the delivery out (registry `run`).
 * Delivery: a connected channel → the message goes out; otherwise a task «Отправить вручную» with the ready text and the link.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { UserError } from "../crm/errors";
import { holdsAuthority, requestApproval } from "../approvals";
import { deliverMany } from "../notify";
import { createTask } from "../crm/tasks";
import { channelConfigured } from "../crm/channels";
import { checkSend } from "../consent/gate";
import { isOutboundPaused } from "../autopilot/pause";
import { emit, mutate, userActor, withTx, type Actor } from "../mutate";
import { fmtMoney } from "../money";
import { addRigaDays } from "../time";
import { getInvoice } from "./service";
import { invoiceMessageText, issueInvoiceLink } from "./public";

export type DeliverResult = { via: "channel" | "manual"; url: string; text: string; taskId: string | null; link: { id: string; expiresAt: Date | null } };

/** Do the delivery (after the approval, or at once for an approver). Idempotence: every call makes a new link and replaces the old. */
export async function deliverInvoice(invoiceId: string, actor: Actor): Promise<DeliverResult> {
  const { invoice } = await getInvoice(invoiceId);
  if (!invoice.number || invoice.status === "draft" || invoice.status === "void") throw new UserError("Отправить можно только выставленный, не аннулированный счёт.", 409);
  const link = await issueInvoiceLink(invoiceId, actor);
  const text = invoiceMessageText(invoice, link.url, invoice.language);
  const { preferredConversation, ensureConversation, sendMessage } = await import("../crm/service");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, invoice.contactId));
  if (!contact) throw new UserError("Клиент не найден: возможно, его удалили.", 422);
  let via: "channel" | "manual" = "manual";
  let taskId: string | null = null;
  const real = await preferredConversation(contact.id, invoice.business);
  const channel = real?.channel ?? (contact.phone ? "whatsapp" : contact.email ? "email" : null);
  const gate = await checkSend({ contactId: contact.id, channel, marketing: false });
  if (gate.ok && channel && channelConfigured(invoice.business, channel) && !(await isOutboundPaused())) {
    const conv = real ?? (await ensureConversation(contact, invoice.business, channel));
    if (conv) {
      const r = await sendMessage(conv.id, text, { actor: actor.kind === "user" ? "user" : "automation", authorId: actor.kind === "user" ? actor.id ?? null : null });
      if (r.message.delivery !== "failed") via = "channel";
    }
  }
  await withTx(async (tx) => {
    if (via === "manual") {
      const t = await createTask(tx, {
        title: `Отправить счёт ${invoice.number} · ${invoice.buyer.name}`.slice(0, 200), kind: "outbox", draft: text, channel: channel ?? null, contactId: contact.id, business: invoice.business,
        orderId: invoice.orderId, dueAt: addRigaDays(new Date(), 1), refKey: `invoice.send:${invoice.id}:${link.id}`,
        description: `Счёт ${invoice.number} на ${fmtMoney(invoice.totalCents, { decimals: "always" })}: канал не подключён, отправьте текст со ссылкой сами и отметьте отправленным.`,
      }, actor);
      taskId = t.id;
    }
    await tx.update(schema.invoices).set({ sentAt: new Date(), updatedAt: new Date() }).where(eq(schema.invoices.id, invoiceId));
    await mutate(tx, { entityType: "invoice", entityId: invoiceId, action: "status", actor, changes: { sent: [null, via] } });
    await emit(tx, "invoice.sent", {
      data: { invoiceId, number: invoice.number!, via }, entity: { type: "invoice", id: invoiceId }, business: invoice.business, actor, dedupeKey: `invoice.sent:${link.id}`,
    });
  });
  return { via, url: link.url, text, taskId, link: { id: link.id, expiresAt: link.expiresAt } };
}

export type SendOutcome = { status: "sent"; delivery: DeliverResult } | { status: "approval"; approvalId: string };

/** The button. An approver (or the owner) delivers now; others ask the approval. */
export async function sendInvoice(session: Session, invoiceId: string): Promise<SendOutcome> {
  const { invoice } = await getInvoice(invoiceId);
  if (!invoice.number || invoice.status === "draft" || invoice.status === "void") throw new UserError("Отправить можно только выставленный, не аннулированный счёт.", 409);
  if (holdsAuthority(session, { amountCents: null, business: invoice.business })) {
    return { status: "sent", delivery: await deliverInvoice(invoiceId, userActor(session.userId)) };
  }
  const r = await withTx((tx) => requestApproval(tx, {
    kind: "outbox.send", entity: { type: "invoice", id: invoiceId }, title: `Отправить счёт ${invoice.number} клиенту`, summary: `Счёт на ${fmtMoney(invoice.totalCents, { decimals: "always" })} уходит клиенту со ссылкой.`,
    payload: {}, preview: { rows: [["Счёт", invoice.number], ["Сумма", fmtMoney(invoice.totalCents, { decimals: "always" })], ["Клиент", invoice.buyer.name]] },
    risk: "medium", amountCents: invoice.totalCents, requestedBy: session.userId, business: invoice.business, reversible: false,
    dedupeKey: undefined, entityVersion: `${invoice.number}:${invoice.totalCents}`,
  }));
  await deliverMany(r.notificationIds);
  return { status: "approval", approvalId: r.id };
}
