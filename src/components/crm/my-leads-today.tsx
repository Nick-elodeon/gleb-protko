import Link from "next/link";
import { ChannelIcon } from "@/components/ui";
import { CHANNEL_LABEL } from "@/lib/crm/constants";
import { plural } from "@/lib/crm/rules-meta";
import { hm } from "@/lib/time";
import type { MyLeadsToday } from "@/lib/crm/my-leads";

/** «Мои заявки сегодня» для менеджера: новые люди за сегодня и диалоги, где клиент ждёт ответа. Деньги не показываем. */
export function MyLeadsTodayCard({ data }: { data: MyLeadsToday }) {
  const n = data.items.length;
  return (
    <section aria-label="Мои заявки сегодня" className="space-y-2">
      <h2 className="h2">Мои заявки сегодня{n > 0 && <> · <span className="num">{n}</span></>}</h2>
      {n === 0 ? (
        <p className="text-body text-muted">Новых заявок сегодня нет. Все диалоги — в <Link href="/inbox" className="link">«Клиенты»</Link>.</p>
      ) : (
        <>
          <p className="text-small text-muted">
            {data.newToday} {plural(data.newToday, "новый клиент", "новых клиента", "новых клиентов")} за сегодня
            {data.waiting > 0 && <>, {data.waiting} {plural(data.waiting, "ждёт", "ждут", "ждут")} вашего ответа</>}.
          </p>
          <ul className="card divide-y divide-line">
            {data.items.map((l) => (
              <li key={l.contactId}>
                <Link href={l.conversationId ? `/inbox/${l.conversationId}` : `/crm/contacts/${l.contactId}`} className="flex min-h-[56px] items-center gap-3 px-4 py-2.5 hover:bg-stone/60 focus-visible:ring-2 focus-visible:ring-ink">
                  {l.channel ? <ChannelIcon channel={l.channel} className="h-4 w-4 shrink-0 text-muted" /> : <span className="h-4 w-4 shrink-0" aria-hidden />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{l.name || "Без имени"}</span>
                    <span className="block truncate text-small text-muted">{l.preview || (l.channel ? CHANNEL_LABEL[l.channel] ?? "" : "Заявка с сайта")}</span>
                  </span>
                  <span className="shrink-0 text-right text-small">
                    <span className="num block text-muted">{hm(l.since)}</span>
                    {l.waiting ? <span className="font-medium text-warn-text">ждёт ответа</span> : l.isNew ? <span className="text-muted">новый</span> : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
