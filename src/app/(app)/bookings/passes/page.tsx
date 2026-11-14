import Link from "next/link";
import clsx from "clsx";
import { getScope } from "@/lib/scope";
import { PageHeader, Empty } from "@/components/ui";
import { fmtMoney } from "@/lib/money";
import { getSetting } from "@/lib/settings";
import { listPasses } from "@/lib/crm/passes";
import { PassStatusPill } from "@/components/passes/pass-badge";
import { PassActions } from "@/components/passes/pass-actions";
import { SellPassButton } from "@/components/passes/sell-pass-button";

export const dynamic = "force-dynamic";

const TABS = [["active", "Активные"], ["ending", "Заканчиваются"], ["expired", "Истекли"], ["all", "Все"]] as const;

export default async function Passes({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  if ((await getScope()) === "homestory") return <div className="mx-auto max-w-xl py-16 text-center"><h1 className="h1">Абонементы есть только в Polar</h1><p className="sub mt-2">Переключите направление на Polar или «Все».</p></div>;
  const tab = TABS.some(([k]) => k === sp.tab) ? (sp.tab as (typeof TABS)[number][0]) : "active";
  const [all, types] = await Promise.all([listPasses({ limit: 500 }), getSetting("polar.passTypes")]);
  const counts = { active: all.filter((p) => p.status === "active" || p.status === "ending").length, ending: all.filter((p) => p.status === "ending").length, expired: all.filter((p) => p.status === "expired" || p.status === "used").length, all: all.length };
  const list = tab === "all" ? all : tab === "active" ? all.filter((p) => p.status === "active" || p.status === "ending") : tab === "ending" ? all.filter((p) => p.status === "ending") : all.filter((p) => p.status === "expired" || p.status === "used");
  const fmtD = (d: string | null) => (d ? d.split("-").reverse().join(".") : "без срока");
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader title="Абонементы Polar" back={{ href: "/bookings", label: "Записи" }} sub="Остаток считается по записям: отмена записи сразу возвращает сеанс." actions={<SellPassButton types={types} />} />
      <nav className="mb-4 flex gap-1 overflow-x-auto" aria-label="Фильтр абонементов">
        {TABS.map(([k, l]) => (
          <Link key={k} href={`?tab=${k}`} aria-current={tab === k ? "page" : undefined}
            className={clsx("whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-semibold", tab === k ? "bg-ink text-white" : "bg-stone-2 text-muted hover:text-ink")}>{l} <span className="num opacity-70">{counts[k]}</span></Link>
        ))}
      </nav>
      {list.length === 0 ? <Empty title="Абонементов пока нет" text={tab === "ending" ? "Нет абонементов, которые скоро закончатся." : "Продайте первый абонемент: кнопка справа вверху или блок в карточке клиента."} /> : (
        <ul className="card divide-y divide-line">
          {list.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <Link href={`/crm/contacts/${p.contactId}`} className="block truncate font-semibold hover:underline">{p.contactName || "Клиент без имени"}</Link>
                <div className="text-sm text-muted">{p.title}</div>
              </div>
              <div className="num text-sm"><div className="font-semibold">{p.remaining === null ? "безлимит" : `${p.remaining} из ${p.total}`}</div><div className="text-xs text-muted">до {fmtD(p.validUntil)}</div></div>
              <div className="num w-24 text-sm"><div>{fmtMoney(p.paidCents)}</div><div className="text-xs text-muted">{p.priceCents && p.paidCents < p.priceCents ? `долг ${fmtMoney(p.priceCents - p.paidCents)}` : "оплачено"}</div></div>
              <PassStatusPill status={p.status} />
              {p.status !== "cancelled" && <PassActions id={p.id} title={p.title} total={p.total} canCancel={p.reserved === 0} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
