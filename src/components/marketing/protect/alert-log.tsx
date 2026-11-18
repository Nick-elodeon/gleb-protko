/** AlertLog (M4-7, `12` §2.6 block 4): what, when, why, who confirmed; filters «Автопаузы», «Игнор», «Возобновления». */
import type { JournalRow } from "@/lib/ads/protect/view";

const when = (iso: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

export function AlertLog({ rows, filter, hrefOf }: { rows: JournalRow[]; filter: string | null; hrefOf: (f: string | null) => string }) {
  const F: [string | null, string][] = [[null, "Всё"], ["autopause", "Автопаузы"], ["ignored", "Игнор"], ["resumed", "Возобновления"]];
  return (
    <section aria-label="История" className="space-y-2">
      <nav aria-label="Фильтр истории" className="flex flex-wrap gap-2 text-sm">
        {F.map(([k, l]) => <a key={l} href={hrefOf(k)} aria-current={filter === k ? "page" : undefined} className="inline-flex min-h-[44px] items-center px-2">{l}</a>)}
      </nav>
      {rows.length === 0 ? <p className="text-sm text-muted">Событий пока нет.</p> : (
        <ul className="card divide-y divide-line">
          {rows.map((r, i) => (
            <li key={`${r.at}${i}`} className="p-3 text-sm">
              <p><span className="text-muted">{when(r.at)}</span> {r.what}</p>
              <p className="text-muted">{r.why}{r.who ? ` · ${r.who}` : ""}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
