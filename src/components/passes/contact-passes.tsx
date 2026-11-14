import { fmtMoney } from "@/lib/money";
import { getSetting } from "@/lib/settings";
import { listPasses } from "@/lib/crm/passes";
import { PassStatusPill } from "./pass-badge";
import { PassActions } from "./pass-actions";
import { SellPassButton } from "./sell-pass-button";

/**
 * Блок «Абонементы» для карточки клиента Polar (серверный компонент).
 * Подключение: `<ContactPasses contactId={c.id} contactName={c.name} />` в src/app/(app)/crm/contacts/[id]/page.tsx (пакет A, см. requests.md).
 */
export async function ContactPasses({ contactId, contactName }: { contactId: string; contactName: string }) {
  const [list, types] = await Promise.all([listPasses({ contactId }), getSetting("polar.passTypes")]);
  const fmtD = (d: string | null) => (d ? d.split("-").reverse().join(".") : "без срока");
  return (
    <section aria-labelledby="passes-h">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id="passes-h" className="text-lg font-semibold">Абонементы</h2>
        <SellPassButton types={types} contact={{ id: contactId, name: contactName }} label="Продать" className="btn-ghost min-h-[40px] text-sm" />
      </div>
      {list.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">Абонементов пока нет.</div> : (
        <ul className="card divide-y divide-line">
          {list.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{p.title}</span><PassStatusPill status={p.status} /></div>
                <div className="num mt-0.5 text-xs text-muted">{p.remaining === null ? "безлимит" : `осталось ${p.remaining} из ${p.total}`} · до {fmtD(p.validUntil)}{p.paidCents ? ` · оплачено ${fmtMoney(p.paidCents)}` : ""}</div>
              </div>
              {p.status !== "cancelled" && <PassActions id={p.id} title={p.title} total={p.total} canCancel={p.reserved === 0} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
