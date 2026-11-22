"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit, useClientKey } from "./use-submit";
import { ContactPicker, type PickedContact } from "./contact-picker";
import { PIPELINES } from "@/lib/crm/constants";
import { t as tl } from "@/i18n";

export function DealStepper({ id, stages, current, status }: { id: string; stages: { key: string; label: string }[]; current: string; status: string }) {
  const router = useRouter();
  const toast = useToast();
  const idx = stages.findIndex((s) => s.key === current);
  const { busy, run } = useSubmit();
  const go = (key: string) => run(async () => {
    try { await request(`/api/deals/${id}`, { method: "PATCH", body: { stage: key } }); router.refresh(); }
    catch (e) { toast.error(e, tl("clients.dealActions.neUdalosPerenestiSdelku")); }
  });
  return (
    <ol className="flex overflow-x-auto rounded-xl border border-line bg-white">
      {stages.map((s, i) => (
        <li key={s.key} className="min-w-[120px] flex-1">
          <button disabled={busy || status !== "open"} onClick={() => go(s.key)} aria-current={i === idx ? "step" : undefined}
            className={clsx("h-full min-h-[44px] w-full border-r border-line px-3 py-2.5 text-left text-small font-semibold transition-colors last:border-r-0",
              i < idx && "bg-primary/[0.07] text-ink", i === idx && "bg-primary text-white", i > idx && "text-muted hover:bg-stone")}>
            <span className="num mr-1.5 opacity-60">{i + 1}</span>{s.label}
          </button>
        </li>
      ))}
    </ol>
  );
}

const REASONS = () => [tl("clients.dealActions.dorogo"), tl("clients.dealActions.vybraliKonkurenta"), tl("clients.dealActions.neOtvechaet"), tl("clients.dealActions.neIdutSroki"), tl("clients.dealActions.peredumal")];

export function DealOutcome({ id, status, business, contactId, quiet }: { id: string; status: string; business: string; contactId: string; /** «Создать заказ» показывает «Что дальше» */ quiet?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [lost, setLost] = useState(false);
  const [reason, setReason] = useState("");
  const set = (s: "won" | "lost" | "open") => run(async () => {
    try {
      await request(`/api/deals/${id}`, { method: "PATCH", body: { status: s, lostReason: s === "lost" ? reason.trim() : undefined } });
      toast.ok(s === "won" ? tl("clients.dealActions.sdelkaVyigrana") : s === "lost" ? tl("clients.dealActions.sdelkaZakrytaKakProigrannaya") : tl("clients.dealActions.sdelkaVozvraschenaVRabotu"));
      setLost(false); router.refresh();
    } catch (e) { toast.error(e, tl("clients.dealActions.neUdalosIzmenitStatus")); }
  });
  if (status !== "open") return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={clsx("chip", status === "won" ? "bg-ok/10 text-ok-text" : "bg-bad/10 text-bad-text")}>{status === "won" ? tl("clients.common.vyigrana") : tl("clients.common.proigrana")}</span>
      {status === "won" && business === "homestory" && !quiet && <a href={`/orders/new?contact=${contactId}&deal=${id}`} className="btn-primary min-h-[44px]">{tl("common.common.sozdatZakaz")}</a>}
      <button className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => set("open")}>{tl("common.common.vernutVRabotu")}</button>
    </div>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button className="btn min-h-[44px] bg-ok text-white hover:bg-ok/90" disabled={busy} onClick={() => set("won")}>{tl("clients.common.vyigrana")}</button>
      <button className="btn-danger min-h-[44px]" disabled={busy} onClick={() => setLost((v) => !v)}>{tl("clients.common.proigrana")}</button>
      {lost && (
        <form className="flex w-full flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void set("lost"); }}>
          <input required list="lost-reasons" aria-label={tl("common.common.prichina")} className="input flex-1" placeholder={tl("clients.dealActions.prichinaVyberiteIliNapishite")} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          <datalist id="lost-reasons">{REASONS().map((r) => <option key={r} value={r} />)}</datalist>
          <button className="btn-danger min-h-[44px]" disabled={busy || !reason.trim()}>{busy ? tl("common.common.sohranyayu") : tl("common.common.sohranit")}</button>
        </form>
      )}
    </div>
  );
}

