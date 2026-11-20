import Link from "next/link";
import { ChannelIcon } from "@/components/ui";
import { CHANNEL_LABEL } from "@/lib/crm/constants";

import { hm } from "@/lib/time";
import type { MyLeadsToday } from "@/lib/crm/my-leads";
import { t } from "@/i18n";

/** «Мои заявки сегодня» для менеджера: новые люди за сегодня и диалоги, где клиент ждёт ответа. Деньги не показываем. */
export function MyLeadsTodayCard({ data }: { data: MyLeadsToday }) {
  const n = data.items.length;
  return (
    <section aria-label={t("clients.myLeadsToday.moiZayavkiSegodnya")} className="space-y-2">
      <h2 className="h2">{t("clients.myLeadsToday.moiZayavkiSegodnya")}{n > 0 && <> · <span className="num">{n}</span></>}</h2>
      {n === 0 ? (
        <p className="text-body text-muted">{t("clients.myLeadsToday.novyhZayavokSegodnyaNet")}<Link href="/inbox" className="link">{t("clients.myLeadsToday.klienty")}</Link>.</p>
      ) : (
        <>
          <p className="text-small text-muted">
            {t("clients.myLeadsToday.novyyKlientZaSegodnya", { newToday: data.newToday })}
            {data.waiting > 0 && <>{t("clients.myLeadsToday.zhdetVashegoOtveta", { waiting: data.waiting })}</>}.
          </p>
          <ul className="card divide-y divide-line">
            {data.items.map((l) => (
              <li key={l.contactId}>
                <Link href={l.conversationId ? `/inbox/${l.conversationId}` : `/crm/contacts/${l.contactId}`} className="flex min-h-[56px] items-center gap-3 px-4 py-2.5 hover:bg-stone/60 focus-visible:ring-2 focus-visible:ring-ink">
                  {l.channel ? <ChannelIcon channel={l.channel} className="h-4 w-4 shrink-0 text-muted" /> : <span className="h-4 w-4 shrink-0" aria-hidden />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{l.name || t("clients.common.bezImeni")}</span>
                    <span className="block truncate text-small text-muted">{l.preview || (l.channel ? CHANNEL_LABEL[l.channel] ?? "" : t("clients.myLeadsToday.zayavkaSSayta"))}</span>
                  </span>
                  <span className="shrink-0 text-right text-small">
                    <span className="num block text-muted">{hm(l.since)}</span>
                    {l.waiting ? <span className="font-medium text-warn-text">{t("clients.common.zhdetOtveta")}</span> : l.isNew ? <span className="text-muted">{t("clients.myLeadsToday.novyy")}</span> : null}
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
