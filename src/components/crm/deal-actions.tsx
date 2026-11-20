"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api as request } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit, useClientKey } from "./use-submit";
import { ContactPicker, type PickedContact } from "./contact-picker";
import { PIPELINES } from "@/lib/crm/constants";

export function DealStepper({ id, stages, current, status }: { id: string; stages: { key: string; label: string }[]; current: string; status: string }) {
  const router = useRouter();
  const toast = useToast();
  const idx = stages.findIndex((s) => s.key === current);
  const { busy, run } = useSubmit();
  const go = (key: string) => run(async () => {
    try { await request(`/api/deals/${id}`, { method: "PATCH", body: { stage: key } }); router.refresh(); }
    catch (e) { toast.error(e, "Не удалось перенести сделку"); }
  });
  return (
    <ol className="flex overflow-x-auto rounded-xl border border-line bg-white">
      {stages.map((s, i) => (
        <li key={s.key} className="min-w-[120px] flex-1">
          <button disabled={busy || status !== "open"} onClick={() => go(s.key)} aria-current={i === idx ? "step" : undefined}
            className={clsx("h-full min-h-[44px] w-full border-r border-line px-3 py-2.5 text-left text-[13px] font-semibold transition-colors last:border-r-0",
              i < idx && "bg-primary/[0.07] text-ink", i === idx && "bg-primary text-white", i > idx && "text-muted hover:bg-stone")}>
            <span className="num mr-1.5 opacity-60">{i + 1}</span>{s.label}
          </button>
        </li>
      ))}
    </ol>
  );
}

const REASONS = ["Дорого", "Выбрали конкурента", "Не отвечает", "Не подошли сроки", "Передумал"];

export function DealOutcome({ id, status, business, contactId, quiet }: { id: string; status: string; business: string; contactId: string; /** «Создать заказ» показывает «Что дальше» */ quiet?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [lost, setLost] = useState(false);
  const [reason, setReason] = useState("");
  const set = (s: "won" | "lost" | "open") => run(async () => {
    try {
      await request(`/api/deals/${id}`, { method: "PATCH", body: { status: s, lostReason: s === "lost" ? reason.trim() : undefined } });
      toast.ok(s === "won" ? "Сделка выиграна" : s === "lost" ? "Сделка закрыта как проигранная" : "Сделка возвращена в работу");
      setLost(false); router.refresh();
    } catch (e) { toast.error(e, "Не удалось изменить статус сделки"); }
  });
  if (status !== "open") return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={clsx("chip", status === "won" ? "bg-ok/10 text-ok-text" : "bg-bad/10 text-bad-text")}>{status === "won" ? "Выиграна" : "Проиграна"}</span>
      {status === "won" && business === "homestory" && !quiet && <a href={`/orders/new?contact=${contactId}&deal=${id}`} className="btn-primary min-h-[44px]">Создать заказ</a>}
      <button className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => set("open")}>Вернуть в работу</button>
    </div>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button className="btn min-h-[44px] bg-ok text-white hover:bg-ok/90" disabled={busy} onClick={() => set("won")}>Выиграна</button>
      <button className="btn-danger min-h-[44px]" disabled={busy} onClick={() => setLost((v) => !v)}>Проиграна</button>
      {lost && (
        <form className="flex w-full flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void set("lost"); }}>
          <input required list="lost-reasons" aria-label="Причина" className="input flex-1" placeholder="Причина: выберите или напишите свою" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          <datalist id="lost-reasons">{REASONS.map((r) => <option key={r} value={r} />)}</datalist>
          <button className="btn-danger min-h-[44px]" disabled={busy || !reason.trim()}>{busy ? "Сохраняю…" : "Сохранить"}</button>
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
  if (!open) return <button type="button" className="btn-quiet min-h-[44px] text-xs font-semibold text-primary" onClick={() => setOpen(true)}>Изменить название и сумму</button>;
  const amount = v.trim() === "" ? 0 : Number(v.replace(",", "."));
  const bad = !Number.isFinite(amount) || amount < 0;
  return (
    <form className="card mb-4 flex flex-wrap items-end gap-2 p-3" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        try { await request(`/api/deals/${id}`, { method: "PATCH", body: { title: t.trim(), value: amount } }); toast.ok("Сделка сохранена"); setOpen(false); router.refresh(); }
        catch (x) { toast.error(x, "Не удалось сохранить сделку"); }
      });
    }}>
      <label className="min-w-[200px] flex-1"><span className="label">Название</span><input required className="input" value={t} onChange={(e) => setT(e.target.value)} maxLength={200} /></label>
      <label className="w-36"><span className="label">Сумма, €</span><input inputMode="decimal" className="input num" value={v} onChange={(e) => setV(e.target.value)} /></label>
      <button className="btn-primary min-h-[44px]" disabled={busy || bad || !t.trim()}>{busy ? "Сохраняю…" : "Сохранить"}</button>
      <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setOpen(false)}>Отмена</button>
      {bad && <p className="w-full text-xs text-bad-text">Сумма должна быть числом не меньше нуля.</p>}
    </form>
  );
}