/** Edit title and amount of a deal. */
export function DealEdit({ id, title, value }: { id: string; title: string; value: number }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [open, setOpen] = useState(false);
  const [t, setT] = useState(title);
  const [v, setV] = useState(value ? String(value) : "");
  if (!open) return <button type="button" className="btn-quiet min-h-[44px] text-xs font-semibold text-primary" onClick={() => setOpen(true)}>{tl("clients.dealActions.izmenitNazvanieISummu")}</button>;
  const amount = v.trim() === "" ? 0 : Number(v.replace(",", "."));
  const bad = !Number.isFinite(amount) || amount < 0;
  return (
    <form className="card mb-4 flex flex-wrap items-end gap-2 p-3" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        try { await request(`/api/deals/${id}`, { method: "PATCH", body: { title: t.trim(), value: amount } }); toast.ok(tl("clients.dealActions.sdelkaSohranena")); setOpen(false); router.refresh(); }
        catch (x) { toast.error(x, tl("clients.dealActions.neUdalosSohranitSdelku")); }
      });
    }}>
      <label className="min-w-[200px] flex-1"><span className="label">{tl("common.common.nazvanie")}</span><input required className="input" value={t} onChange={(e) => setT(e.target.value)} maxLength={200} /></label>
      <label className="w-36"><span className="label">{tl("common.common.summa2")}</span><input inputMode="decimal" className="input num" value={v} onChange={(e) => setV(e.target.value)} /></label>
      <button className="btn-primary min-h-[44px]" disabled={busy || bad || !t.trim()}>{busy ? tl("common.common.sohranyayu") : tl("common.common.sohranit")}</button>
      <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setOpen(false)}>{tl("common.common.otmena")}</button>
      {bad && <p className="w-full text-xs text-bad-text">{tl("clients.dealActions.summaDolzhnaBytChislom")}</p>}
    </form>
  );
}

/** Create a deal from the board: client, pipeline, title, amount. */
/** `options` — воронки доски с первым рабочим этапом (перенесённые из Bitrix тоже); без них — встроенные воронки. */
export type NewDealPipe = { key: string; business: "polar" | "homestory"; label: string; first: string };
export function NewDeal({ businesses, pipeline, open, options }: { businesses: ("polar" | "homestory")[]; pipeline: string; open?: boolean; options?: NewDealPipe[] }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const pipes: NewDealPipe[] = options?.length ? options
    : PIPELINES.filter((p) => businesses.includes(p.business)).map((p) => ({ key: p.key, business: p.business, label: p.label, first: p.stages[0].key }));
  const [shown, setShown] = useState(!!open);
  const [contact, setContact] = useState<PickedContact | null>(null);
  const [pk, setPk] = useState(pipes.find((p) => p.key === pipeline)?.key ?? pipes[0].key);
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  if (!shown) return <button type="button" className="btn-primary mb-4 min-h-[44px]" onClick={() => setShown(true)}>{tl("clients.dealActions.novayaSdelka")}</button>;
  const pipe = pipes.find((p) => p.key === pk)!;
  const amount = value.trim() === "" ? 0 : Number(value.replace(",", "."));
  const badAmount = !Number.isFinite(amount) || amount < 0;
  return (
    <form className="card mb-5 space-y-3 p-4" onSubmit={(e) => {
      e.preventDefault();
      if (!contact) return;
      void run(async () => {
        try {
          const r = await request<{ deal: { id: string } }>("/api/deals", { method: "POST", body: { business: pipe.business, contactId: contact.id, title: title.trim() || `${pipe.label}: ${contact.name}`, stage: `${pipe.key}:${pipe.first}`, value: amount, clientKey: key.get() } });
          key.renew(); toast.ok(tl("clients.common.sdelkaSozdana")); router.push(r ? `/crm/deals/${r.deal.id}` : "/crm/deals"); router.refresh();
        } catch (x) { toast.error(x, tl("clients.dealActions.neUdalosSozdatSdelku")); }
      });
    }}>
      <ContactPicker value={contact} onChange={setContact} autoFocus />
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_140px]">
        <label><span className="label">{tl("clients.common.voronka")}</span><select className="input" value={pk} onChange={(e) => setPk(e.target.value)}>{pipes.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></label>
        <label><span className="label">{tl("common.common.nazvanie")}</span><input className="input" maxLength={200} placeholder={contact ? `${pipe.label}: ${contact.name}` : tl("clients.dealActions.naprimerShtoryVGostinuyu")} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label><span className="label">{tl("common.common.summa2")}</span><input inputMode="decimal" className="input num" value={value} onChange={(e) => setValue(e.target.value)} /></label>
      </div>
      {badAmount && <p className="text-xs text-bad-text">{tl("clients.dealActions.summaDolzhnaBytChislom")}</p>}
      {contact && !contact.businesses.includes(pipe.business) && <p className="text-xs text-muted">{tl("clients.dealActions.klientPokaNeOtmechen")}</p>}
      <div className="flex gap-2">
        <button className="btn-primary min-h-[44px]" disabled={busy || !contact || badAmount}>{busy ? tl("common.common.sozdayu") : tl("clients.common.sozdatSdelku")}</button>
        <button type="button" className="btn-quiet min-h-[44px]" onClick={() => { setShown(false); router.replace("/crm/deals"); }}>{tl("common.common.otmena")}</button>
      </div>
    </form>
  );
}
