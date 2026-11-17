/** Public side of an invoice: the client link `/i/<token>` (client_links, purpose `invoice`), the page data, the text of the message. */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Invoice, InvoiceLine, PaymentLink } from "../db/schema";
import { NotFound, UserError } from "../crm/errors";
import { createLink, revokeLinksFor, type CreatedLink } from "../links";
import { withTx, type Actor } from "../mutate";
import { fmtMoney } from "../money";
import { getInvoice, isUuid } from "./service";
import { sellerDetails } from "./seller";
import type { Lang } from "./texts";

/** A link to an invoice: one live link per invoice (a new one replaces the old). Drafts and void invoices get none. */
export async function issueInvoiceLink(invoiceId: string, actor: Actor): Promise<CreatedLink> {
  const { invoice } = await getInvoice(invoiceId);
  if (!invoice.number || invoice.status === "draft") throw new UserError("Сначала выставьте счёт: у черновика нет номера и ссылки.", 409);
  if (invoice.status === "void") throw new UserError("Счёт аннулирован: ссылка не выдаётся.", 409);
  return withTx(async (tx) => {
    await revokeLinksFor(tx, { type: "invoice", id: invoice.id }, actor, "invoice");
    return createLink(tx, {
      purpose: "invoice", ref: { type: "invoice", id: invoice.id }, contactId: invoice.contactId, business: invoice.business, lang: invoice.language,
    }, actor);
  });
}

export type PublicInvoiceView = {
  invoice: Invoice; lines: InvoiceLine[]; lang: Lang; sellerMissing: boolean; payLink: PaymentLink | null;
  /** Hidden from the client: a draft is not yet an invoice. */
  hidden: boolean;
};

export async function loadPublicInvoice(id: string): Promise<PublicInvoiceView | null> {
  if (!isUuid(id)) return null;
  let full;
  try { full = await getInvoice(id); } catch (e) { if (e instanceof NotFound) return null; throw e; }
  const { invoice, lines } = full;
  if (!invoice.number || invoice.status === "draft") return { invoice, lines, lang: invoice.language, sellerMissing: false, payLink: null, hidden: true };
  const [payLink] = invoice.status === "issued" || invoice.status === "partial"
    ? await db().select().from(schema.paymentLinks).where(and(eq(schema.paymentLinks.invoiceId, id), eq(schema.paymentLinks.status, "active"))).orderBy(desc(schema.paymentLinks.createdAt)).limit(1)
    : [];
  return { invoice, lines, lang: invoice.language, sellerMissing: !invoice.seller.name.trim(), payLink: payLink ?? null, hidden: false };
}

/** The message that goes with the link (the client's language). */
export function invoiceMessageText(inv: Pick<Invoice, "number" | "totalCents" | "dueDate" | "buyer">, url: string, lang: Lang): string {
  const first = (inv.buyer.name || "").split(/\s+/)[0] || "";
  const sum = fmtMoney(inv.totalCents, { decimals: "always" });
  const due = inv.dueDate ? `${inv.dueDate.slice(8, 10)}.${inv.dueDate.slice(5, 7)}.${inv.dueDate.slice(0, 4)}` : "";
  if (lang === "lv") return `${first ? `Labdien, ${first}! ` : "Labdien! "}Izrakstījām rēķinu ${inv.number} par ${sum}${due ? `, apmaksāt līdz ${due}` : ""}. Rēķins un PDF: ${url}`;
  if (lang === "en") return `${first ? `Hello ${first}! ` : "Hello! "}We have issued invoice ${inv.number} for ${sum}${due ? `, due ${due}` : ""}. Invoice and PDF: ${url}`;
  return `${first ? `Здравствуйте, ${first}! ` : "Здравствуйте! "}Выставили счёт ${inv.number} на ${sum}${due ? `, оплатить до ${due}` : ""}. Счёт и PDF: ${url}`;
}

export { sellerDetails };
