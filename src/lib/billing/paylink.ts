/**
 * Payment links (wave 5C). The provider is chosen by the owner later (DEFERRED): this file is the INTERFACE, the registry, the
 * link table and the webhook handler. No provider is registered and no key is stored by default — the invoice has the manual
 * «Отметить оплачено» (`markInvoicePaid` → `recordPayment`).
 *
 * Webhook rules (any provider): the signature is verified by the provider adapter over the RAW body (bad → 401, nothing read);
 * the event id is the idempotency key (a repeat → 200 `duplicate`, nothing recorded twice: the payment itself carries
 * `clientKey = plink:<provider>:<eventId>`); an unknown link is answered 202 and recorded as such, never as a payment.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { PaymentLink } from "../db/schema";
import { UserError } from "../crm/errors";
import { getSetting } from "../settings";
import { mutate, withTx, type Actor } from "../mutate";
import { recordPayment } from "../crm/payments";
import { getInvoice } from "./service";

export type CreateLinkInput = { invoiceId: string; number: string; amountCents: number; currency: string; description: string };
export type CreatedProviderLink = { externalId: string; url: string };
export type WebhookEvent = {
  /** Provider's event id: the idempotency key. */
  eventId: string;
  type: "payment.succeeded" | "payment.failed" | "link.expired" | "other";
  /** The id returned by `createLink` (our link). */
  externalId: string;
  amountCents?: number;
  paidAt?: Date;
  method?: "card" | "transfer" | "other";
};

export interface PaymentLinkProvider {
  readonly key: string;
  readonly label: string;
  createLink(input: CreateLinkInput): Promise<CreatedProviderLink>;
  /** Verify the signature over the raw body and parse it. `null` = bad signature or unreadable body. Never throws. */
  parseWebhook(rawBody: string, headers: Headers): WebhookEvent | null;
}

const g = globalThis as unknown as { __gpPayProviders?: Map<string, PaymentLinkProvider> };
const registry = () => (g.__gpPayProviders ??= new Map());
export const registerPaymentProvider = (p: PaymentLinkProvider) => void registry().set(p.key, p);
export const unregisterPaymentProvider = (key: string) => void registry().delete(key);
export const getPaymentProvider = (key: string): PaymentLinkProvider | null => registry().get(key) ?? null;

/** The provider chosen in settings (`manual` / unknown / not registered → null). */
export async function activeProvider(): Promise<PaymentLinkProvider | null> {
  const key = await getSetting("money.paymentProvider");
  return key && key !== "manual" ? getPaymentProvider(key) : null;
}

export async function createPaymentLink(invoiceId: string, actor: Actor): Promise<PaymentLink> {
  const p = await activeProvider();
  if (!p) throw new UserError("Платёжный провайдер не подключён: пока отмечайте оплату вручную («Отметить оплачено»).", 409);
  const { invoice } = await getInvoice(invoiceId);
  if (invoice.kind !== "invoice" || !invoice.number || (invoice.status !== "issued" && invoice.status !== "partial")) throw new UserError("Ссылка на оплату делается для выставленного неоплаченного счёта.", 409);
  const amountCents = invoice.totalCents - invoice.paidCents;
  const made = await p.createLink({ invoiceId, number: invoice.number, amountCents, currency: invoice.currency, description: `Счёт ${invoice.number}` });
  return withTx(async (tx) => {
    await tx.update(schema.paymentLinks).set({ status: "cancelled" }).where(and(eq(schema.paymentLinks.invoiceId, invoiceId), eq(schema.paymentLinks.status, "active")));
    const [row] = await tx.insert(schema.paymentLinks).values({
      invoiceId, provider: p.key, externalId: made.externalId, url: made.url, amountCents, createdBy: actor.kind === "user" ? actor.id ?? null : null,
    }).returning();
    await mutate(tx, { entityType: "invoice", entityId: invoiceId, action: "update", actor, changes: { paymentLink: [null, `${p.key}:${amountCents}`] } });
    return row;
  });
}

export type WebhookOutcome = { status: 200 | 202 | 401 | 404; body: { ok: boolean; duplicate?: boolean; outcome?: string; error?: string } };

export async function handlePaymentWebhook(providerKey: string, rawBody: string, headers: Headers): Promise<WebhookOutcome> {
  const provider = getPaymentProvider(providerKey);
  if (!provider) return { status: 404, body: { ok: false, error: "Провайдер не подключён." } };
  const ev = provider.parseWebhook(rawBody, headers);
  if (!ev || !ev.eventId) return { status: 401, body: { ok: false, error: "Подпись не подошла." } };
  const E = schema.paymentEvents;
  const [seen] = await db().select({ id: E.eventId }).from(E).where(and(eq(E.provider, provider.key), eq(E.eventId, ev.eventId)));
  if (seen) return { status: 200, body: { ok: true, duplicate: true } };

  let outcome = "ignored";
  let invoiceId: string | null = null;
  const [link] = await db().select().from(schema.paymentLinks).where(and(eq(schema.paymentLinks.provider, provider.key), eq(schema.paymentLinks.externalId, ev.externalId)));
  if (!link) outcome = "unknown_link";
  else {
    invoiceId = link.invoiceId;
    if (ev.type === "payment.succeeded") {
      const { invoice } = await getInvoice(link.invoiceId);
      const amount = ev.amountCents ?? link.amountCents;
      if (!Number.isInteger(amount) || amount <= 0) outcome = "bad_amount";
      else if (invoice.status === "draft") outcome = "invoice_draft";
      else {
        await recordPayment({
          contactId: invoice.contactId, business: invoice.business, orderId: invoice.orderId, invoiceId: invoice.id, amountCents: amount, method: ev.method ?? "transfer",
          kind: "payment", paidAt: ev.paidAt, note: `Счёт ${invoice.number}, ${provider.label}${invoice.status === "void" ? " (счёт аннулирован: проверьте возврат)" : ""}`,
          clientKey: `plink:${provider.key}:${ev.eventId}`, actor: { name: provider.label },
        });
        await db().update(schema.paymentLinks).set({ status: "paid" }).where(eq(schema.paymentLinks.id, link.id));
        outcome = "recorded";
      }
    } else if (ev.type === "link.expired") {
      await db().update(schema.paymentLinks).set({ status: "cancelled" }).where(and(eq(schema.paymentLinks.id, link.id), eq(schema.paymentLinks.status, "active")));
      outcome = "link_expired";
    } else outcome = ev.type;
  }
  await db().insert(E).values({ provider: provider.key, eventId: ev.eventId, kind: ev.type, invoiceId, outcome }).onConflictDoNothing();
  return { status: outcome === "unknown_link" ? 202 : 200, body: { ok: outcome !== "unknown_link", outcome } };
}
