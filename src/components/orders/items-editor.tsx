"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { OrderItem } from "@/lib/db/schema";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { fmtMoney, sumCents, toCents } from "@/lib/money";
import { MoneyInput } from "./money-input";
import { useDraft, useOnline } from "./use-draft";

/** Строки результата замера: комната, окон, что, ширина × высота, цена. Управляемый компонент (форма заказа и страница заказа). */
export function ItemsFields({ items, onChange, disabled }: { items: OrderItem[]; onChange: (v: OrderItem[]) => void; disabled?: boolean }) {
  const upd = (i: number, patch: Partial<OrderItem>) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const COLS = "sm:grid-cols-[1.2fr_64px_1.2fr_84px_84px_100px_44px]";
  const lbl = "mb-0.5 block text-xs font-semibold text-muted sm:sr-only";
  return (
    <div className="space-y-2">
      {items.length > 0 && (
        <div className={`hidden gap-2 px-2 text-xs font-semibold text-muted sm:grid ${COLS}`} aria-hidden>
          <span>Комната</span><span>Окон</span><span>Что</span><span>Ширина, см</span><span>Высота, см</span><span>Цена, €</span><span />
        </div>
      )}
      {items.map((it, i) => (
        <div key={i} className={`grid grid-cols-2 gap-2 rounded-lg bg-stone p-2 ${COLS}`}>
          <label className="col-span-2 sm:col-span-1"><span className={lbl}>Комната</span><input aria-label="Комната" placeholder="Гостиная" disabled={disabled} className="input py-1.5" value={it.room} onChange={(e) => upd(i, { room: e.target.value })} maxLength={80} /></label>
          <label><span className={lbl}>Окон</span><input aria-label="Окон" inputMode="numeric" disabled={disabled} className="input num py-1.5" value={it.windows} onChange={(e) => upd(i, { windows: Math.max(0, Math.min(50, parseInt(e.target.value, 10) || 0)) })} /></label>
          <label className="sm:col-span-1"><span className={lbl}>Что</span><input aria-label="Что" placeholder="Портьеры, тюль…" disabled={disabled} className="input py-1.5" value={it.kind} onChange={(e) => upd(i, { kind: e.target.value })} maxLength={80} /></label>
          <label><span className={lbl}>Ширина, см</span><MoneyInput aria-label="Ширина, см" placeholder="320" disabled={disabled} className="py-1.5" value={it.widthCm} onValue={(v) => upd(i, { widthCm: v && v > 0 ? v : undefined })} /></label>
          <label><span className={lbl}>Высота, см</span><MoneyInput aria-label="Высота, см" placeholder="270" disabled={disabled} className="py-1.5" value={it.heightCm} onValue={(v) => upd(i, { heightCm: v && v > 0 ? v : undefined })} /></label>
          <label className="col-span-2 sm:col-span-1"><span className={lbl}>Цена, €</span><MoneyInput aria-label="Цена, €" placeholder="0" disabled={disabled} className="py-1.5" value={it.price} onValue={(v) => upd(i, { price: v })} /></label>
          <button type="button" aria-label={`Удалить позицию ${it.room || i + 1}`} disabled={disabled} className="btn-quiet col-span-2 min-h-[44px] justify-self-end px-3 text-lg leading-none sm:col-span-1 sm:justify-self-auto" onClick={() => onChange(items.filter((_, j) => j !== i))}><span className="sm:hidden text-sm mr-1">Удалить позицию</span>×</button>
          <label className="col-span-2 sm:col-span-7"><span className={lbl}>Ткань (необязательно)</span><input aria-label="Ткань" placeholder="Ткань (необязательно)" disabled={disabled} className="input py-1.5" value={it.fabric ?? ""} maxLength={120} onChange={(e) => upd(i, { fabric: e.target.value || undefined })} /></label>
        </div>
      ))}
      <button type="button" disabled={disabled} className="btn-quiet min-h-[44px]" onClick={() => onChange([...items, { room: "", windows: 1, kind: "" }])}>+ Добавить позицию</button>
    </div>
  );
}

export const itemsTotalCents = (items: OrderItem[]) => sumCents(items.map((i) => toCents(i.price ?? 0)));

/** Результат замера на странице заказа: правка после создания, сохранение, черновик в браузере и повтор при обрыве сети. */
export function ItemsEditor({ orderId, initial, totalCents, totalLocked }: { orderId: string; initial: OrderItem[]; totalCents: number; totalLocked: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const draft = useDraft<OrderItem[]>(`order-items:${orderId}`);
  const [items, setItems] = useState<OrderItem[]>(initial);
  const [saved, setSaved] = useState<OrderItem[]>(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const busyRef = useRef(false);
  const dirty = useMemo(() => JSON.stringify(items) !== JSON.stringify(saved), [items, saved]);

  useEffect(() => { // черновик, не дошедший до сервера
    const d = draft.load();
    if (d && JSON.stringify(d) !== JSON.stringify(initial)) { setItems(d); setRestored(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (dirty) draft.save(items); }, [items, dirty, draft]);
  useEffect(() => { // не дать закрыть вкладку с несохранённым вводом
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const clean = (list: OrderItem[]) => list.filter((i) => i.room.trim() || i.kind.trim() || i.price).map((i) => ({ ...i, room: i.room.trim(), kind: i.kind.trim() }));
  const save = async (andTotal = false) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setFailed(null);
    try {
      const list = clean(items);
      await api(`/api/orders/${orderId}`, { method: "PATCH", body: { items: list, ...(andTotal ? { total: itemsTotalCents(list) / 100 } : {}) } });
      setSaved(list); setItems(list); draft.clear(); setRestored(false);
      toast.ok(andTotal ? "Позиции сохранены, сумма заказа обновлена" : "Позиции сохранены");
      router.refresh();
    } catch (e) { setFailed(errorMessage(e)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const sum = itemsTotalCents(items);
  return (
    <div>
      {restored && <p className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm">Восстановлен несохранённый ввод. <button className="font-semibold text-primary" onClick={() => { setItems(saved); draft.clear(); setRestored(false); }}>Отбросить</button></p>}
      <ItemsFields items={items} onChange={setItems} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button className="btn-primary" disabled={busy || !dirty} onClick={() => save(false)}>{busy ? "Сохраняю…" : "Сохранить позиции"}</button>
        {sum > 0 && !totalLocked && sum !== totalCents && <button className="btn-ghost" disabled={busy} onClick={() => save(true)}>Сохранить и записать сумму {fmtMoney(sum, { decimals: "always" })} в заказ</button>}
        <span className="text-sm text-muted">По позициям: <span className="num font-semibold text-ink">{fmtMoney(sum, { decimals: "always" })}</span></span>
      </div>
      {(failed || !online) && (
        <div role="alert" className="mt-3 rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm text-bad-text">
          Не сохранено: {failed ?? "нет сети"}. Введённое осталось в этом браузере. {online && <button className="font-semibold underline" onClick={() => save(false)}>Повторить</button>}
        </div>
      )}
      {dirty && !failed && online && <p className="mt-2 text-xs text-muted">Есть несохранённые изменения.</p>}
    </div>
  );
}
