/** «Как связаться»: все телефоны, почты и мессенджеры клиента с подписью канала («WhatsApp HS», «звонки», «Gmail HS»). */
import { reachOf, type ReachRow } from "@/lib/crm/identity";
import { ContactLink } from "@/components/ui/contact-link";
import { t as tl } from "@/i18n";

const CH: Record<string, () => string> = {
  whatsapp: () => tl("dedupe.ch.whatsapp"), instagram: () => tl("dedupe.ch.instagram"), email: () => tl("dedupe.ch.email"), telegram_bot: () => tl("dedupe.ch.telegram_bot"),
  messenger: () => tl("dedupe.ch.messenger"), calls: () => tl("dedupe.ch.calls"), form: () => tl("dedupe.ch.form"), bitrix: () => tl("dedupe.ch.bitrix"),
  altegio: () => tl("dedupe.ch.altegio"), sms: () => tl("dedupe.ch.sms"),
};
const BIZ_SHORT: Record<string, string> = { homestory: "HS", polar: "Polar" };

export function identityLabel(r: Pick<ReachRow, "channel" | "business" | "kind">): string {
  const ch = r.channel ?? (r.kind === "ig_id" || r.kind === "ig_username" ? "instagram" : r.kind === "tg_id" ? "telegram_bot" : r.kind === "messenger_psid" ? "messenger" : null);
  if (!ch) return "";
  const name = CH[ch]?.() ?? ch;
  const biz = r.business ? BIZ_SHORT[r.business] : "";
  // «звонки», «форма сайта», «Битрикс» живут без предприятия
  return ["calls", "form", "bitrix", "telegram_bot"].includes(ch) || !biz ? name : `${name} ${biz}`;
}

export async function ReachBlock({ contactId }: { contactId: string }) {
  const rows = await reachOf(contactId);
  return (
    <section className="card p-4" aria-labelledby="reach-h" data-testid="reach">
      <h3 id="reach-h" className="mb-2 text-label font-semibold text-muted">{tl("dedupe.reach.title")}</h3>
      {rows.length === 0 ? <p className="text-sm text-muted">{tl("dedupe.reach.empty")}</p> : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.id} className="flex items-baseline gap-2 py-1.5 text-sm">
              <span className="min-w-0 flex-1 break-words">
                {r.kind === "phone" ? <ContactLink kind="tel" value={r.value} />
                  : r.kind === "email" ? <a href={`mailto:${r.value}`} className="hover:underline">{r.value}</a>
                  : r.kind === "ig_username" ? <span>@{r.value}</span>
                  : r.kind === "tg_id" ? <span className="num">Telegram · {r.value}</span>
                  : <span className="num text-ink-2">{r.value}</span>}
              </span>
              <span className="shrink-0 rounded-full bg-surface-sunken px-2 py-0.5 text-xs text-muted">{identityLabel(r) || tl("dedupe.reach.unknown")}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