/** Create a deal from the board: client, pipeline, title, amount. */
export function NewDeal({ businesses, pipeline, open }: { businesses: ("polar" | "homestory")[]; pipeline: string; open?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const pipes = PIPELINES.filter((p) => businesses.includes(p.business));
  const [shown, setShown] = useState(!!open);
  const [contact, setContact] = useState<PickedContact | null>(null);
  const [pk, setPk] = useState(pipes.find((p) => p.key === pipeline)?.key ?? pipes[0].key);
  const [title, setTitle] = useState("");
  const [value, setValue] = useState("");
  if (!shown) return <button type="button" className="btn-primary mb-4 min-h-[44px]" onClick={() => setShown(true)}>Новая сделка</button>;
  const pipe = pipes.find((p) => p.key === pk)!;
  const amount = value.trim() === "" ? 0 : Number(value.replace(",", "."));
  const badAmount = !Number.isFinite(amount) || amount < 0;
  return (
    <form className="card mb-5 space-y-3 p-4" onSubmit={(e) => {
      e.preventDefault();
      if (!contact) return;
      void run(async () => {
        try {
          const r = await request<{ deal: { id: string } }>("/api/deals", { method: "POST", body: { business: pipe.business, contactId: contact.id, title: title.trim() || `${pipe.label}: ${contact.name}`, stage: `${pipe.key}:${pipe.stages[0].key}`, value: amount, clientKey: key.get() } });
          key.renew(); toast.ok("Сделка создана"); router.push(r ? `/crm/deals/${r.deal.id}` : "/crm/deals"); router.refresh();
        } catch (x) { toast.error(x, "Не удалось создать сделку"); }
      });
    }}>
      <ContactPicker value={contact} onChange={setContact} autoFocus />
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_140px]">
        <label><span className="label">Воронка</span><select className="input" value={pk} onChange={(e) => setPk(e.target.value)}>{pipes.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></label>
        <label><span className="label">Название</span><input className="input" maxLength={200} placeholder={contact ? `${pipe.label}: ${contact.name}` : "Например, шторы в гостиную"} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label><span className="label">Сумма, €</span><input inputMode="decimal" className="input num" value={value} onChange={(e) => setValue(e.target.value)} /></label>
      </div>
      {badAmount && <p className="text-xs text-bad-text">Сумма должна быть числом не меньше нуля.</p>}
      {contact && !contact.businesses.includes(pipe.business) && <p className="text-xs text-muted">Клиент пока не отмечен в этом направлении, сделка добавит его автоматически.</p>}
      <div className="flex gap-2">
        <button className="btn-primary min-h-[44px]" disabled={busy || !contact || badAmount}>{busy ? "Создаю…" : "Создать сделку"}</button>
        <button type="button" className="btn-quiet min-h-[44px]" onClick={() => { setShown(false); router.replace("/crm/deals"); }}>Отмена</button>
      </div>
    </form>
  );
}
