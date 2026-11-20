import Link from "next/link";
import clsx from "clsx";
import type { AdminDay } from "@/lib/today/admin";
import { hm } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import { OpenShiftButton, ArriveButton, WritePassesButton } from "./actions";
import { PASS_STATUS_LABEL } from "@/lib/crm/passes";
import { t } from "@/i18n";

const STATUS: Record<string, { label: string; cls: string }> = {
  booked: { get label() { return t("today.adminView.zapisan"); }, cls: "text-muted" }, attended: { get label() { return t("today.common.prishel"); }, cls: "text-ok-text" }, no_show: { get label() { return t("today.common.nePrishel"); }, cls: "text-bad-text" }, cancelled: { get label() { return t("today.adminView.otmenena"); }, cls: "text-muted line-through" },
};

/** День администратора Polar: состояние ресурсов, что решить сейчас, лента записей с «Пришёл» в 1 тап, смена. */
export function AdminView({ day, endingPasses, firstName }: { day: AdminDay; endingPasses: number; firstName: string }) {
  const strip = day.resources.map((r) => `${r.name} ${r.busy}/${r.capacity}`).join(" · ");
  const rows = day.rows.filter((r) => r.status !== "cancelled");
  return (
    <div className="space-y-6">
      <section aria-label={t("today.adminView.sostoyanie")} className="card p-4">
        <div className="text-sm font-semibold">{strip || t("today.adminView.resursovNet")}</div>
        <div className="mt-1 text-sm text-muted">{day.nextSessionInMin === null ? t("today.adminView.segodnyaBolsheSeansovNet") : t("today.adminView.sleduyuschiySeansCherezMin", { nextSessionInMin: day.nextSessionInMin })}</div>
        <div className="mt-3 grid grid-cols-3 gap-2">{day.resources.map((r) => (
          <div key={r.key} className={clsx("rounded-xl border p-2.5", r.busy >= r.capacity ? "border-polar/40 bg-polar/10" : "border-line")}>
            <div className="text-xs text-muted">{r.name}</div><div className="num text-lg font-bold">{r.busy}/{r.capacity}</div>
            <div className="text-xs text-muted">{r.nextInMin === null ? t("today.adminView.svobodno") : t("today.adminView.cherezMin", { nextInMin: r.nextInMin })}</div></div>))}</div>
      </section>

      {day.needNow.length > 0 && (
        <section aria-label={t("today.adminView.nuzhnoReshitSeychas")}><h2 className="mb-2 text-lg font-semibold text-bad-text">{t("today.adminView.nuzhnoReshitSeychas")}</h2>
          <ul className="card divide-y divide-line border-bad/30">{day.needNow.map((d, i) => <li key={i}><Link href={`/bookings?booking=${d.bookingId}`} className="row-link text-sm">{d.text}</Link></li>)}</ul></section>)}

      <section aria-label={t("today.adminView.zapisiDnya")}>
        <div className="mb-2 flex items-baseline justify-between"><h2 className="text-lg font-semibold">{t("today.adminView.zapisiDnya2", { firstName })}</h2><Link href="/bookings" className="text-sm font-semibold text-primary">{t("today.adminView.vesDen")}</Link></div>
        {rows.length === 0 ? <div className="card px-5 py-6 text-sm text-muted">{t("today.adminView.naSegodnyaZapiseyNet")}<Link href="/campaigns/new?preset=winback" className="font-semibold text-primary">{t("today.adminView.napisatTemKtoDavno")}</Link></div> : (
          <ul className="card divide-y divide-line">{rows.map((b) => {
            const st = STATUS[b.status] ?? STATUS.booked;
            const can = b.status === "booked" && b.origin === "manual";
            return (
              <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <span className="num w-12 shrink-0 text-sm font-semibold">{hm(b.startsAt)}</span>
                <Link href={`/bookings?booking=${b.id}`} className="min-w-0 flex-1 basis-40"><span className="block truncate text-sm font-semibold">{b.name ?? t("today.common.gost")}{b.isFirstVisit ? t("today.adminView.pervyyVizit") : ""}</span>
                  <span className="block truncate text-xs text-muted">{b.serviceTitle}{b.guests > 1 ? t("today.adminView.gostya", { guests: b.guests }) : ""} · {b.passId ? t("today.adminView.abonement", { passLeft: b.passLeft !== null ? t("today.adminView.ostalos", { passLeft: b.passLeft }) : "" }) : b.paidCents > 0 ? t("today.adminView.oplacheno", { paidCents: fmtMoney(b.paidCents) }) : b.expectCents > 0 ? t("today.adminView.naMeste", { expectCents: fmtMoney(b.expectCents) }) : t("today.adminView.oplataNeUkazana")}</span></Link>
                {can ? <ArriveButton bookingId={b.id} name={b.name ?? t("today.common.gost")} /> : <span className={clsx("text-sm font-semibold", st.cls)}>{b.origin === "altegio" && b.status === "booked" ? t("team.altegio.short") : st.label}</span>}
              </li>);
          })}</ul>)}
      </section>

      <section aria-label={t("today.adminView.smena")} className="card p-4">
        <h2 className="mb-2 text-sm font-semibold text-muted">{t("today.adminView.smena")}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {day.shift.open ? <Link href={`/tasks?task=${day.shift.open.id}`} className="btn-ghost min-h-[44px]">{t("today.adminView.otkrytie")}{day.shift.open.done ? t("today.adminView.gotovo") : t("today.adminView.chekList")}</Link> : <OpenShiftButton />}
          <Link href="/?close=day" className="btn-ghost min-h-[44px]">{t("today.common.zakrytDen")}{day.shift.close ? t("today.adminView.chekList2", { done: day.shift.close.checklist.done, total: day.shift.close.checklist.total }) : ""}</Link>
          {day.outboxOpen > 0 && <Link href="/decisions" className="btn-ghost min-h-[44px]">{t("today.adminView.otpravitVruchnuyu", { outboxOpen: day.outboxOpen })}</Link>}
          {endingPasses > 0 && <><span className="text-sm text-muted">{PASS_STATUS_LABEL.ending}: {endingPasses}</span><WritePassesButton className="btn-ghost px-3 text-sm" /></>}
        </div>
      </section>
    </div>
  );
}
