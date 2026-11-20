import Link from "next/link";
import { getScope } from "@/lib/scope";
import { ymd, hm } from "@/lib/time";
import { fmt } from "@/lib/format";
import { fmtMoney } from "@/lib/money";
import { PageHeader } from "@/components/ui";
import { bookingsForDay, dayRange, PAY_MODE_LABEL } from "@/lib/crm/bookings";
import { PrintButton } from "./print-button";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** One-page day sheet: everything outside .day-sheet is hidden when printing. */
export default async function DaySheet({ searchParams }: { searchParams: Promise<{ d?: string }> }) {
  const sp = await searchParams;
  if ((await getScope()) === "homestory") return <div className="mx-auto max-w-xl py-16 text-center"><h1 className="h1">{t("bookings.common.zapisiEstTolkoV")}</h1></div>;
  const day = sp.d && /^\d{4}-\d{2}-\d{2}$/.test(sp.d) && !Number.isNaN(Date.parse(sp.d)) ? sp.d : ymd(new Date());
  const { rows, cfg } = await bookingsForDay(day);
  const list = rows.filter((r) => r.status !== "cancelled");
  const resName = (k: string) => cfg.resources.find((r) => r.key === k)?.name ?? k;
  const { from } = dayRange(day);
  return (
    <div className="mx-auto max-w-3xl">
      <style>{`@media print {
        body * { visibility: hidden !important; }
        .day-sheet, .day-sheet * { visibility: visible !important; }
        .day-sheet { position: absolute; left: 0; top: 0; width: 100%; padding: 0 !important; border: 0 !important; }
        @page { size: A4; margin: 12mm; }
      }`}</style>
      <div className="print:hidden"><PageHeader title={t("common.common.listNaDen")} back={{ href: `/bookings?d=${day}`, label: t("common.common.zapisi") }} actions={<PrintButton />} /></div>
      <div className="day-sheet card p-5 text-small leading-snug">
        <div className="mb-3 flex items-baseline justify-between border-b border-ink pb-2">
          <h1 className="text-lg font-bold first-letter:uppercase">Polar Recovery Club · {fmt(from, "EEEE, d MMMM yyyy")}</h1>
          <span className="num">{t("bookings.print.zapisey", { length: list.length })}</span>
        </div>
        {list.length === 0 ? <p className="py-6 text-center text-muted">{t("bookings.print.naEtotDenZapisey")}</p> : (
          <table className="w-full table-fixed border-collapse">
            <thead><tr className="border-b border-ink text-left text-micro tracking-wide"><th className="w-[68px] py-1">{t("bookings.print.vremya")}</th><th className="py-1">{t("bookings.print.gost")}</th><th className="w-[26%] py-1">{t("bookings.print.usluga")}</th><th className="w-[22%] py-1">{t("bookings.print.oplataZametka")}</th><th className="w-[40px] py-1 text-center">{t("common.common.byl")}</th></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className="break-inside-avoid border-b border-line align-top">
                  <td className="num py-1.5 font-semibold">{hm(r.startsAt)}–{hm(r.endsAt)}</td>
                  <td className="py-1.5"><div className="font-semibold">{r.name ?? "—"}{r.isFirstVisit ? t("bookings.print.pervyyRaz") : ""}</div><div className="num text-micro">{r.phone ?? ""}{r.guests > 1 ? t("bookings.print.gostey", { guests: r.guests }) : ""}</div></td>
                  <td className="py-1.5">{r.serviceTitle}<div className="text-micro">{resName(r.resourceKey)}</div></td>
                  <td className="py-1.5">{r.paidCents > 0 ? t("common.common.oplacheno", { paidCents: fmtMoney(r.paidCents) }) : r.payMode ? PAY_MODE_LABEL[r.payMode] : r.expectCents ? t("bookings.print.naMeste", { expectCents: fmtMoney(r.expectCents) }) : ""}{r.payMode === "pass" && r.passLeft !== null ? t("bookings.print.ost", { passLeft: r.passLeft }) : ""}{r.note && <div className="text-micro">{r.note}</div>}</td>
                  <td className="py-1.5 text-center">{r.status === "attended" ? "✓" : r.status === "no_show" ? "✗" : <span className="inline-block h-4 w-4 rounded-sm border border-ink align-middle" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="mt-3 text-center text-xs text-muted print:hidden"><Link href={`/bookings/print?d=${ymd(new Date(from.getTime() - 3600_000 * 12))}`} className="font-semibold text-primary">{t("bookings.print.predyduschiyDen")}</Link> · <Link href={`/bookings/print?d=${ymd(new Date(from.getTime() + 3600_000 * 36))}`} className="font-semibold text-primary">{t("bookings.print.sleduyuschiyDen")}</Link></p>
    </div>
  );
}
