import Link from "next/link";
import clsx from "clsx";
import type { AdminDay } from "@/lib/today/admin";
import { hm } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import { OpenShiftButton, ArriveButton, WritePassesButton } from "./actions";
import { PASS_STATUS_LABEL } from "@/lib/crm/passes";

const STATUS: Record<string, { label: string; cls: string }> = {
  booked: { label: "Записан", cls: "text-muted" }, attended: { label: "Пришёл", cls: "text-ok-text" }, no_show: { label: "Не пришёл", cls: "text-bad-text" }, cancelled: { label: "Отменена", cls: "text-muted line-through" },
};

/** День администратора Polar: состояние ресурсов, что решить сейчас, лента записей с «Пришёл» в 1 тап, смена. */
export function AdminView({ day, endingPasses, firstName }: { day: AdminDay; endingPasses: number; firstName: string }) {
  const strip = day.resources.map((r) => `${r.name} ${r.busy}/${r.capacity}`).join(" · ");
  const rows = day.rows.filter((r) => r.status !== "cancelled");
  return (
    <div className="space-y-6">
      <section aria-label="Состояние" className="card p-4">
        <div className="text-sm font-semibold">{strip || "Ресурсов нет"}</div>
        <div className="mt-1 text-sm text-muted">{day.nextSessionInMin === null ? "Сегодня больше сеансов нет" : `Следующий сеанс через ${day.nextSessionInMin} мин`}</div>
        <div className="mt-3 grid grid-cols-3 gap-2">{day.resources.map((r) => (
          <div key={r.key} className={clsx("rounded-xl border p-2.5", r.busy >= r.capacity ? "border-polar/40 bg-polar/10" : "border-line")}>
            <div className="text-xs text-muted">{r.name}</div><div className="num text-lg font-bold">{r.busy}/{r.capacity}</div>
            <div className="text-xs text-muted">{r.nextInMin === null ? "свободно" : `через ${r.nextInMin} мин`}</div></div>))}</div>
      </section>

      {day.needNow.length > 0 && (
        <section aria-label="Нужно решить сейчас"><h2 className="mb-2 text-lg font-semibold text-bad-text">Нужно решить сейчас</h2>
          <ul className="card divide-y divide-line border-bad/30">{day.needNow.map((d, i) => <li key={i}><Link href={`/bookings?booking=${d.bookingId}`} className="row-link text-sm">{d.text}</Link></li>)}</ul></section>)}

      <section aria-label="Записи дня">
        <div className="mb-2 flex items-baseline justify-between"><h2 className="text-lg font-semibold">Записи дня, {firstName}</h2><Link href="/bookings" className="text-sm font-semibold text-primary">Весь день</Link></div>
        {rows.length === 0 ? <div className="card px-5 py-6 text-sm text-muted">На сегодня записей нет. <Link href="/campaigns/new?preset=winback" className="font-semibold text-primary">Написать тем, кто давно не был</Link></div> : (
          <ul className="card divide-y divide-line">{rows.map((b) => {
            const st = STATUS[b.status] ?? STATUS.booked;
            const can = b.status === "booked" && b.origin === "manual";
            return (
              <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <span className="num w-12 shrink-0 text-sm font-semibold">{hm(b.startsAt)}</span>
                <Link href={`/bookings?booking=${b.id}`} className="min-w-0 flex-1 basis-40"><span className="block truncate text-sm font-semibold">{b.name ?? "Гость"}{b.isFirstVisit ? " · первый визит" : ""}</span>
                  <span className="block truncate text-xs text-muted">{b.serviceTitle}{b.guests > 1 ? ` · ${b.guests} гостя` : ""} · {b.passId ? `абонемент${b.passLeft !== null ? `, осталось ${b.passLeft}` : ""}` : b.paidCents > 0 ? `оплачено ${fmtMoney(b.paidCents)}` : b.expectCents > 0 ? `на месте ${fmtMoney(b.expectCents)}` : "оплата не указана"}</span></Link>
                {can ? <ArriveButton bookingId={b.id} name={b.name ?? "Гость"} /> : <span className={clsx("text-sm font-semibold", st.cls)}>{b.origin === "altegio" && b.status === "booked" ? "Altegio" : st.label}</span>}
              </li>);
          })}</ul>)}
      </section>

      <section aria-label="Смена" className="card p-4">
        <h2 className="mb-2 text-sm font-semibold text-muted">Смена</h2>
        <div className="flex flex-wrap items-center gap-2">
          {day.shift.open ? <Link href={`/tasks?task=${day.shift.open.id}`} className="btn-ghost min-h-[44px]">Открытие: {day.shift.open.done ? "готово" : "чек-лист"}</Link> : <OpenShiftButton />}
          <Link href="/?close=day" className="btn-ghost min-h-[44px]">Закрыть день{day.shift.close ? ` · чек-лист ${day.shift.close.checklist.done}/${day.shift.close.checklist.total}` : ""}</Link>
          {day.outboxOpen > 0 && <Link href="/decisions" className="btn-ghost min-h-[44px]">Отправить вручную ({day.outboxOpen})</Link>}
          {endingPasses > 0 && <><span className="text-sm text-muted">{PASS_STATUS_LABEL.ending}: {endingPasses}</span><WritePassesButton className="btn-ghost px-3 text-sm" /></>}
        </div>
      </section>
    </div>
  );
}
