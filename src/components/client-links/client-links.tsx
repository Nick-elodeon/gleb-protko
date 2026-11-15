"use client";
/**
 * «Ссылка клиенту» (4A): создать, скопировать, отозвать; видно число открытий и время последнего.
 * Токен показывается один раз, сразу после создания: в базе лежит только его хеш. Повторно «скопировать» нельзя, можно выпустить новую
 * (прежняя живая ссылка того же назначения отзывается).
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { dm } from "@/lib/time";
import { waHref } from "@/components/ui/contact-link";
import { useToast } from "@/components/ui/toast";
import { Pill } from "@/components/ui";
import type { CardLinkRow } from "@/lib/orders-public/links";

export type ClientLinkItem = {
  purpose: "quote" | "order" | "measure";
  refId: string;
  title: string;
  /** Что увидит клиент. */
  hint: string;
  links: CardLinkRow[];
  /** Если задано, ссылку выдать нельзя (черновик КП, КП на согласовании…). */
  disabled?: string | null;
  /** Текст сообщения со ссылкой для WhatsApp: `{url}` заменяется ссылкой. */
  message: string;
};

const raz = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "раз" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "раза" : "раз");

export function viewsText(views: number, lastSeenAt: string | null) {
  if (!views && !lastSeenAt) return "ещё не открывали";
  return `открыто ${views} ${raz(views)}${lastSeenAt ? `, последний раз ${dm(lastSeenAt, true)}` : ""}`;
}

function Row({ l, canEdit, busy, onRevoke }: { l: CardLinkRow; canEdit: boolean; busy: boolean; onRevoke: () => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-sm">
      <Pill tone={l.state === "live" ? "ok" : "neutral"}>{l.state === "live" ? "Действует" : l.state === "revoked" ? "Отозвана" : "Истекла"}</Pill>
      <span className="min-w-0 flex-1 text-muted">{viewsText(l.views, l.lastSeenAt)}{l.submits > 0 ? ` · ответов: ${l.submits}` : ""}</span>
      <span className="text-xs text-muted">{l.state === "live" && l.expiresAt ? `до ${dm(l.expiresAt)}` : `создана ${dm(l.createdAt)}`}</span>
      {canEdit && l.state === "live" && <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={onRevoke}>Отозвать</button>}
    </li>
  );
}

function Item({ item, phone, canEdit, urlIsLocal }: { item: ClientLinkItem; phone: string | null; canEdit: boolean; urlIsLocal: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const live = item.links.find((l) => l.state === "live");
  const totalViews = item.links.reduce((a, l) => a + l.views, 0);

  async function create() {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ url: string }>("/api/client-links", { method: "POST", body: { purpose: item.purpose, refId: item.refId } });
      setFresh(r.url);
      try { await navigator.clipboard.writeText(r.url); toast.ok("Ссылка создана и скопирована"); } catch { toast.ok("Ссылка создана: скопируйте её ниже"); }
      router.refresh();
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  }
  async function revoke(id: string) {
    if (busy) return;
    setBusy(true);
    try { await api(`/api/client-links/${id}`, { method: "DELETE" }); if (live?.id === id) setFresh(null); toast.ok("Ссылка отозвана"); router.refresh(); }
    catch (e) { toast.error(e); } finally { setBusy(false); }
  }
  const wa = fresh ? waHref(phone, item.message.replace("{url}", fresh)) : null;

  return (
    <section aria-label={item.title} className="py-3 first:pt-0 last:pb-0">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{item.title}</h3>
        {item.links.length > 0 && <span className="text-xs text-muted">{viewsText(totalViews, item.links.map((l) => l.lastSeenAt).filter(Boolean).sort().pop() ?? null)}</span>}
      </div>
      <p className="mt-0.5 text-xs text-muted">{item.hint}</p>
      {item.disabled ? <p className="mt-2 rounded-lg bg-stone px-3 py-2 text-xs text-muted">{item.disabled}</p> : canEdit && (
        <button type="button" className={clsx("mt-2 min-h-[44px] w-full", live ? "btn-ghost" : "btn-primary")} disabled={busy} onClick={create}>
          {live ? "Выпустить новую ссылку" : "Ссылка клиенту"}
        </button>
      )}
      {fresh && (
        <div className="mt-2 space-y-2 rounded-lg border border-line bg-stone p-3">
          <input readOnly aria-label="Ссылка для клиента" className="input num" value={fresh} onFocus={(e) => e.currentTarget.select()} />
          {urlIsLocal && <p className="text-xs text-bad">Ссылка пока работает только на этом компьютере: укажите публичный адрес сайта (APP_URL).</p>}
          <p className="text-xs text-muted">Покажем ссылку только сейчас. Потом её можно только заменить новой.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary min-h-[44px]" onClick={async () => { try { await navigator.clipboard.writeText(fresh); toast.ok("Ссылка скопирована"); } catch { toast.error("Браузер не дал доступ к буферу: выделите ссылку и скопируйте вручную."); } }}>Скопировать</button>
            {wa && <a className="btn-ghost min-h-[44px]" target="_blank" rel="noopener noreferrer" href={wa}>WhatsApp</a>}
          </div>
        </div>
      )}
      {item.links.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {item.links.slice(0, 3).map((l) => <Row key={l.id} l={l} canEdit={canEdit} busy={busy} onRevoke={() => revoke(l.id)} />)}
        </ul>
      )}
    </section>
  );
}

export function ClientLinks({ items, phone, canEdit, urlIsLocal }: { items: ClientLinkItem[]; phone: string | null; canEdit: boolean; urlIsLocal: boolean }) {
  return (
    <div className="divide-y divide-line">
      {items.map((it) => <Item key={`${it.purpose}:${it.refId}`} item={it} phone={phone} canEdit={canEdit} urlIsLocal={urlIsLocal} />)}
    </div>
  );
}
