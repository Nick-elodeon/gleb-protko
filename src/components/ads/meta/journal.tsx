import type { JournalItem } from "@/lib/ads/meta-view";
import { BizDot } from "@/components/ui";

const CAT: Record<string, string> = { budget: "Бюджет", creative: "Креатив", audience: "Аудитория", placement: "Плейсменты", bid: "Ставка", schedule: "Расписание", status: "Статус", other: "Другое" };
const fmt = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(d));

export function Journal({ items }: { items: JournalItem[] }) {
  if (!items.length) return <div className="card px-5 py-8 text-center text-sm text-muted">Изменений в кабинете пока нет. Журнал заполняется после подключения Meta: бюджеты, креативы, аудитории, паузы.</div>;
  return (
    <section aria-label="Журнал изменений">
      <ul className="card divide-y divide-line">
        {items.map((i) => (
          <li key={i.id} className="px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
              <span>{fmt(i.at)}</span><span className="chip border border-line">{CAT[i.category] ?? i.category}</span>
              {i.business && <BizDot biz={i.business} />}
              {i.outsidePanel ? <span className="chip bg-warn/10 text-warn-text">правка вне панели</span> : <span className="chip border border-line">записано вручную</span>}
            </div>
            <p className="mt-0.5 text-sm font-semibold">{i.label ?? i.eventType.replace(/_/g, " ")}</p>
            <p className="break-words text-sm text-ink-2">{i.objectName ?? i.objectId ?? ""}{i.actor ? ` · ${i.actor}` : ""}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
