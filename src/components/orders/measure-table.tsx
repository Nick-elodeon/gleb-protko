"use client";
import { errorMessage } from "@/lib/api-client";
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
import { t } from "@/i18n";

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
      if (r.warn) toast.show({ text: r.message ?? "", tone: "info" }); else toast.ok(r.message ?? t("common.common.sohraneno"));
      router.refresh();
    } catch (e) { setFailed(errorMessage(e, t("orders.measureTable.netSvyaziSServerom"))); }
    finally { lock.current = false; setBusy(false); }
  };

  const cell = "input py-1.5 text-sm";
  const sizeCls = (bad: boolean) => clsx(cell, bad && "border-bad bg-bad/5");
  const sizeTitle = (r: { min: number; max: number }) => t("orders.measureTable.obychnoSm", { min: r.min, max: r.max });

  return (
    <div>
      {!readOnly && <MeasureParsePanel orderId={orderId} onAdd={(rows, runId) => { parsed.current = { runId, items: rows }; setItems((l) => [...l.filter((i) => i.room || i.kind || i.widthCm || i.heightCm), ...rows]); }} />}
      {restored && <p className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-warn/10 px-3 py-2 text-sm">{t("orders.measureTable.vosstanovlenNesohranennyyZamer")}<button className="font-semibold text-primary" onClick={() => { setItems(saved.length ? saved : [blank()]); draft.clear(); setRestored(false); }}>{t("orders.common.otbrosit")}</button></p>}

      {/* Desktop: таблица с заголовками */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[920px] border-separate border-spacing-y-1 text-sm">
          <thead>
            <tr className="text-left text-xs font-semibold text-muted">
              <th className="px-1 font-semibold">{t("orders.common.komnata")}</th><th className="w-16 px-1 font-semibold">{t("orders.common.okon")}</th><th className="px-1 font-semibold">{t("common.common.chto")}</th>
              <th className="w-24 px-1 font-semibold" title={sizeTitle(WIDTH_CM)}>{t("orders.common.shirinaSm")}</th><th className="w-24 px-1 font-semibold" title={sizeTitle(HEIGHT_CM)}>{t("orders.common.vysotaSm")}</th>
              <th className="px-1 font-semibold">{t("orders.common.tkan")}</th><th className="w-28 px-1 font-semibold">{t("orders.measureTable.skladka")}</th><th className="px-1 font-semibold">{t("orders.measureTable.primechanie")}</th>
              <th className="w-10 px-1 text-center font-semibold" aria-label={t("common.common.foto")}>📷</th><th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {items.map((it, i) => {
              const wBad = outOfRange(it.widthCm, WIDTH_CM), hBad = outOfRange(it.heightCm, HEIGHT_CM);
              return (
                <tr key={i} className="align-top" data-measure-row>
                  <td className="px-1"><input aria-label={t("orders.measureTable.komnataStroka", { i: i + 1 })} disabled={readOnly} className={cell} value={it.room} maxLength={80} placeholder={t("orders.common.gostinaya")} onChange={(e) => upd(i, { room: e.target.value })} /></td>
                  <td className="px-1"><input aria-label={t("orders.measureTable.okonStroka", { i: i + 1 })} disabled={readOnly} inputMode="numeric" className={clsx(cell, "num")} value={it.windows} onChange={(e) => upd(i, { windows: Math.max(0, Math.min(50, parseInt(e.target.value, 10) || 0)) })} /></td>
                  <td className="px-1"><input aria-label={t("orders.measureTable.chtoStroka", { i: i + 1 })} disabled={readOnly} className={cell} value={it.kind} maxLength={80} placeholder={t("orders.measureTable.portery")} onChange={(e) => upd(i, { kind: e.target.value })} /></td>
                  <td className="px-1"><MoneyInput aria-label={t("orders.measureTable.shirinaSmStroka", { i: i + 1 })} title={sizeTitle(WIDTH_CM)} disabled={readOnly} className={sizeCls(wBad)} value={it.widthCm} onValue={(v) => upd(i, { widthCm: v && v > 0 ? v : undefined })} /></td>
                  <td className="px-1"><MoneyInput aria-label={t("orders.measureTable.vysotaSmStroka", { i: i + 1 })} title={sizeTitle(HEIGHT_CM)} disabled={readOnly} className={sizeCls(hBad)} value={it.heightCm} onValue={(v) => upd(i, { heightCm: v && v > 0 ? v : undefined })} /></td>
                  <td className="px-1"><input aria-label={t("orders.measureTable.tkanStroka", { i: i + 1 })} disabled={readOnly} className={cell} value={it.fabric ?? ""} maxLength={120} onChange={(e) => upd(i, { fabric: e.target.value || undefined })} /></td>
                  <td className="px-1"><input aria-label={t("orders.measureTable.skladkaStroka", { i: i + 1 })} disabled={readOnly} className={cell} value={it.pleat ?? ""} maxLength={60} placeholder="×2" onChange={(e) => upd(i, { pleat: e.target.value || undefined })} /></td>
                  <td className="px-1"><input aria-label={t("orders.measureTable.primechanieStroka", { i: i + 1 })} disabled={readOnly} className={cell} value={it.note ?? ""} maxLength={500} onChange={(e) => upd(i, { note: e.target.value || undefined })} />
                    {(wBad || hBad) && <p className="mt-0.5 text-xs text-bad-text">{rangeIssues(it).join(", ")}</p>}</td>
                  <td className="px-1 text-center"><Link href="?tab=files" className="btn-quiet min-h-[36px] min-w-[36px] justify-center" aria-label={t("orders.measureTable.fotoOknaStroka", { i: i + 1 })}><Icon name="camera" className="h-4 w-4" /></Link></td>
                  <td className="px-1">{!readOnly && <button type="button" className="btn-quiet min-h-[36px] min-w-[36px] justify-center text-lg" aria-label={t("orders.measureTable.udalitStroku", { i: i + 1 })} onClick={() => del(i)}>×</button>}</td>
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
              <div className="mb-2 flex items-center justify-between"><span className="text-sm font-semibold">{t("orders.measureTable.poziciya", { i: i + 1 })}</span>
                <span className="flex gap-1"><Link href="?tab=files" className="btn-quiet min-h-[44px] min-w-[44px] justify-center" aria-label={t("orders.measureTable.fotoOkna")}><Icon name="camera" className="h-5 w-5" /></Link>
                  {!readOnly && <button type="button" className="btn-quiet min-h-[44px] min-w-[44px] justify-center text-lg" aria-label={t("orders.measureTable.udalitPoziciyu", { i: i + 1 })} onClick={() => del(i)}>×</button>}</span></div>
              <div className="grid grid-cols-2 gap-2">
                <label className="col-span-2"><span className="label">{t("orders.common.komnata")}</span><input disabled={readOnly} className="input" value={it.room} maxLength={80} onChange={(e) => upd(i, { room: e.target.value })} /></label>
                <label><span className="label">{t("common.common.chto")}</span><input disabled={readOnly} className="input" value={it.kind} maxLength={80} onChange={(e) => upd(i, { kind: e.target.value })} /></label>
                <label><span className="label">{t("orders.common.okon")}</span><input disabled={readOnly} inputMode="numeric" className="input num" value={it.windows} onChange={(e) => upd(i, { windows: Math.max(0, Math.min(50, parseInt(e.target.value, 10) || 0)) })} /></label>
                <label><span className="label">{t("orders.common.shirinaSm")}</span><MoneyInput disabled={readOnly} className={clsx(wBad && "border-bad bg-bad/5")} value={it.widthCm} onValue={(v) => upd(i, { widthCm: v && v > 0 ? v : undefined })} /></label>
                <label><span className="label">{t("orders.common.vysotaSm")}</span><MoneyInput disabled={readOnly} className={clsx(hBad && "border-bad bg-bad/5")} value={it.heightCm} onValue={(v) => upd(i, { heightCm: v && v > 0 ? v : undefined })} /></label>
                {(wBad || hBad) && <p className="col-span-2 text-xs text-bad-text">{rangeIssues(it).join(", ")}</p>}
                <label><span className="label">{t("orders.common.tkan")}</span><input disabled={readOnly} className="input" value={it.fabric ?? ""} maxLength={120} onChange={(e) => upd(i, { fabric: e.target.value || undefined })} /></label>
                <label><span className="label">{t("orders.measureTable.skladka")}</span><input disabled={readOnly} className="input" value={it.pleat ?? ""} maxLength={60} onChange={(e) => upd(i, { pleat: e.target.value || undefined })} /></label>
                <label className="col-span-2"><span className="label">{t("orders.measureTable.primechanie")}</span><input disabled={readOnly} className="input" value={it.note ?? ""} maxLength={500} onChange={(e) => upd(i, { note: e.target.value || undefined })} /></label>
              </div>
            </li>
          );
        })}
      </ol>

      {!readOnly && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setItems((l) => [...l, blank()])}>{t("orders.measureTable.dobavitOkno")}</button>
          <span className="flex-1" />
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy || !dirty} onClick={() => save(false)}>{busy ? t("common.common.sohranyayu") : t("common.common.sohranit")}</button>
          <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => save(true)}>{t("orders.measureTable.zamerGotov")}</button>
        </div>
      )}
      {(failed || !online) && <div role="alert" className="mt-3 rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm text-bad-text">{t("orders.measureTable.neSohranenoVvedennoeOstalos", { failed: failed ?? t("orders.common.netSeti") })}</div>}
      {dirty && !failed && online && !readOnly && <p className="mt-2 text-xs text-muted">{t("orders.common.estNesohranennyeIzmeneniya")}</p>}
      <p className="mt-2 text-xs text-muted">{t("orders.measureTable.shirinaSmVysotaSm", { min: WIDTH_CM.min, max: WIDTH_CM.max, min2: HEIGHT_CM.min, max2: HEIGHT_CM.max })}</p>
    </div>
  );
}
