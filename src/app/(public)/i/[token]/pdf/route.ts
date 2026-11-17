import { resolveLink, goneResponse, hitRate, ipHash, tooManyResponse, maskPath, PUBLIC_HEADERS } from "@/lib/links";
import { loadPublicInvoice } from "@/lib/billing/public";
import { renderInvoicePdf } from "@/lib/billing/invoice-pdf";

export const dynamic = "force-dynamic";

/** PDF of the invoice for the client: the link is checked again (the middleware already answered 410 for bad tokens), 30 PDFs per 10 minutes per address. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await resolveLink(token, { purpose: "invoice" });
  if (!r.ok) return goneResponse();
  const rate = await hitRate(`pub:i:pdf:${ipHash(req)}`, { max: 30, windowMs: 10 * 60_000 });
  if (!rate.ok) return tooManyResponse(rate.retryAfterSec);
  try {
    const v = await loadPublicInvoice(r.link.refId);
    if (!v || v.hidden || v.invoice.status === "void") return goneResponse();
    const buf = renderInvoicePdf({ invoice: v.invoice, lines: v.lines, sellerMissing: v.sellerMissing });
    const name = `${v.invoice.number}.pdf`.replace(/[^A-Za-z0-9._-]/g, "_");
    return new Response(new Uint8Array(buf), {
      headers: { ...PUBLIC_HEADERS, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Content-Length": String(buf.length), "Content-Security-Policy": "default-src 'none'; sandbox" },
    });
  } catch (e) {
    console.error("[i.pdf]", maskPath(new URL(req.url).pathname), e instanceof Error ? e.name : "error");
    return new Response("Сервис временно недоступен", { status: 503, headers: { ...PUBLIC_HEADERS, "Retry-After": "30" } });
  }
}
