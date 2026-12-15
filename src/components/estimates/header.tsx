"use client";
/**
 * Head of the estimate: «← Сметы», «Смета №N», the status (a menu) and the date. Under it one compact row: Pasūtītājs (the one
 * place for the client: suggests clients of the base, linked — «Клиент: Ramona ✕ · карточка →»), Tālrunis, Adrese, Izstrādājuma
 * veids and «Ещё поля ▾» with Pasūtījuma numurs / datums, Priekšlaicīga izpilde, the order, the language and «Обновить цены из прайса».
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import type { EstimateDoc, EstimateLang, EstimateStatus } from "@/lib/estimates/types";
import { StatusMenu } from "@/components/ui/status-menu";
import type { StatusTone } from "@/components/ui/status-pill";
import { TextCell } from "./fields";
import { Floating } from "./popover";
import { LANGS } from "./bar";
import { t } from "@/i18n";

const STATUS_LABEL = (s: EstimateStatus) => ({ draft: t("estimates.ui.stDraft"), ready: t("estimates.ui.stReady"), sent: t("estimates.ui.stSent"), accepted: t("estimates.ui.stAccepted"), archived: t("estimates.ui.stArchived") })[s];
const STATUS_TONE: Record<EstimateStatus, StatusTone> = { draft: "neutral", ready: "progress", sent: "waiting", accepted: "done", archived: "muted" };

type Act = <T>(body: unknown, ok?: string) => Promise<T | null>;

export function EstimateHeader({ number, status, doc, ro, autoKind, contactId, orderId, orderNumber, requisites, setDoc, onStatus, onLang, onRefresh, onOrder, onClient, act }: {
  number: number; status: EstimateStatus; doc: EstimateDoc; ro: boolean; autoKind: string; contactId: string | null; orderId: string | null; orderNumber: number | null; requisites: string;
  setDoc: (fn: (d: EstimateDoc) => void) => void;
  onStatus: (s: EstimateStatus) => Promise<void>; onLang: (l: EstimateLang) => void; onRefresh: () => void;
  onOrder: (o: { orderId: string | null; orderNumber: number | null }, e?: { doc: EstimateDoc; rev: number }) => void;
  onClient: (contactId: string | null, e?: { doc: EstimateDoc; rev: number }) => void;
  act: Act;
}) {
  const [more, setMore] = useState(false);
  const field = "flex min-w-0 flex-col gap-0.5 text-micro text-muted";
  return (
    <header className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href="/orders/estimates" className="text-small text-muted hover:text-ink">← {t("estimates.head.back")}</Link>
        <h1 className="text-title">{t("estimates.ui.estimateN", { number })}</h1>
        <StatusMenu label={t("estimates.ui.status")} value={status} disabled={ro} onSelect={onStatus}
          options={(["draft", "ready", "sent", "accepted", "archived"] as EstimateStatus[]).map((s) => ({ value: s, label: STATUS_LABEL(s), tone: STATUS_TONE[s] }))} />
        <input type="date" aria-label={t("estimates.ui.date")} title={t("estimates.ui.date")} disabled={ro} value={doc.date} onChange={(e) => setDoc((d) => { d.date = e.target.value; })}
          className="rounded-lg border border-transparent bg-transparent px-1.5 py-1 text-small text-muted hover:border-line focus:border-ink focus:outline-none" />
      </div>
      <div className="rounded-2xl border border-line bg-white px-4 py-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
          <div className={field}><span id="est-client-l">Pasūtītājs</span><ClientField contactId={contactId} name={doc.client.name} ro={ro} act={act} onClient={onClient} setName={(v) => setDoc((d) => { d.client.name = v; })} /></div>
          <label className={field}>Tālrunis<TextCell look="box" label={t("estimates.ui.phone")} disabled={ro} value={doc.client.phone} placeholder="—" onChange={(v) => setDoc((d) => { d.client.phone = v; })} /></label>
          <label className={field}>Adrese<TextCell look="box" label={t("estimates.ui.address")} disabled={ro} value={doc.client.address} placeholder="—" onChange={(v) => setDoc((d) => { d.client.address = v; })} /></label>
          <label className={field}>Izstrādājuma veids<TextCell look="box" label={t("estimates.ui.productType")} list="est-products" disabled={ro} value={doc.productType} placeholder={autoKind || "—"} onChange={(v) => setDoc((d) => { d.productType = v; })} /></label>
          <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)}
            className="self-end rounded-lg px-2.5 py-1.5 text-small text-ink-2 hover:bg-stone focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink">{more ? t("estimates.head.less") : t("estimates.head.moreFields")} <span aria-hidden>{more ? "▴" : "▾"}</span></button>
        </div>
        {more && (
          <div className="mt-3 space-y-3 border-t border-line pt-3">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <label className={field}>Pasūtījuma numurs<TextCell look="box" label={t("estimates.ui.orderNo")} disabled={ro} value={doc.orderNo} onChange={(v) => setDoc((d) => { d.orderNo = v; })} /></label>
              <label className={field}>Pasūtījuma datums<input type="date" aria-label={t("estimates.ui.orderDate")} disabled={ro} value={doc.orderDate} onChange={(e) => setDoc((d) => { d.orderDate = e.target.value; })}
                className="w-full rounded-md border border-field-line bg-white px-2 py-1 text-small text-ink outline-none focus:border-ink focus:ring-2 focus:ring-ink/15" /></label>
              <label className={field}>Priekšlaicīga izpilde<TextCell look="box" label={t("estimates.ui.early")} disabled={ro} value={doc.early} onChange={(v) => setDoc((d) => { d.early = v; })} /></label>
              <div className={field}>{t("estimates.head.lang")}
                <div role="radiogroup" aria-label={t("estimates.ui.language")} className="flex gap-1">
                  {LANGS.map((l) => (
                    <button key={l} type="button" role="radio" aria-checked={doc.language === l} disabled={ro} onClick={() => onLang(l)}
                      className={clsx("min-h-8 flex-1 rounded-md border text-small", doc.language === l ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:border-ink")}>{l.toUpperCase()}</button>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-small">
              <OrderLink orderId={orderId} orderNumber={orderNumber} disabled={ro} onLinked={onOrder} act={act} />
              <span className="flex-1" />
              {!ro && <button type="button" className="btn-quiet" title={t("estimates.ui.refreshHint")} onClick={onRefresh}>↻ {t("estimates.ui.refresh")}</button>}
              <span className="text-micro text-muted">{requisites}</span>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}

type Contact = { id: string; name: string; phone: string | null };

/**
 * «Pasūtītājs» — the one place for the client (review 16.12). Not linked: the field itself suggests clients of the base while typing
 * (pick one → the estimate is in their card, their phone / address fill the empty fields); a name typed and left stays just a name.
 * Linked: the chip «Клиент: Ramona ✕» (✕ unlinks) and «карточка →».
 */
