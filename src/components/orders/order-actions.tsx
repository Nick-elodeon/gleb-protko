"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/components/crm/forms";
import { useStageDialog } from "./stage-dialog";

export function OrderStepper({ id, stages, current }: { id: string; stages: { key: string; label: string }[]; current: string }) {
  const router = useRouter();
  const { ask, dialog } = useStageDialog();
  const [err, setErr] = useState<string | null>(null);
  const idx = stages.findIndex((s) => s.key === current);
  const go = async (s: { key: string; label: string }) => {
    if (s.key === current) return;
    const extra = await ask(id, s.key, s.label);
    if (extra === null) return;
    try {
      const r = await api(`/api/orders/${id}`, "PATCH", { stage: s.key, ...extra }) as { sent?: { ok: boolean; error?: string } | null };
      setErr(r.sent && !r.sent.ok ? `Этап сменён, но сообщение не доставлено: ${r.sent.error}` : null);
      router.refresh();
    } catch (e) { setErr((e as Error).message); }
  };
  const next = stages[idx + 1];
  return (
    <div>
      <ol className="flex overflow-x-auto rounded-xl border border-line bg-white">
        {stages.map((s, i) => (
          <li key={s.key} className="min-w-[110px] flex-1">
            <button onClick={() => go(s)} aria-current={i === idx ? "step" : undefined}
              className={clsx("h-full w-full border-r border-line px-3 py-2.5 text-left text-[13px] font-semibold last:border-r-0",
                i < idx && "bg-primary/[0.07]", i === idx && "bg-primary text-white", i > idx && "text-muted hover:bg-stone")}>
              <span className="num mr-1.5 opacity-60">{i + 1}</span>{s.label}
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {next && <button className="btn-primary" onClick={() => go(next)}>Дальше: {next.label}</button>}
        {current !== "cancelled" && current !== "done" && <button className="btn-quiet text-bad" onClick={() => go({ key: "cancelled", label: "Отменён" })}>Отменить заказ</button>}
        {err && <span className="text-sm text-bad">{err}</span>}
      </div>
      {dialog}
    </div>
  );
}

const toLocal = (d: string | null) => (d ? new Date(new Date(d).getTime() - new Date(d).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");

export function OrderFields({ id, o }: { id: string; o: { address: string; note: string; total: number; prepaid: number; paid: number; measureAt: string | null; pickupAt: string | null; dueAt: string | null; deliveryAt: string | null; kind: string } }) {
  const router = useRouter();
  const [f, setF] = useState({ ...o, measureAt: toLocal(o.measureAt), pickupAt: toLocal(o.pickupAt), dueAt: toLocal(o.dueAt), deliveryAt: toLocal(o.deliveryAt) });
  const [state, setState] = useState("");
  const iso = (v: string) => (v ? new Date(v).toISOString() : null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.type === "number" ? Number(e.target.value) : e.target.value });
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => {
      e.preventDefault(); setState("…");
      try {
        await api(`/api/orders/${id}`, "PATCH", { address: f.address, note: f.note, total: f.total, prepaid: f.prepaid, paid: f.paid,
          measureAt: iso(f.measureAt), pickupAt: iso(f.pickupAt), dueAt: iso(f.dueAt), deliveryAt: iso(f.deliveryAt) });
        setState("Сохранено"); router.refresh();
      } catch (x) { setState((x as Error).message); }
    }}>
      <label className="sm:col-span-2"><span className="label">Адрес</span><input className="input" value={f.address} onChange={set("address")} /></label>
      {o.kind === "sewing"
        ? <label><span className="label">Замер</span><input type="datetime-local" className="input" value={f.measureAt} onChange={set("measureAt")} /></label>
        : <label><span className="label">Забор штор</span><input type="datetime-local" className="input" value={f.pickupAt} onChange={set("pickupAt")} /></label>}
      <label><span className="label">Готовность</span><input type="datetime-local" className="input" value={f.dueAt} onChange={set("dueAt")} /></label>
      <label><span className="label">Доставка и монтаж</span><input type="datetime-local" className="input" value={f.deliveryAt} onChange={set("deliveryAt")} /></label>
      <label><span className="label">Сумма, €</span><input type="number" min={0} className="input num" value={f.total} onChange={set("total")} /></label>
      <label><span className="label">Предоплата, €</span><input type="number" min={0} className="input num" value={f.prepaid} onChange={set("prepaid")} /></label>
      <label><span className="label">Оплачено всего, €</span><input type="number" min={0} className="input num" value={f.paid} onChange={set("paid")} /></label>
      <label className="sm:col-span-2"><span className="label">Заметка для мастерской</span><textarea rows={3} className="input" value={f.note} onChange={set("note")} /></label>
      <div className="flex items-center gap-3 sm:col-span-2"><button className="btn-primary">Сохранить</button><span className="text-sm text-muted">{state}</span></div>
    </form>
  );
}

type Item = { room: string; windows: number; widthCm?: number; heightCm?: number; fabric?: string; kind: string; price?: number };

export function NewOrderForm({ contact, dealId }: { contact: { id: string; name: string; address: string | null } | null; dealId: string | null }) {
  const router = useRouter();
  const [kind, setKind] = useState<"cleaning" | "sewing">("cleaning");
  const [c, setC] = useState({ name: "", phone: "" });
  const [address, setAddress] = useState(contact?.address ?? "");
  const [when, setWhen] = useState("");
  const [items, setItems] = useState<Item[]>([{ room: "Гостиная", windows: 1, kind: "Портьеры" }]);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const total = items.reduce((s, i) => s + (i.price ?? 0), 0);
  const upd = (i: number, patch: Partial<Item>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <form className="space-y-6" onSubmit={async (e) => {
      e.preventDefault(); setErr(null);
      try {
        const r = await api("/api/orders", "POST", {
          kind, contactId: contact?.id, contact: contact ? undefined : { name: c.name, phone: c.phone || undefined },
          address, items, total, note, dealId,
          ...(when ? (kind === "sewing" ? { measureAt: new Date(when).toISOString() } : { pickupAt: new Date(when).toISOString() }) : {}),
        }) as { order: { id: string } };
        router.push(`/orders/${r.order.id}`);
      } catch (x) { setErr((x as Error).message); }
    }}>
      <fieldset className="card p-4">
        <legend className="sr-only">Тип заказа</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {([["cleaning", "Химчистка штор", "Снять, почистить, вернуть и повесить"], ["sewing", "Пошив на заказ", "Замер, подбор ткани, пошив, монтаж"]] as const).map(([k, t, d]) => (
            <label key={k} className={clsx("cursor-pointer rounded-xl border p-3", kind === k ? "border-primary bg-primary/[0.05]" : "border-line hover:bg-stone")}>
              <input type="radio" name="kind" className="sr-only" checked={kind === k} onChange={() => setKind(k)} />
              <div className="font-semibold">{t}</div><div className="text-sm text-muted">{d}</div>
            </label>
          ))}
        </div>
      </fieldset>
      <section className="card grid gap-3 p-4 sm:grid-cols-2">
        <h2 className="h2 sm:col-span-2">Клиент и выезд</h2>
        {contact ? <div className="sm:col-span-2 text-sm">Клиент: <span className="font-semibold">{contact.name}</span></div> : (<>
          <label><span className="label">Имя</span><input required className="input" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></label>
          <label><span className="label">Телефон</span><input className="input" inputMode="tel" placeholder="+371" value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} /></label>
        </>)}
        <label className="sm:col-span-2"><span className="label">Адрес</span><input required className="input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Улица, дом, квартира, город" /></label>
        <label><span className="label">{kind === "sewing" ? "Дата замера" : "Дата забора"}</span><input type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
      </section>
      <section className="card p-4">
        <div className="mb-3 flex items-center justify-between"><h2 className="h2">Позиции</h2><span className="text-sm text-muted">Итого <span className="num font-semibold text-ink">{total} €</span></span></div>
        <div className="space-y-2">
          {items.map((it, i) => (
            <div key={i} className="grid grid-cols-2 gap-2 rounded-lg bg-stone p-2 sm:grid-cols-[1.2fr_70px_1fr_90px_90px_100px_32px]">
              <input aria-label="Комната" className="input py-1.5" value={it.room} onChange={(e) => upd(i, { room: e.target.value })} />
              <input aria-label="Окон" type="number" min={1} className="input num py-1.5" value={it.windows} onChange={(e) => upd(i, { windows: Number(e.target.value) })} />
              <input aria-label="Что" className="input py-1.5" value={it.kind} onChange={(e) => upd(i, { kind: e.target.value })} placeholder="Портьеры, тюль, римские" />
              <input aria-label="Ширина, см" type="number" className="input num py-1.5" placeholder="Ш, см" value={it.widthCm ?? ""} onChange={(e) => upd(i, { widthCm: Number(e.target.value) || undefined })} />
              <input aria-label="Высота, см" type="number" className="input num py-1.5" placeholder="В, см" value={it.heightCm ?? ""} onChange={(e) => upd(i, { heightCm: Number(e.target.value) || undefined })} />
              <input aria-label="Цена, €" type="number" className="input num py-1.5" placeholder="€" value={it.price ?? ""} onChange={(e) => upd(i, { price: Number(e.target.value) || undefined })} />
              <button type="button" aria-label="Удалить позицию" className="btn-quiet px-1" onClick={() => setItems(items.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
        </div>
        <button type="button" className="btn-quiet mt-2" onClick={() => setItems([...items, { room: "", windows: 1, kind: "" }])}>Добавить позицию</button>
        <label className="mt-4 block"><span className="label">Заметка</span><textarea rows={2} className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ткань, пятна, особенности монтажа" /></label>
      </section>
      {err && <p className="text-sm text-bad">{err}</p>}
      <div className="flex gap-2"><button className="btn-primary">Создать заказ</button><a href="/orders" className="btn-quiet">Отмена</a></div>
    </form>
  );
}
