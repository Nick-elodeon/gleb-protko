"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { DateTimeField } from "@/components/ui/date-time-field";
import { ContactLink } from "@/components/ui/contact-link";
import { fmtMoney } from "@/lib/money";
import type { OrderItem } from "@/lib/db/schema";
import { useStageDialog } from "./stage-dialog";
import { ConfirmDialog } from "@/components/ui/confirm";
import { CreateQuoteButton } from "@/components/quote/create-quote-button";
import { ItemsFields, itemsTotalCents } from "./items-editor";
import { MoneyInput } from "./money-input";
import { useDraft, useOnline } from "./use-draft";
import { t as tl } from "@/i18n";

/**
 * Смена этапа заказа: диалог с сообщением клиенту (stage-dialog), тост «Вернуть» при отмене, подтверждение «КП не отправлено».
 * Общая для полосы этапов, меню статуса в шапке и «Что дальше».
 */
export function useOrderStage(id: string, current: string) {
  const router = useRouter();
  const toast = useToast();
  const { ask, dialog } = useStageDialog();
  const [busy, setBusy] = useState(false);
  const [skipQuote, setSkipQuote] = useState<{ key: string; label: string } | null>(null);
  const busyRef = useRef(false);
  const patch = (body: Record<string, unknown>) => api(`/api/orders/${id}`, { method: "PATCH", body });
  const go = async (s: { key: string; label: string }) => {
    if (s.key === current || busyRef.current) return;
    const extra = await ask(id, s.key, s.label);
    if (extra === null) return;
    busyRef.current = true; setBusy(true);
    try {
      const r = await patch({ stage: s.key, ...extra }) as { sent?: { ok: boolean; error?: string } | null };
      if (r.sent && !r.sent.ok) toast.show({ text: tl("orders.orderActions.etapSmenenNoSoobschenie", { error: r.sent.error ?? tl("orders.orderActions.kanalNeOtvechaet") }), tone: "bad" });
      else if (s.key === "cancelled") {
        const prev = current;
        toast.show({ text: tl("orders.orderActions.zakazOtmenen"), tone: "info", action: { label: tl("common.common.vernut"), onClick: async () => { try { await patch({ stage: prev }); toast.ok(tl("orders.orderActions.zakazVozvraschen")); router.refresh(); } catch (e) { toast.error(e); } } } });
      } else toast.ok(tl("orders.orderActions.etap", { label: s.label }));
      router.refresh();
    } catch (e) { toast.error(e); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const ui = (
    <>
      {dialog}
      <ConfirmDialog open={!!skipQuote} onClose={() => setSkipQuote(null)} title={tl("orders.orderActions.kpNeOtpravleno")} description={tl("orders.orderActions.klientuEscheNeOtpravleno", { label: skipQuote?.label ?? "" })}
        confirmLabel={tl("orders.orderActions.vseRavnoPereyti")} onConfirm={() => { const s = skipQuote; setSkipQuote(null); if (s) void go(s); }} />
    </>
  );
  return { go, busy, ui, confirmSkipQuote: setSkipQuote };
}

export function OrderStepper({ id, stages, current, needsQuote, quiet }: { id: string; stages: { key: string; label: string }[]; current: string; /** сшивный заказ на этапе «КП», а КП ещё нет: главное действие «Составить КП» */ needsQuote?: boolean;
  /** Главную кнопку показывает «Что дальше»: здесь «Дальше» второстепенная, «Составить КП» не дублируется. */ quiet?: boolean }) {
  const { go, busy, ui, confirmSkipQuote: setSkipQuote } = useOrderStage(id, current);
  const idx = stages.findIndex((s) => s.key === current);
  const next = idx >= 0 ? stages[idx + 1] : undefined;
  return (
    <div>
      {idx >= 0 && <p className="mb-2 text-sm font-semibold sm:hidden">{tl("orders.orderActions.etapIz", { idx: idx + 1, length: stages.length, label: stages[idx].label })}{next && current !== "cancelled" ? <span className="font-normal text-muted">{tl("orders.orderActions.dalshe", { label: next.label })}</span> : null}</p>}
      <ol className="flex overflow-x-auto rounded-xl border border-line bg-white" aria-label={tl("orders.orderActions.etapyZakaza")}>
        {stages.map((s, i) => (
          <li key={s.key} className={clsx("min-w-[110px] flex-1", i !== idx && i !== idx + 1 && "max-sm:hidden")}>
            <button disabled={busy} onClick={() => go(s)} aria-current={i === idx ? "step" : undefined}
              className={clsx("h-full min-h-[44px] w-full border-r border-line px-3 py-2.5 text-left text-small font-semibold last:border-r-0",
                i < idx && "bg-primary/[0.07]", i === idx && "bg-primary text-white", i > idx && "text-muted hover:bg-stone")}>
              <span className="num mr-1.5 opacity-60">{i + 1}</span>{s.label}
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {needsQuote && !quiet && current !== "cancelled" && <CreateQuoteButton orderId={id} className="btn-primary min-h-[44px]" />}
        {next && current !== "cancelled" && (needsQuote
          ? <button className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => setSkipQuote(next)}>{tl("orders.orderActions.dalshe2", { label: next.label })}</button>
          : <button className={quiet ? "btn-ghost min-h-[44px]" : "btn-primary min-h-[44px]"} disabled={busy} onClick={() => go(next)}>{tl("orders.orderActions.dalshe2", { label: next.label })}</button>)}
        {current === "cancelled" && <button className={quiet ? "btn-ghost" : "btn-primary"} disabled={busy} onClick={() => go(stages[0])}>{tl("orders.orderActions.vernutZakazVRabotu")}</button>}
        {current !== "cancelled" && current !== "done" && <button className="btn-quiet text-bad-text" disabled={busy} onClick={() => go({ key: "cancelled", label: tl("orders.orderActions.otmenen") })}>{tl("orders.orderActions.otmenitZakaz")}</button>}
      </div>
      {ui}
    </div>
  );
}

type Fields = { address: string; note: string; total: number; measureAt: string | null; pickupAt: string | null; dueAt: string | null; deliveryAt: string | null; assigneeId: string; fabricStatus: string };

export function OrderFields({ id, o, users, fabricStatuses, phone, completedAt, totalLocked, lockedQuoteNo }: {
  id: string;
  o: { address: string; note: string; total: number; measureAt: string | null; pickupAt: string | null; dueAt: string | null; deliveryAt: string | null; kind: string; assigneeId: string | null; fabricStatus: string | null };
  users: { id: string; name: string }[]; fabricStatuses: { key: string; label: string }[]; phone: string | null; completedAt: string | null;
  /** Сумма берётся из принятого КП: поле только для чтения. */
  totalLocked: boolean; lockedQuoteNo?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const draft = useDraft<Fields>(`order-fields:${id}`);
  const initial: Fields = useMemo(() => ({ address: o.address, note: o.note, total: o.total, measureAt: o.measureAt, pickupAt: o.pickupAt, dueAt: o.dueAt, deliveryAt: o.deliveryAt, assigneeId: o.assigneeId ?? "", fabricStatus: o.fabricStatus ?? "" }), [o]);
  const [f, setF] = useState<Fields>(initial);
  const [saved, setSaved] = useState<Fields>(initial);
  const [failed, setFailed] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [totalRaw, setTotalRaw] = useState<number | undefined>(o.total);
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  useEffect(() => { const d = draft.load(); if (d && JSON.stringify(d) !== JSON.stringify(initial)) { setF(d); setTotalRaw(d.total); setRestored(true); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { if (dirty) draft.save(f); }, [f, dirty, draft]);
  const firstRun = useRef(true);
  useEffect(() => { // после router.refresh пришли новые данные сервера (например, сумма из КП)
    if (firstRun.current) { firstRun.current = false; return; }
    if (!dirty) { setF(initial); setSaved(initial); setTotalRaw(initial.total); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => setF((x) => ({ ...x, [k]: v }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setFailed(null);
    try {
      await api(`/api/orders/${id}`, { method: "PATCH", body: {
        address: f.address, note: f.note, ...(totalLocked ? {} : { total: f.total }),
        measureAt: f.measureAt, pickupAt: f.pickupAt, dueAt: f.dueAt, deliveryAt: f.deliveryAt,
        assigneeId: f.assigneeId || null, fabricStatus: f.fabricStatus || null,
      } });
      setSaved(f); draft.clear(); setRestored(false);
      toast.ok(tl("orders.orderActions.zakazSohranen"));
      router.refresh();
    } catch (x) { setFailed(errorMessage(x)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
      {restored && <p className="flex flex-wrap items-center gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm sm:col-span-2">{tl("orders.common.vosstanovlenNesohranennyyVvod")}<button type="button" className="font-semibold text-primary" onClick={() => { setF(saved); setTotalRaw(saved.total); draft.clear(); setRestored(false); }}>{tl("orders.common.otbrosit")}</button></p>}
      <div className="sm:col-span-2">
        <label><span className="label">{tl("common.common.adres")}</span><input className="input" value={f.address} maxLength={300} onChange={(e) => set("address", e.target.value)} /></label>
        <div className="mt-1 flex flex-wrap gap-x-4"><ContactLink kind="map" value={f.address} label={tl("orders.orderActions.otkrytNaKarte")} />{phone && <ContactLink kind="tel" value={phone} label={tl("common.common.pozvonit", { phone })} />}</div>
      </div>
      {o.kind === "sewing"
        ? <DateTimeField label={tl("common.common.zamer")} value={f.measureAt} onChange={(v) => set("measureAt", v)} />
        : <DateTimeField label={tl("orders.common.zaborShtor")} value={f.pickupAt} onChange={(v) => set("pickupAt", v)} />}
      <DateTimeField label={tl("orders.orderActions.gotovnost")} value={f.dueAt} onChange={(v) => set("dueAt", v)} />
      <DateTimeField label={tl("orders.common.dostavkaIMontazh")} value={f.deliveryAt} onChange={(v) => set("deliveryAt", v)} />
      <label><span className="label">{tl("common.common.ispolnitel")}</span>
        <select className="input" value={f.assigneeId} onChange={(e) => set("assigneeId", e.target.value)}>
          <option value="">{tl("orders.orderActions.neNaznachen")}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </label>
      {o.kind === "sewing" && (
        <label><span className="label">{tl("orders.orderActions.tkanStatus")}</span>
          <select className="input" value={f.fabricStatus} onChange={(e) => set("fabricStatus", e.target.value)}>
            <option value="">{tl("orders.orderActions.neUkazano")}</option>{fabricStatuses.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
      )}
      <div>
        <span className="label">{tl("orders.orderActions.summaZakaza")}</span>
        {totalLocked
          ? <><div className="input num bg-stone text-muted" aria-readonly>{fmtMoney(Math.round(o.total * 100), { decimals: "always" })}</div><p className="mt-1 text-xs text-muted">{tl("orders.orderActions.beretsyaIzPrinyatogoKp")}{lockedQuoteNo ? ` №${lockedQuoteNo}` : ""}{tl("orders.orderActions.izmenitCenuMozhnoNovoy")}</p></>
          : <MoneyInput aria-label={tl("orders.orderActions.summaZakaza")} value={totalRaw} onValue={(v) => { setTotalRaw(v); set("total", v ?? 0); }} />}
      </div>
      {completedAt && <div><span className="label">{tl("orders.orderActions.zakryt")}</span><div className="input bg-stone text-muted" aria-readonly>{completedAt}</div></div>}
      <label className="sm:col-span-2"><span className="label">{tl("orders.orderActions.zametkaDlyaMasterskoy")}</span><textarea rows={3} className="input" value={f.note} maxLength={2000} onChange={(e) => set("note", e.target.value)} /></label>
      {(failed || !online) && <div role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm text-bad-text sm:col-span-2">{tl("orders.orderActions.neSohranenoVvedennoeOstalos", { failed: failed ?? tl("orders.common.netSeti") })}</div>}
      <div className="flex items-center gap-3 sm:col-span-2"><button className="btn-primary" disabled={busy || !dirty}>{busy ? tl("common.common.sohranyayu") : tl("common.common.sohranit")}</button><span className="text-sm text-muted">{dirty ? tl("orders.orderActions.estNesohranennyeIzmeneniya") : tl("orders.orderActions.vseSohraneno")}</span></div>
    </form>
  );
}

type NewDraft = { kind: "cleaning" | "sewing"; c: { name: string; phone: string }; address: string; when: string | null; items: OrderItem[]; note: string };

export function NewOrderForm({ contact, dealId, defaultKind }: { contact: { id: string; name: string; address: string | null } | null; dealId: string | null; /** Вид по воронке сделки (пошив / химчистка). */ defaultKind?: "cleaning" | "sewing" }) {
  const router = useRouter();
  const toast = useToast();
  const draft = useDraft<NewDraft>(`new-order:${contact?.id ?? "none"}:${dealId ?? ""}`);
  const [kind, setKind] = useState<"cleaning" | "sewing">(defaultKind ?? "cleaning");
  const [c, setC] = useState({ name: "", phone: "" });
  const [address, setAddress] = useState(contact?.address ?? "");
  const [when, setWhen] = useState<string | null>(null);
  // Пустая строка с подсказками, а не готовая «Гостиная / Портьеры»: иначе заказ создаётся с выдуманной позицией.
  const [items, setItems] = useState<OrderItem[]>([{ room: "", windows: 1, kind: "" }]);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [restored, setRestored] = useState(false);
  useEffect(() => { const d = draft.load(); if (d) { setKind(d.kind); setC(d.c); setAddress(d.address); setWhen(d.when); setItems(d.items); setNote(d.note); setRestored(true); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { draft.save({ kind, c, address, when, items, note }); }, [kind, c, address, when, items, note, draft]);
  const total = itemsTotalCents(items);
  return (
    <form className="space-y-6" onSubmit={async (e) => {
      e.preventDefault();
      if (busyRef.current) return; // двойной клик: второй заказ не создаётся
      if (!contact && !c.name.trim()) { setErr(tl("orders.orderActions.ukazhiteImyaKlienta")); return; }
      busyRef.current = true; setBusy(true); setErr(null);
      try {
        const list = items.filter((i) => i.room.trim() || i.kind.trim() || i.price).map((i) => ({ ...i, room: i.room.trim(), kind: i.kind.trim() }));
        const r = await api<{ order: { id: string } }>("/api/orders", { method: "POST", body: {
          kind, contactId: contact?.id, contact: contact ? undefined : { name: c.name.trim(), phone: c.phone.trim() || undefined },
          address, items: list, total: itemsTotalCents(list) / 100, note, dealId,
          ...(when ? (kind === "sewing" ? { measureAt: when } : { pickupAt: when }) : {}),
        } });
        draft.clear();
        router.push(`/orders/${r.order.id}`);
      } catch (x) { setErr(errorMessage(x)); toast.error(x); busyRef.current = false; setBusy(false); }
    }}>
      {restored && <p className="flex flex-wrap items-center gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm">{tl("orders.orderActions.vosstanovlenNesohranennyyChernovikZa")}<button type="button" className="font-semibold text-primary" onClick={() => { draft.clear(); location.reload(); }}>{tl("orders.orderActions.nachatZanovo")}</button></p>}
      <fieldset className="card p-4">
        <legend className="sr-only">{tl("orders.orderActions.tipZakaza")}</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {([["cleaning", tl("orders.common.himchistkaShtor"), tl("orders.orderActions.snyatPochistitVernutI")], ["sewing", tl("orders.orderActions.poshivNaZakaz"), tl("orders.orderActions.zamerPodborTkaniPoshiv")]] as const).map(([k, t, d]) => (
            <label key={k} className={clsx("cursor-pointer rounded-xl border p-3", kind === k ? "border-primary bg-primary/[0.05]" : "border-line hover:bg-stone")}>
              <input type="radio" name="kind" className="sr-only" checked={kind === k} onChange={() => setKind(k)} />
              <div className="font-semibold">{t}</div><div className="text-sm text-muted">{d}</div>
            </label>
          ))}
        </div>
      </fieldset>
      <section className="card grid gap-3 p-4 sm:grid-cols-2">
        <h2 className="h2 sm:col-span-2">{tl("orders.orderActions.klientIVyezd")}</h2>
        {contact ? <div className="text-sm sm:col-span-2">{tl("orders.orderActions.klient")}<span className="font-semibold">{contact.name}</span></div> : (<>
          <label><span className="label">{tl("common.common.imya")}</span><input required className="input" maxLength={120} value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></label>
          <label><span className="label">{tl("common.common.telefon")}</span><input className="input" inputMode="tel" maxLength={30} placeholder="+371" value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} /></label>
        </>)}
        <label className="sm:col-span-2"><span className="label">{tl("common.common.adres")}</span><input required className="input" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} placeholder={tl("orders.orderActions.ulicaDomKvartiraGorod")} /></label>
        <DateTimeField label={kind === "sewing" ? tl("orders.orderActions.dataIVremyaZamera") : tl("orders.orderActions.dataIVremyaZabora")} value={when} onChange={setWhen} />
      </section>
      <section className="card p-4">
        <div className="mb-3 flex items-center justify-between"><h2 className="h2">{tl("orders.common.pozicii")}</h2><span className="text-sm text-muted">{tl("orders.orderActions.itogo")}<span className="num font-semibold text-ink">{fmtMoney(total, { decimals: "auto" })}</span></span></div>
        <ItemsFields items={items} onChange={setItems} />
        <label className="mt-4 block"><span className="label">{tl("common.common.zametka")}</span><textarea rows={2} className="input" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder={tl("orders.orderActions.tkanPyatnaOsobennostiMontazha")} /></label>
      </section>
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      <div className="flex gap-2"><button className="btn-primary" disabled={busy}>{busy ? tl("common.common.sozdayu") : tl("common.common.sozdatZakaz")}</button><a href="/orders" className="btn-quiet">{tl("common.common.otmena")}</a></div>
    </form>
  );
}

