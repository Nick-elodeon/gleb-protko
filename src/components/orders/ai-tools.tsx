"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import clsx from "clsx";
import type { OrderItem } from "@/lib/db/schema";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { api as request } from "@/lib/api-client";
import type { ParsedRow } from "@/lib/messaging/measure-parse";
import { t } from "@/i18n";

type ParseResp = { result: { mode: "manual"; reasonText: string } | { mode: "ai"; runId: string; output: { rows: ParsedRow[]; wishes: string[] } } };

/** A parsed row as a table row; doubtful fields go to the note as «проверить: …» so they cannot be missed. */
export function rowToItem(r: ParsedRow): OrderItem {
  const check = r.to_check.length ? t("orders.aiTools.proverit", { toCheck: r.to_check.join(", ") }) : "";
  const note = [r.note, check].filter(Boolean).join(" · ");
  return {
    room: r.room, windows: r.windows, kind: r.kind, ...(r.widthCm ? { widthCm: r.widthCm } : {}), ...(r.heightCm ? { heightCm: r.heightCm } : {}),
    ...(r.fabric ? { fabric: r.fabric } : {}), ...(r.pleat ? { pleat: r.pleat } : {}), ...(note ? { note } : {}),
  };
}

/** «✦ Разобрать текст» above the measurement table: dictated or typed note → rows. Rows are added to the table, not saved. */
export function MeasureParsePanel({ orderId, onAdd }: { orderId: string; onAdd: (items: OrderItem[], runId: string) => void }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [res, setRes] = useState<{ runId: string; rows: ParsedRow[]; wishes: string[] } | null>(null);
  const go = () => run(async () => {
    setNote(null); setRes(null);
    try {
      const r = await request<ParseResp>(`/api/orders/${orderId}/ai`, { method: "POST", body: { action: "parse", text } });
      if (r.result.mode === "manual") setNote(r.result.reasonText); else if (!r.result.output.rows.length) setNote(t("orders.aiTools.vTeksteNeNashlos")); else setRes({ runId: r.result.runId, ...r.result.output });
    } catch (e) { toast.error(e, t("orders.aiTools.nePoluchilosRazobratTekst")); }
  });
  const add = () => {
    if (!res) return;
    onAdd(res.rows.map(rowToItem), res.runId);
    toast.ok(t("orders.aiTools.dobavlenoStrokProverteIh", { length: res.rows.length }));
    setRes(null); setText(""); setOpen(false);
  };
  const discard = () => run(async () => {
    if (res) await request(`/api/orders/${orderId}/ai`, { method: "POST", body: { action: "parse_review", runId: res.runId, verdict: "rejected" } }).catch(() => undefined);
    setRes(null);
  });
  return (
    <div className="mb-3" data-measure-parse>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="btn-quiet min-h-[44px]"><span aria-hidden className="text-ai">✦ </span>{t("orders.aiTools.razobratTekstZamera")}</button>
      {open && (
        <div className="mt-2 space-y-2 rounded-xl border border-line bg-stone p-3">
          <label className="block"><span className="label">{t("orders.aiTools.tekstIliRasshifrovkaZamera")}</span>
            <textarea className="input min-h-[96px]" maxLength={6000} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("orders.aiTools.gostinayaDvaOknaShirina")} /></label>
          <p className="text-xs text-muted">{t("orders.aiTools.tekstUhoditVIi")}</p>
          <button type="button" disabled={busy || text.trim().length < 3} onClick={go} className="btn-primary min-h-[44px]">{busy ? t("orders.aiTools.razbirayu") : t("orders.aiTools.razobrat")}</button>
          {note && <p role="status" className="text-sm text-muted">{note}</p>}
          {res && (
            <div className="rounded-lg border border-line bg-white p-2.5">
              <ul className="space-y-1.5 text-sm">
                {res.rows.map((r, i) => (
                  <li key={i} className={clsx("rounded-md px-2 py-1", r.to_check.length ? "bg-warn/10" : "bg-stone")}>
                    <b>{r.room || t("orders.aiTools.bezNazvaniya")}</b>{t("orders.aiTools.okonSm", { kind: r.kind || "—", windows: r.windows, widthCm: r.widthCm ?? "?", heightCm: r.heightCm ?? "?" })}{r.fabric ? ` · ${r.fabric}` : ""}
                    {r.to_check.length > 0 && <span className="block text-xs font-semibold text-warn-text">{t("orders.aiTools.proverit2", { toCheck: r.to_check.join(", ") })}</span>}
                  </li>
                ))}
              </ul>
              {res.wishes.length > 0 && <p className="mt-2 text-xs text-muted">{t("orders.aiTools.pozhelaniyaKlienta", { wishes: res.wishes.join("; ") })}</p>}
              <div className="mt-2 flex flex-wrap gap-1.5"><button type="button" onClick={add} className="btn-primary min-h-[44px]">{t("orders.aiTools.dobavitVTablicu")}</button>
                <button type="button" disabled={busy} onClick={discard} className="btn-quiet min-h-[44px]">{t("common.common.neTo")}</button></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** «✦ Черновик КП от ИИ»: positions and quantities from the measurement, prices from the catalog. The draft waits in «Решения». */
export function QuoteDraftButton({ orderId, className }: { orderId: string; className?: string }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [note, setNote] = useState<string | null>(null);
  const go = () => run(async () => {
    setNote(null);
    try {
      const r = await request<{ result: { mode: "manual"; reasonText: string } | { mode: "ai"; lines: number } }>(`/api/orders/${orderId}/ai`, { method: "POST", body: { action: "quote_draft" } });
      if (r.result.mode === "manual") setNote(r.result.reasonText); else { toast.ok(t("orders.aiTools.chernovikKpZhdetVas")); router.refresh(); }
    } catch (e) { toast.error(e, t("orders.aiTools.nePoluchilosPodgotovitKp")); }
  });
  return (
    <div>
      <button type="button" disabled={busy} onClick={go} className={className ?? "btn-ghost min-h-[44px]"}><span aria-hidden className="text-ai">✦ </span>{busy ? t("common.common.gotovlyu") : t("orders.aiTools.chernovikKpOtIi")}</button>
      {note && <p role="status" className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  );
}
