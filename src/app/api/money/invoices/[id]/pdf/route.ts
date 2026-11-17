import { route, uuidParam } from "@/lib/http";
import { getInvoice } from "@/lib/billing/service";
import { renderInvoicePdf } from "@/lib/billing/invoice-pdf";
import { financeSession } from "../../../_lib";

export const dynamic = "force-dynamic";

/** PDF for the panel (finance.read); the client gets the same file at `/i/<token>/pdf`. */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Счёт");
  const f = await getInvoice(id);
  await financeSession(false, f.invoice.business);
  const buf = renderInvoicePdf({ invoice: f.invoice, lines: f.lines, sellerMissing: !f.invoice.seller.name });
  const name = `${f.invoice.number ?? "chernovik"}.pdf`.replace(/[^A-Za-z0-9._-]/g, "_");
  return new Response(new Uint8Array(buf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${name}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
});
