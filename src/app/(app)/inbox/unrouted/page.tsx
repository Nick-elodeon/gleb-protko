/**
 * «Не распределено» (16.12): сообщения WhatsApp / Instagram на номер или аккаунт, не привязанный к бизнесу. Только владелец.
 * Одно нажатие — сообщение (и все сообщения этого человека с того же аккаунта) уходит во «Входящие» бизнеса.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { listUnrouted } from "@/lib/crm/unrouted";
import { PageHeader, ChannelIcon } from "@/components/ui";
import { UnroutedActions } from "@/components/inbox/unrouted-actions";
import { ago } from "@/lib/time";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

export default async function Unrouted() {
  const s = await getSession();
  if (s?.role !== "owner") notFound();
  const rows = await listUnrouted(200);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={t("inbox.unrouted.title")} sub={t("inbox.unrouted.sub")} actions={<Link href="/inbox" className="btn-ghost min-h-[44px]">{t("inbox.unrouted.back")}</Link>} />
      {rows.length === 0 ? <p className="text-sm text-muted">{t("inbox.unrouted.empty")}</p> : (
        <ul className="card divide-y divide-line">
          {rows.map((m) => (
            <li key={m.id} className="flex flex-wrap items-start gap-3 px-4 py-3" data-unrouted={m.id}>
              <ChannelIcon channel={m.channel} className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2 text-sm"><span className="truncate font-semibold">{m.contact.name || m.contact.phone || m.contact.igUserId || m.threadId}</span><span className="ml-auto shrink-0 text-xs text-muted">{ago(m.receivedAt)}</span></div>
                <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-small text-muted">{m.text || t("inbox.unrouted.noText")}</p>
                <p className="mt-0.5 text-micro text-muted">{t("inbox.unrouted.account", { id: m.accountId || "—" })}</p>
              </div>
              <UnroutedActions id={m.id} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
