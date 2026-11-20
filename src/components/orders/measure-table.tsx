"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import type { OrderItem } from "@/lib/db/schema";
import { useToast } from "@/components/ui/toast";
import { Icon } from "@/components/ui";
import { saveMeasurement } from "@/app/(app)/orders/[id]/actions";
import { MoneyInput } from "./money-input";
import { MeasureParsePanel } from "./ai-tools";
import { useDraft, useOnline } from "./use-draft";
import { HEIGHT_CM, WIDTH_CM, outOfRange, rangeIssues } from "./measure-rules";

const blank = (): OrderItem => ({ room: "", windows: 1, kind: "" });

/**
 * Таблица замера (SPEC §3.9): комната, окон, что, ширина, высота, ткань, складка, примечание, 📷.
 * Desktop — таблица с заголовками колонок, телефон — карточка на позицию. Размеры вне диапазона подсвечены.
 * Черновик в браузере и предупреждение при уходе со страницы — как у прежнего редактора позиций.
 */
export function MeasureTable({ orderId, initial, readOnly }: { orderId: string; initial: OrderItem[]; readOnly?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const online = useOnline();
  const draft = useDraft<OrderItem[]>(`order-measure:${orderId}`);
  const [items, setItems] = useState<OrderItem[]>(initial.length ? initial : [blank()]);
  const [saved, setSaved] = useState<OrderItem[]>(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const lock = useRef(false);
  /** 5A: rows added by «Разобрать текст замера»; when the table is saved the run is rated «accepted» (rows kept) or «edited». */
  const parsed = useRef<{ runId: string; items: OrderItem[] } | null>(null);
  const dirty = useMemo(() => JSON.stringify(items.filter((i) => i.room || i.kind || i.widthCm || i.heightCm)) !== JSON.stringify(saved), [items, saved]);
  useEffect(() => {
    const d = draft.load();
    if (d && JSON.stringify(d) !== JSON.stringify(initial)) { setItems(d); setRestored(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (dirty) draft.save(items); }, [items, dirty, draft]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const upd = (i: number, p: Partial<OrderItem>) => setItems((l) => l.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const del = (i: number) => setItems((l) => l.filter((_, j) => j !== i));
  const save = async (done: boolean) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setFailed(null);
    try {
      const r = await saveMeasurement(orderId, items, done);
      if (!r.ok) { setFailed(r.error); return; }
      const clean = items.filter((i) => i.room.trim() || i.kind.trim() || i.widthCm || i.heightCm);
      setSaved(clean); draft.clear(); setRestored(false);
      if (parsed.current) {
        const p = parsed.current; parsed.current = null;
        const keep = p.items.every((it) => clean.some((c) => JSON.stringify(c) === JSON.stringify(it)));
        void fetch(`/api/orders/${orderId}/ai`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "parse_review", runId: p.runId, verdict: keep ? "accepted" : "edited" }) }).catch(() => undefined);
      }
      if (r.message?.startsWith("Сохранено. Проверьте")) toast.show({ text: r.message, tone: "info" }); else toast.ok(r.message ?? "Сохранено");
      router.refresh();
    } catch (e) { setFailed(e instanceof Error ? e.message : "нет связи с сервером"); }
    finally { lock.current = false; setBusy(false); }
  };

  const cell = "input py-1.5 text-sm";
  const sizeCls = (bad: boolean) => clsx(cell, bad && "border-bad bg-bad/5");
  const sizeTitle = (r: { min: number; max: number }) => `Обычно ${r.min}–${r.max} см`;

  return (
    <div>
      {!readOnly && <MeasureParsePanel orderId={orderId} onAdd={(rows, runId) => { parsed.current = { runId, items: rows }; setItems((l) => [...l.filter((i) => i.room || i.kind || i.widthCm || i.heightCm), ...rows]); }} />}
      {restored && <p className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm">Восстановлен несохранённый замер. <button className="font-semibold text-primary" onClick={() => { setItems(saved.length ? saved : [blank()]); draft.clear(); setRestored(false); }}>Отбросить</button></p>}

      {/* Desktop: таблица с заголовками */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[920px] border-separate border-spacing-y-1 text-sm">
          <thead>
            <tr className="text-left text-xs font-semibold text-muted">
              <th className="px-1 font-semibold">Комната</th><th className="w-16 px-1 font-semibold">Окон</th><th className="px-1 font-semibold">Что</th>
              <th className="w-24 px-1 font-semibold" title={sizeTitle(WIDTH_CM)}>Ширина, см</th><th className="w-24 px-1 font-semibold" title={sizeTitle(HEIGHT_CM)}>Высота, см</th>
              <th className="px-1 font-semibold">Ткань</th><th className="w-28 px-1 font-semibold">Складка</th><th className="px-1 font-semibold">Примечание</th>
              <th className="w-10 px-1 text-center font-semibold" aria-label="Фото">📷</th><th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => {
              const wBad = outOfRange(it.widthCm, WIDTH_CM), hBad = outOfRange(it.heightCm, HEIGHT_CM);
              return (
                <tr key={i} className="align-top" data-measure-row>
                  <td className="px-1"><input aria-label={`Комната, строка ${i + 1}`} disabled={readOnly} className={cell} value={it.room} maxLength={80} placeholder="Гостиная" onChange={(e) => upd(i, { room: e.target.value })} /></td>
                  <td className="px-1"><input aria-label={`Окон, строка ${i + 1}`} disabled={readOnly} inputMode="numeric" className={clsx(cell, "num")} value={it.windows} onChange={(e) => upd(i, { windows: Math.max(0, Math.min(50, parseInt(e.target.value, 10) || 0)) })} /></td>
                  <td className="px-1"><input aria-label={`Что, строка ${i + 1}`} disabled={readOnly} className={cell} value={it.kind} maxLength={80} placeholder="Портьеры" onChange={(e) => upd(i, { kind: e.target.value })} /></td>
                  <td className="px-1"><MoneyInput aria-label={`Ширина, см, строка ${i + 1}`} title={sizeTitle(WIDTH_CM)} disabled={readOnly} className={sizeCls(wBad)} value={it.widthCm} onValue={(v) => upd(i, { widthCm: v && v > 0 ? v : undefined })} /></td>
                  <td className="px-1"><MoneyInput aria-label={`Высота, см, строка ${i + 1}`} title={sizeTitle(HEIGHT_CM)} disabled={readOnly} className={sizeCls(hBad)} value={it.heightCm} onValue={(v) => upd(i, { heightCm: v && v > 0 ? v : undefined })} /></td>
                  <td className="px-1"><input aria-label={`Ткань, строка ${i + 1}`} disabled={readOnly} className={cell} value={it.fabric ?? ""} maxLength={120} onChange={(e) => upd(i, { fabric: e.target.value || undefined })} /></td>
                  <td className="px-1"><input aria-label={`Складка, строка ${i + 1}`} disabled={readOnly} className={cell} value={it.pleat ?? ""} maxLength={60} placeholder="×2" onChange={(e) => upd(i, { pleat: e.target.value || undefined })} /></td>
                  <td className="px-1"><input aria-label={`Примечание, строка ${i + 1}`} disabled={readOnly} className={cell} value={it.note ?? ""} maxLength={500} onChange={(e) => upd(i, { note: e.target.value || undefined })} />
                    {(wBad || hBad) && <p className="mt-0.5 text-xs text-bad-text">{rangeIssues(it).join(", ")}</p>}</td>
                  <td className="px-1 text-center"><Link href="?tab=files" className="btn-quiet min-h-[36px] min-w-[36px] justify-center" aria-label={`Фото окна, строка ${i + 1}`}><Icon name="camera" className="h-4 w-4" /></Link></td>
                  <td className="px-1">{!readOnly && <button type="button" className="btn-quiet min-h-[36px] min-w-[36px] justify-center text-lg" aria-label={`Удалить строку ${i + 1}`} onClick={() => del(i)}>×</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Телефон: карточка на позицию */}
      <ol className="space-y-3 md:hidden">
        {items.map((it, i) => {
          const wBad = outOfRange(it.widthCm, WIDTH_CM), hBad = outOfRange(it.heightCm, HEIGHT_CM);
          return (
            <li key={i} className="rounded-xl border border-line bg-white p-3" data-measure-card>
              <div className="mb-2 flex items-center justify-between"><span className="text-sm font-semibold">Позиция {i + 1}</span>
                <span className="flex gap-1"><Link href="?tab=files" className="btn-quiet min-h-[44px] min-w-[44px] justify-center" aria-label="Фото окна"><Icon name="camera" className="h-5 w-5" /></Link>
                  {!readOnly && <button type="button" className="btn-quiet min-h-[44px] min-w-[44px] justify-center text-lg" aria-label={`Удалить позицию ${i + 1}`} onClick={() => del(i)}>×</button>}</span></div>
              <div className="grid grid-cols-2 gap-2">
                <label className="col-span-2"><span className="label">Комната</span><input disabled={readOnly} className="input" value={it.room} maxLength={80} onChange={(e) => upd(i, { room: e.target.value })} /></label>
                <label><span className="label">Что</span><input disabled={readOnly} className="input" value={it.kind} maxLength={80} onChange={(e) => upd(i, { kind: e.target.value })} /></label>
                <label><span className="label">Окон</span><input disabled={readOnly} inputMode="numeric" className="input num" value={it.windows} onChange={(e) => upd(i, { windows: Math.max(0, Math.min(50, parseInt(e.target.value, 10) || 0)) })} /></label>
                <label><span className="label">Ширина, см</span><MoneyInput disabled={readOnly} className={clsx(wBad && "border-bad bg-bad/5")} value={it.widthCm} onValue={(v) => upd(i, { widthCm: v && v > 0 ? v : undefined })} /></label>
                <label><span className="label">Высота, см</span><MoneyInput disabled={readOnly} className={clsx(hBad && "border-bad bg-bad/5")} value={it.heightCm} onValue={(v) => upd(i, { heightCm: v && v > 0 ? v : undefined })} /></label>
                {(wBad || hBad) && <p className="col-span-2 text-xs text-bad-text">{rangeIssues(it).join(", ")}</p>}
                <label><span className="label">Ткань</span><input disabled={readOnly} className="input" value={it.fabric ?? ""} maxLength={120} onChange={(e) => upd(i, { fabric: e.target.value || undefined })} /></label>
                <label><span className="label">Складка</span><input disabled={readOnly} className="input" value={it.pleat ?? ""} maxLength={60} onChange={(e) => upd(i, { pleat: e.target.value || undefined })} /></label>
                <label className="col-span-2"><span className="label">Примечание</span><input disabled={readOnly} className="input" value={it.note ?? ""} maxLength={500} onChange={(e) => upd(i, { note: e.target.value || undefined })} /></label>
              </div>
            </li>
          );
        })}
      </ol>

      {!readOnly && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setItems((l) => [...l, blank()])}>+ Добавить окно</button>
          <span className="flex-1" />
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy || !dirty} onClick={() => save(false)}>{busy ? "Сохраняю…" : "Сохранить"}</button>
          <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => save(true)}>Замер готов</button>
        </div>
      )}
      {(failed || !online) && <div role="alert" className="mt-3 rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm text-bad-text">Не сохранено: {failed ?? "нет сети"}. Введённое осталось в этом браузере.</div>}
      {dirty && !failed && online && !readOnly && <p className="mt-2 text-xs text-muted">Есть несохранённые изменения.</p>}
      <p className="mt-2 text-xs text-muted">Ширина {WIDTH_CM.min}–{WIDTH_CM.max} см, высота {HEIGHT_CM.min}–{HEIGHT_CM.max} см; значения вне диапазона подсвечены, но сохраняются. Цены вводятся в КП.</p>
    </div>
  );
}
