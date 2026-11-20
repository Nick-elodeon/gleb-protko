import Link from "next/link";
import clsx from "clsx";
import type { MyDay } from "@/lib/today/staff";
import { TRIP_BUTTON } from "@/lib/today/staff";
import { hm } from "@/lib/time";
import { telHref, mapHref } from "@/components/ui/contact-link";
import { TripButton } from "./actions";
import { t as tl } from "@/i18n";

const KIND = { get measure() { return tl("today.myDay.zamer"); }, get install() { return tl("today.myDay.montazh"); } } as const;

/** «Мой день» менеджера HomeStory, мастера, SMM (телефон): выезды по времени, задачи, упоминания, «Закрыть день». */
export function MyDayView({ day, closeHref }: { day: MyDay; closeHref: string | null }) {
  const trips = day.trips.length;
  return (
    <div className="space-y-4">
      <p className="text-base font-semibold">{tl("today.myDay.moyDen", { trips })}{trips === 1 ? tl("today.myDay.vyezd") : trips >= 2 && trips <= 4 ? tl("today.myDay.vyezda") : tl("today.myDay.vyezdov")}, {day.tasks.length} {day.tasks.length === 1 ? tl("today.myDay.zadacha") : day.tasks.length >= 2 && day.tasks.length <= 4 ? tl("today.myDay.zadachi") : tl("common.common.zadach")}</p>
      {day.trips.map((t) => {
        const b = TRIP_BUTTON[t.state];
        const tel = t.phone ? telHref(t.phone) : null;
        const map = t.address ? mapHref(t.address) : null;
        return (
          <article key={t.taskId} className="card p-4">
            <Link href={`/tasks?task=${t.taskId}`} className="block"><div className="text-sm font-semibold">{t.at ? hm(t.at) : ""} {KIND[t.kind]}{t.address ? ` · ${t.address}` : ""}</div>
              <div className="mt-0.5 text-sm text-muted">{t.contactName ?? t.title}</div>
              {t.checklist.total > 0 && <div className={clsx("mt-1 text-xs", t.photosMissing.length ? "text-warn-text" : "text-muted")}>{tl("today.myDay.chekList", { done: t.checklist.done, total: t.checklist.total })}{t.photosMissing.length ? tl("today.myDay.obyazatelnyFoto", { photosMissing: t.photosMissing.join(", ") }) : ""}</div>}</Link>
            <div className="mt-3 flex items-center gap-2">
              <TripButton taskId={t.taskId} step={b.step} label={b.label} />
              {tel && <a href={tel} aria-label={tl("today.myDay.pozvonit")} className="btn-ghost min-h-[48px] px-4">📞</a>}
              {map && <a href={map} target="_blank" rel="noopener noreferrer" aria-label={tl("today.myDay.marshrut")} className="btn-ghost min-h-[48px] px-4">🗺</a>}
            </div>
          </article>);
      })}
      <section aria-label={tl("common.common.zadachi")}><h2 className="mb-2 text-sm font-semibold text-muted">{tl("today.myDay.zadachi2", { length: day.tasks.length })}</h2>
        {day.tasks.length === 0 ? <div className="card px-4 py-4 text-sm text-muted">{tl("today.myDay.zadachNetOniPoyavyatsya")}</div> : (
          <ul className="card divide-y divide-line">{day.tasks.map((t) => <li key={t.id}><Link href={`/tasks?task=${t.id}`} className="row-link text-sm"><span className="min-w-0 flex-1 truncate">☐ {t.title}</span>{t.dueAt && <span className={clsx("num text-xs", t.overdue ? "text-bad-text" : "text-muted")}>{tl("today.myDay.do", { dueAt: hm(t.dueAt) })}</span>}</Link></li>)}</ul>)}
      </section>
      {day.mentions > 0 && <Link href="/decisions?tab=mentions" className="card block px-4 py-3 text-sm font-semibold">{tl("today.myDay.upomyanuliVas", { mentions: day.mentions })}</Link>}
      {closeHref && <Link href={closeHref} className={clsx("btn-primary min-h-[48px] w-full", !day.canCloseDay && "btn-ghost")}>{tl("today.common.zakrytDen")}{!day.canCloseDay ? tl("today.myDay.posle", { closeDayFrom: day.closeDayFrom }) : ""}</Link>}
    </div>
  );
}