function ClientField({ contactId, name, ro, act, onClient, setName }: { contactId: string | null; name: string; ro: boolean; act: Act; onClient: (id: string | null, e?: { doc: EstimateDoc; rev: number }) => void; setName: (v: string) => void }) {
  const box = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(name);
  const [focused, setFocused] = useState(false);
  const [list, setList] = useState<Contact[] | null>(null);
  const [hi, setHi] = useState(0);
  useEffect(() => { if (!focused) setText(name); }, [name, focused]);
  useEffect(() => {
    if (!focused || contactId || text.trim().length < 2) { setList(null); return; }
    const h = setTimeout(async () => { try { setList((await api<{ contacts: Contact[] }>(`/api/contacts?q=${encodeURIComponent(text.trim())}`)).contacts?.slice(0, 6) ?? []); setHi(0); } catch { setList([]); } }, 250);
    return () => clearTimeout(h);
  }, [text, focused, contactId]);
  const link = async (c: Contact) => {
    const r = await act<{ estimate: { doc: EstimateDoc; rev: number } }>({ action: "link_contact", contactId: c.id }, t("estimates.head.clientLinked"));
    if (r) { onClient(c.id, r.estimate); setList(null); box.current?.blur(); }
  };
  if (contactId) {
    return (
      <div className="flex min-h-[30px] items-center gap-2 text-small text-ink" data-client-chip="">
        <span className="inline-flex max-w-full items-center gap-1 rounded-full border border-line bg-stone/60 py-0.5 pl-2.5 pr-1">
          <span className="truncate">{t("estimates.head.client")} <b>{name || "—"}</b></span>
          {!ro && <button type="button" aria-label={t("estimates.head.unlinkClient")} title={t("estimates.head.unlinkClient")} className="flex h-6 w-6 items-center justify-center rounded-full text-muted hover:bg-white hover:text-ink"
            onClick={async () => { const r = await act<{ estimate: { doc: EstimateDoc; rev: number } }>({ action: "link_contact", contactId: null }); if (r) onClient(null, r.estimate); }}>✕</button>}
        </span>
        <Link href={`/crm/contacts/${contactId}`} className="whitespace-nowrap text-ink-2 underline-offset-2 hover:text-ink hover:underline">{t("estimates.head.clientCard")} →</Link>
      </div>
    );
  }
  const open = focused && !!list;
  return (
    <>
      <input ref={box} aria-labelledby="est-client-l" aria-autocomplete="list" aria-expanded={open} disabled={ro} autoComplete="off" value={text} placeholder={t("estimates.head.clientSearch")}
        className="w-full min-w-0 rounded-md border border-field-line bg-white px-2 py-1 text-small outline-none transition-colors focus:border-ink focus:ring-2 focus:ring-ink/15 disabled:text-muted"
        onFocus={() => setFocused(true)}
        onChange={(e) => { e.currentTarget.dataset.dirty = "1"; setText(e.target.value); }}
        onBlur={(e) => {
          delete e.currentTarget.dataset.dirty;
          // a press on a suggestion keeps the list until it is taken
          if ((e.relatedTarget as HTMLElement | null)?.closest("[data-client-list]")) return;
          setFocused(false);
          if (text !== name) setName(text);
        }}
        onKeyDown={(e) => {
          if (open && list!.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setHi((i) => (i + (e.key === "ArrowDown" ? 1 : list!.length - 1)) % list!.length); }
          if (e.key === "Enter") { e.preventDefault(); if (open && list!.length) void link(list![hi]); else box.current?.blur(); }
          if (e.key === "Escape") { setList(null); }
        }} />
      <Floating anchor={box} open={open} onClose={() => setList(null)} width={340} label={t("estimates.head.linkClient")} keepOnOutside={[box]}>
        <ul data-client-list="" className="max-h-64 overflow-auto" role="listbox">
          {list?.map((c, i) => (
            <li key={c.id}>
              <button type="button" role="option" aria-selected={i === hi} className={clsx("flex w-full items-baseline justify-between gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-stone", i === hi && "bg-stone")}
                onMouseDown={(e) => e.preventDefault()} onClick={() => void link(c)}>
                <b className="truncate">{c.name}</b><span className="text-micro text-muted">{c.phone ?? ""}</span>
              </button>
            </li>
          ))}
          {list && list.length === 0 && <li className="px-2 py-1.5 text-muted">{t("estimates.head.noClientsKeep")}</li>}
        </ul>
        {list && list.length > 0 && <p className="mt-1 border-t border-line px-2 pt-1.5 text-micro text-muted">{t("estimates.head.clientPickHint")}</p>}
      </Floating>
    </>
  );
}

