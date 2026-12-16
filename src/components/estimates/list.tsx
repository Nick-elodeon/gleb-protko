"use client";
/** «Расчёт смет»: list with search and status, «Новая смета», «Из описания» (text → draft estimate). */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { Icon, Pill } from "@/components/ui";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import type { EstimateListItem } from "@/lib/estimates/service";
import type { EstimateStatus } from "@/lib/estimates/types";
import { MicButton, insertAt } from "@/components/ui/mic-button";
import { PhotoPickButton, PhotoStrip, usePickedPhotos } from "./photo-intake";
import { t } from "@/i18n";

const STATUS_LABEL = (s: EstimateStatus) => ({ draft: t("estimates.ui.stDraft"), ready: t("estimates.ui.stReady"), sent: t("estimates.ui.stSent"), accepted: t("estimates.ui.stAccepted"), archived: t("estimates.ui.stArchived") })[s];
const TONE: Record<EstimateStatus, "neutral" | "info" | "ok" | "warn"> = { draft: "neutral", ready: "info", sent: "info", accepted: "ok", archived: "warn" };
const FILTERS = ["active", "draft", "ready", "sent", "accepted", "archived", "all"] as const;
const dt = (iso: string) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`; };

export function EstimatesList({ initial, canWrite }: { initial: EstimateListItem[]; canWrite: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState(initial);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<(typeof FILTERS)[number]>("active");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"" | "new" | "text">("");
  const [first, setFirst] = useState(true);
  const pk = usePickedPhotos();
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (first) { setFirst(false); return; }
    const h = setTimeout(async () => {
      try { setItems((await api<{ estimates: EstimateListItem[] }>(`/api/estimates?q=${encodeURIComponent(q)}&status=${status}`)).estimates); } catch (e) { toast.error(e); }
    }, 250);
    return () => clearTimeout(h);
  }, [q, status]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Dictated words go in at the cursor (or at the end); never submitted by themselves. */
  const dictated = (said: string) => {
    const a = area.current;
    const r = insertAt(text, said, a?.selectionStart ?? null, a?.selectionEnd ?? null);
    setText(r.value);
    requestAnimationFrame(() => { a?.focus(); a?.setSelectionRange(r.caret, r.caret); });
  };
  /** Text and/or photos together: one request makes the estimate and the assistant reads the photos; the estimate opens with the proposal ready. */
  const createFromPhotos = async () => {
    setBusy("text");
    try {
      const fd = new FormData();
      for (const p of pk.photos) fd.append("file", p.file);
      if (text.trim()) fd.set("text", text.trim());
      const r = await api<{ estimate: { id: string }; error: string | null }>("/api/estimates/from-photos", { method: "POST", body: fd });
      if (r.error) toast.show({ text: r.error, tone: "bad", ms: 9000 });
      router.push(`/orders/estimates/${r.estimate.id}`);
    } catch (e) { toast.error(e); setBusy(""); }
  };
  const create = async (withText: boolean) => {
    if (withText && pk.photos.length) return createFromPhotos();
    setBusy(withText ? "text" : "new");
    try {
      const r = await api<{ estimate: { id: string }; parse: { mode: string; reasonText: string | null; positions: number } | null }>("/api/estimates", { method: "POST", body: withText ? { text } : {} });
      if (r.parse?.mode === "simple") toast.show({ text: `${r.parse.reasonText ?? ""} ${t("estimates.ui.simpleFilled", { n: r.parse.positions })}`.trim(), tone: "neutral", ms: 9000 });
      router.push(`/orders/estimates/${r.estimate.id}`);
    } catch (e) { toast.error(e); setBusy(""); }
  };

  return (
    <div className="space-y-4">
      {canWrite && (
        <section className={clsx("card border-primary/30 p-4 sm:p-5", pk.over && "ring-2 ring-primary")} {...pk.drop} data-photo-drop="">
          <h2 className="text-title">{t("estimates.ui.makeTitle")}</h2>
          <p className="mt-1 text-small text-muted">{t("estimates.ui.fillHintList")}</p>
          <textarea ref={area} autoFocus className="input mt-3 min-h-[120px] text-body" value={text} placeholder={t("estimates.ui.fillPlaceholder")} aria-label={t("estimates.ui.makeTitle")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && (text.trim().length >= 3 || pk.photos.length)) void create(true); }} />
          <PhotoStrip photos={pk.photos} onRemove={pk.remove} />
          {pk.over && <p className="mt-2 text-small font-semibold text-primary">{t("estimates.photo.drop")}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary min-h-[44px]" disabled={!!busy || (text.trim().length < 3 && !pk.photos.length)} onClick={() => void create(true)}>
              <Icon name="spark" className="h-4 w-4" />{busy === "text" ? (pk.photos.length ? t("estimates.photo.working") : t("estimates.ui.filling")) : t("estimates.ui.createFromText")}
            </button>
            <PhotoPickButton onFiles={pk.add} disabled={!!busy} full={pk.full} />
            <MicButton business="homestory" onText={dictated} disabled={!!busy} />
            <span className="text-small text-muted">{t("estimates.ui.or")}</span>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={!!busy} onClick={() => void create(false)}><Icon name="plus" className="h-4 w-4" />{busy === "new" ? t("estimates.ui.creating") : t("estimates.ui.newEmpty")}</button>
          </div>
          <p className="mt-3 flex items-center gap-2 text-small text-muted"><Icon name="mic" className="h-4 w-4" />{t("estimates.ui.voiceHint")}</p>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input className="input max-w-sm" type="search" placeholder={t("estimates.ui.search")} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t("estimates.ui.search")} />
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button key={f} type="button" onClick={() => setStatus(f)} aria-pressed={status === f}
              className={clsx("chip-btn rounded-full border px-3 py-1 text-small", status === f ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")}>
              {f === "active" ? t("estimates.ui.fActive") : f === "all" ? t("estimates.ui.fAll") : STATUS_LABEL(f)}
            </button>
          ))}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="card p-8 text-center text-small text-muted">{q ? t("estimates.ui.nothingFound") : t("estimates.ui.empty")}</div>
      ) : (
        <div className="card divide-y divide-line">
          {items.map((e) => (
            <Link key={e.id} href={`/orders/estimates/${e.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-stone/60">
              <span className="w-14 font-semibold tabular-nums">№{e.number}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{e.clientName || t("estimates.ui.noClient")}</span>
                <span className="block truncate text-small text-muted">{e.title || "—"}</span>
              </span>
              <Pill tone={TONE[e.status]}>{STATUS_LABEL(e.status)}</Pill>
              {e.source === "telegram" || e.source === "voice" ? <Pill tone="info">{t("estimates.ui.fromBot")}</Pill> : null}
              <span className="w-28 text-right font-semibold tabular-nums">{fmtMoney(e.totalCents, { decimals: "always" })}</span>
              <span className="w-24 text-right text-small text-muted">{dt(e.updatedAt)}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
