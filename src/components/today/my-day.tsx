import Link from "next/link";
import clsx from "clsx";
import type { MyDay } from "@/lib/today/staff";
import { TRIP_BUTTON } from "@/lib/today/staff";
import { hm } from "@/lib/time";
import { telHref, mapHref } from "@/components/ui/contact-link";
import { TripButton } from "./actions";

const KIND = { measure: "Замер", install: "Монтаж" } as const;

/** «Мой день» менеджера HomeStory, мастера, SMM (телефон): выезды по времени, задачи, упоминания, «Закрыть день». */
export function MyDayView({ day, closeHref }: { day: MyDay; closeHref: string | null }) {
  const trips = day.trips.length;
  return (
    <div className="space-y-4">
      <p className="text-base font-semibold">Мой день: {trips} {trips === 1 ? "выезд" : trips >= 2 && trips <= 4 ? "выезда" : "выездов"}, {day.tasks.length} {day.tasks.length === 1 ? "задача" : day.tasks.length >= 2 && day.tasks.length <= 4 ? "задачи" : "задач"}</p>
      {day.trips.map((t) => {
        const b = TRIP_BUTTON[t.state];
        const tel = t.phone ? telHref(t.phone) : null;
        const map = t.address ? mapHref(t.address) : null;
        return (
          <article key={t.taskId} className="card p-4">
            <Link href={`/tasks?task=${t.taskId}`} className="block"><div className="text-sm font-semibold">{t.at ? hm(t.at) : ""} {KIND[t.kind]}{t.address ? ` · ${t.address}` : ""}</div>
              <div className="mt-0.5 text-sm text-muted">{t.contactName ?? t.title}</div>
              {t.checklist.total > 0 && <div className={clsx("mt-1 text-xs", t.photosMissing.length ? "text-warn-text" : "text-muted")}>Чек-лист {t.checklist.done}/{t.checklist.total}{t.photosMissing.length ? ` · обязательны фото: ${t.photosMissing.join(", ")}` : ""}</div>}</Link>
            <div className="mt-3 flex items-center gap-2">
              <TripButton taskId={t.taskId} step={b.step} label={b.label} />
              {tel && <a href={tel} aria-label="Позвонить" className="btn-ghost min-h-[48px] px-4">📞</a>}
              {map && <a href={map} target="_blank" rel="noopener noreferrer" aria-label="Маршрут" className="btn-ghost min-h-[48px] px-4">🗺</a>}
            </div>
          </article>);
      })}
      <section aria-label="Задачи"><h2 className="mb-2 text-sm font-semibold text-muted">Задачи ({day.tasks.length})</h2>
        {day.tasks.length === 0 ? <div className="card px-4 py-4 text-sm text-muted">Задач нет. Они появятся сами, когда клиент напишет или заказ сменит этап.</div> : (
          <ul className="card divide-y divide-line">{day.tasks.map((t) => <li key={t.id}><Link href={`/tasks?task=${t.id}`} className="row-link text-sm"><span className="min-w-0 flex-1 truncate">☐ {t.title}</span>{t.dueAt && <span className={clsx("num text-xs", t.overdue ? "text-bad-text" : "text-muted")}>до {hm(t.dueAt)}</span>}</Link></li>)}</ul>)}
      </section>
      {day.mentions > 0 && <Link href="/decisions?tab=mentions" className="card block px-4 py-3 text-sm font-semibold">Упомянули вас ({day.mentions}) ▸</Link>}
      {closeHref && <Link href={closeHref} className={clsx("btn-primary min-h-[48px] w-full", !day.canCloseDay && "btn-ghost")}>Закрыть день{!day.canCloseDay ? ` (после ${day.closeDayFrom})` : ""}</Link>}
    </div>
  );
}