function OrderLink({ orderId, orderNumber, disabled, onLinked, act }: {
  orderId: string | null; orderNumber: number | null; disabled: boolean;
  onLinked: (o: { orderId: string | null; orderNumber: number | null }, e?: { doc: EstimateDoc; rev: number }) => void; act: Act;
}) {
  const btn = useRef<HTMLButtonElement>(null);
  const [q, setQ] = useState("");
  const [list, setList] = useState<{ id: string; number: number; client: string; address: string }[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const h = setTimeout(async () => { try { setList((await api<{ orders: typeof list }>(`/api/estimates?orders=${encodeURIComponent(q)}`)).orders); } catch { setList([]); } }, 250);
    return () => clearTimeout(h);
  }, [q, open]);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-muted">{t("estimates.ui.order")}</span>
      {orderId ? (
        <>
          <Link className="font-semibold text-primary hover:underline" href={`/orders/${orderId}`}>{t("estimates.ui.orderN", { number: orderNumber ?? "" })}</Link>
          {!disabled && <button type="button" className="btn-quiet" onClick={async () => { const r = await act<{ estimate: { doc: EstimateDoc; rev: number } }>({ action: "link_order", orderId: null }); if (r) onLinked({ orderId: null, orderNumber: null }, r.estimate); }}>{t("estimates.ui.unlink")}</button>}
        </>
      ) : disabled ? <span className="text-muted">—</span> : (
        <>
          <button ref={btn} type="button" className="btn-quiet" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{t("estimates.ui.linkOrder")}</button>
          <Floating anchor={btn} open={open} onClose={() => setOpen(false)} width={380} label={t("estimates.ui.linkOrder")}>
            <input autoFocus className="input py-1.5" placeholder={t("estimates.ui.orderSearch")} value={q} onChange={(e) => setQ(e.target.value)} />
            <ul className="mt-2 max-h-64 overflow-auto">
              {list.map((o) => (
                <li key={o.id}><button type="button" className="w-full rounded-lg px-2 py-1.5 text-left hover:bg-stone" onClick={async () => { const r = await act<{ estimate: { doc: EstimateDoc; rev: number } }>({ action: "link_order", orderId: o.id }, t("estimates.ui.linked")); if (r) { onLinked({ orderId: o.id, orderNumber: o.number }, r.estimate); setOpen(false); } }}>
                  <b>№{o.number}</b> {o.client} <span className="text-muted">{o.address}</span></button></li>
              ))}
              {list.length === 0 && <li className="px-2 py-1.5 text-muted">{t("estimates.ui.noOrders")}</li>}
            </ul>
          </Floating>
        </>
      )}
    </span>
  );
}
