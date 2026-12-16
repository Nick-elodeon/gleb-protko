/** «Вся история · все каналы»: одна лента клиента — переписки всех каналов, заметки, файлы, перенесённое из Битрикса. Фильтр — чипы-ссылки. */
import Link from "next/link";
import clsx from "clsx";
import { loadClientTimeline, timelineGroups, TIMELINE_LIMIT, type TimelineItem } from "@/lib/crm/timeline";
import { CHANNEL_LABEL } from "@/lib/crm/constants";
import { FilterChips } from "@/components/ui/filter-chips";
import { ChannelIcon, Icon } from "@/components/ui";
import { dm, hm } from "@/lib/time";
import { t as tl } from "@/i18n";

export const HISTORY_FILTERS = ["all", "whatsapp", "instagram", "email", "notes", "files"] as const;
export type HistoryFilter = (typeof HISTORY_FILTERS)[number];
export const pickHistoryFilter = (v: string | undefined): HistoryFilter => ((HISTORY_FILTERS as readonly string[]).includes(v ?? "") ? (v as HistoryFilter) : "all");

function when(d: Date, now: Date) {
  const same = d.toDateString() === now.toDateString();
  return same ? `${tl("common.common.segodnya")} ${hm(d)}` : `${dm(d)}, ${hm(d)}`;
}

function title(i: TimelineItem): string {
  if (i.kind === "bitrix") return tl("dedupe.history.fromBitrix");
  if (i.kind === "system") return tl("dedupe.history.system");
  const who = i.dir === "in" ? tl("dedupe.history.client") : i.who ?? "";
  const ch = i.channel ? (CHANNEL_LABEL[i.channel] ?? i.channel) : "";
  if (i.kind === "note") return [who, tl("dedupe.history.note")].filter(Boolean).join(" · ");
  if (i.kind === "file") return [who, ch].filter(Boolean).join(" · ") || tl("common.common.fayly");
  return [who, ch].filter(Boolean).join(" · ");
}

export async function ClientHistory({ contactId, filter, baseHref }: { contactId: string; filter: HistoryFilter; baseHref: string }) {
  const now = new Date();
  const all = await loadClientTimeline(contactId);
  const items = filter === "all" ? all : all.filter((i) => timelineGroups(i).includes(filter));
  const chips = HISTORY_FILTERS.map((f) => ({ value: f, label: f === "all" ? tl("dedupe.history.all") : f === "whatsapp" ? "WhatsApp" : f === "instagram" ? "Instagram" : f === "email" ? tl("dedupe.history.email") : f === "notes" ? tl("dedupe.history.notes") : tl("dedupe.history.files") }));
  return (
    <section aria-labelledby="hist-h" data-testid="client-history">
      <h2 id="hist-h" className="h2 mb-3">{tl("dedupe.history.title")}</h2>
      <FilterChips className="mb-3" label={tl("dedupe.history.title")} options={chips} value={filter} hrefFor={(v) => `${baseHref}${v === "all" ? "" : `&f=${v}`}`} />
      {items.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">{tl("dedupe.history.empty")}</div> : (
        <ol className="card divide-y divide-line">
          {items.map((i) => (
            <li key={i.id} className={clsx("flex gap-3 px-4 py-3 text-sm", i.kind === "note" && "bg-warn/[0.06]", (i.kind === "bitrix" || i.kind === "system") && "bg-surface-sunken/60")} data-kind={i.kind}>
              <span className="mt-0.5 shrink-0 text-muted" aria-hidden>{i.channel && i.kind === "message" ? <ChannelIcon channel={i.channel as never} className="h-4 w-4" /> : <Icon name={i.kind === "file" ? "note" : "chat"} className="h-4 w-4" />}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2"><span className="font-semibold">{title(i)}</span><span className="num text-xs text-muted">{when(i.at, now)}</span></div>
                {i.text && <p className="mt-0.5 whitespace-pre-line break-words text-ink-2">{i.text}</p>}
                {i.files.length > 0 && <ul className="mt-1 flex flex-wrap gap-1.5">{i.files.map((f, n) => <li key={n}><a href={f.url} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-line px-2 py-0.5 text-small text-primary hover:bg-stone"><Icon name="note" className="h-3.5 w-3.5" />{f.name || tl("dedupe.history.file", { name: "" })}</a></li>)}</ul>}
              </div>
            </li>
          ))}
        </ol>
      )}
      {all.length >= TIMELINE_LIMIT && <p className="mt-2 text-xs text-muted">{tl("dedupe.history.more", { n: TIMELINE_LIMIT })}</p>}
    </section>
  );
}
