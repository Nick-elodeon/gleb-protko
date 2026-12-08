import { route, uuidParam } from "@/lib/http";
import { getSetting } from "@/lib/settings";
import { computeEstimate, estimatesSession, getEstimate } from "@/lib/estimates/service";
import { renderEstimatePdf, SHEET_COMPANY, type PdfCompany } from "@/lib/estimates/pdf";
import { ESTIMATE_LANGS, type EstimateLang } from "@/lib/estimates/types";

export const dynamic = "force-dynamic";

/** «Cenu pielikums» PDF for the client (no internal cost section). `?lang=lv|ru|en`, `?download=1` → attachment. Nothing is sent. */
export const GET = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  await estimatesSession(false);
  const id = uuidParam((await params).id, "Смета");
  const e = await getEstimate(id);
  const u = new URL(req.url);
  const q = u.searchParams.get("lang");
  const lang: EstimateLang = q && (ESTIMATE_LANGS as readonly string[]).includes(q) ? (q as EstimateLang) : e.doc.language;
  const co = await getSetting("homestory.company");
  const company: PdfCompany = co.name ? { name: co.name, regNo: co.regNo, vatNo: co.vatNo, address: co.address, phone: co.phone, email: co.email, iban: co.iban, bank: co.bank } : SHEET_COMPANY;
  const buf = renderEstimatePdf(e.doc, await computeEstimate(e.doc, e), { company, lang });
  const name = `Tame_${e.number}_${lang}.pdf`;
  return new Response(new Uint8Array(buf), {
    headers: { "content-type": "application/pdf", "content-disposition": `${u.searchParams.get("download") ? "attachment" : "inline"}; filename="${name}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
});
