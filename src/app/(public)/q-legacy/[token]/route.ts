import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { computeTotals, linkAlive, quoteAwaitsApproval, quoteByToken, vatSettings } from "@/lib/quote";
import { renderGone, renderQuote } from "@/lib/quote-html";

// Публичная страница КП: вне (app), без входа (middleware пускает ^/q/). Заголовки задаём вручную.
export const dynamic = "force-dynamic";

const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const company = await getSetting("homestory.company");
  const gone = () => new Response(renderGone(company), { status: 410, headers: HEADERS });
  try {
    const q = await quoteByToken(token);
    // Несуществующий, отозванный и давно просроченный токен выглядят одинаково (410): перебором не отличить.
    if (!q || !linkAlive(q, await getSetting("homestory.quoteLinkGraceDays"))) return gone();
    if (q.status === "draft" && (await quoteAwaitsApproval(q.id))) return gone();
    let firstName = "";
    let orderNumber: number | null = null;
    if (q.orderId) {
      const [row] = await db().select({ name: schema.contacts.name, number: schema.orders.number }).from(schema.orders)
        .innerJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId)).where(eq(schema.orders.id, q.orderId));
      firstName = (row?.name ?? "").trim().split(/\s+/)[0] ?? "";
      orderNumber = row?.number ?? null;
    }
    const [liveVat, texts] = await Promise.all([vatSettings(), getSetting("homestory.quoteTexts")]);
    const vat = q.vat ?? liveVat;
    const totals = await computeTotals(q, vat);
    const html = renderQuote(q, { firstName, orderNumber, totals, company, vat, greeting: texts[q.language]?.greeting ?? texts.ru.greeting });
    return new Response(html, { status: 200, headers: HEADERS });
  } catch (e) {
    console.error("[q-legacy]", e instanceof Error ? `${e.name}: ${e.message.slice(0, 200)}` : "error"); // not the object: pg errors carry parameters
    return new Response("Сервис временно недоступен. Попробуйте через минуту.", { status: 503, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
  }
}
