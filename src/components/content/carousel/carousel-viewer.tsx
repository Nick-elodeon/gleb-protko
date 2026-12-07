"use client";
/**
 * Full-screen view of a carousel (SA carousel-preview.tsx): the slide large with ← / → (buttons and keys), the strip of slides, the
 * caption that opens in full, «Как создан слайд» (role, text, picture request, product source, what to check). Escape closes and
 * the focus goes back to the button that opened it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/i18n";
import { strategyLabel, roleLabel, provenanceLabel } from "./labels";
import { formatAspect, type CanvasFormat } from "@/lib/content/carousel/format";

export type ViewerSlide = {
  role: string; copy: { headline: string; body: string };
  visual: { strategy: string; prompt?: string; sourceUrl?: string; imageUrl?: string; referenceProduct?: { sourceUrl: string; imageUrl: string } };
  claimsToReview?: { text: string; provenance: { kind: string; sourceUrl?: string } }[];
};

export function CarouselViewer({ open, onClose, files, slides, start, title, status, caption, format, language }: {
  open: boolean; onClose: () => void; files: (string | null)[]; slides: ViewerSlide[]; start: number; title: string; status: string; caption: string; format: CanvasFormat; language?: string;
}) {
  const [i, setI] = useState(start);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const cap = useRef<HTMLParagraphElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const n = files.length;
  useEffect(() => { if (open) setI(Math.max(0, Math.min(start, n - 1))); }, [open, start, n]);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus());
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      if (n && e.key === "ArrowLeft") setI((c) => (c - 1 + n) % n);
      if (n && e.key === "ArrowRight") setI((c) => (c + 1) % n);
    };
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("keydown", key, true); document.body.style.overflow = prev; if (opener && document.contains(opener)) opener.focus(); };
  }, [open, n, onClose]);
  useLayoutEffect(() => {
    const el = cap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const check = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check); ro.observe(el);
    return () => ro.disconnect();
  }, [caption, expanded, open]);
  if (!open || typeof document === "undefined") return null;
  const s = slides[i];
  const move = (d: number) => n && setI((c) => (c + d + n) % n);
  const sources = s?.visual.strategy === "catalog-image" ? [{ label: t("content.cv.productSource"), href: s.visual.sourceUrl }, { label: t("content.cv.productPhoto"), href: s.visual.imageUrl }]
    : s?.visual.strategy === "generated-context" && s.visual.referenceProduct ? [{ label: t("content.cv.productSource"), href: s.visual.referenceProduct.sourceUrl }, { label: t("content.cv.referencePhoto"), href: s.visual.referenceProduct.imageUrl }] : [];
  return createPortal(
    <div className="fixed inset-0 z-dialog bg-black/85" data-modal-layer onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} role="dialog" aria-modal="true" aria-labelledby="cv-title" className="mx-auto grid h-full max-w-7xl gap-4 overflow-y-auto p-3 sm:p-6 lg:grid-cols-[minmax(0,1fr)_360px]" data-testid="carousel-viewer">
        <div className="flex min-h-0 flex-col items-center justify-center gap-3">
          <div className="relative w-full" style={{ maxWidth: `min(100%, calc((100dvh - 180px) * ${format === "9:16" ? 0.5625 : format === "1:1" ? 1 : 0.8}))` }}>
            <div className="w-full overflow-hidden rounded-2xl bg-stone-2" style={{ aspectRatio: formatAspect(format) }}>
              {files[i] ? <img src={files[i]!} alt={s?.copy.headline || t("content.cw.slideN", { n: i + 1 })} className="h-full w-full object-cover" /> : <p className="grid h-full place-items-center text-sm text-muted">{t("content.cv.noFiles")}</p>}
            </div>
            {n > 1 && <>
              <button type="button" className="absolute left-2 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-lg font-bold shadow" aria-label={t("content.cw.prev")} onClick={() => move(-1)}>‹</button>
              <button type="button" className="absolute right-2 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-lg font-bold shadow" aria-label={t("content.cw.next")} onClick={() => move(1)}>›</button>
            </>}
          </div>
          <div className="flex max-w-full gap-1.5 overflow-x-auto pb-1" aria-label={t("content.cv.strip")}>
            {files.map((f, k) => (
              <button key={k} type="button" aria-label={t("content.cw.openSlide", { n: k + 1 })} aria-current={k === i ? "true" : undefined} onClick={() => setI(k)}
                className={`relative w-12 shrink-0 overflow-hidden rounded-md border-2 ${k === i ? "border-white" : "border-transparent opacity-70"}`} style={{ aspectRatio: formatAspect(format) }}>
                {f && <img src={f} alt="" className="h-full w-full object-cover" />}<span className="absolute bottom-0.5 left-0.5 rounded bg-black/60 px-1 text-micro text-white">{k + 1}</span>
              </button>
            ))}
          </div>
        </div>
        <aside className="space-y-4 self-start rounded-2xl bg-white p-4 text-sm">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1"><h2 id="cv-title" className="h2 break-words">{title}</h2><span className="text-xs text-muted">{status}</span></div>
            <button type="button" data-autofocus className="btn-quiet min-h-[40px] min-w-[40px]" aria-label={t("content.cv.close")} onClick={onClose}>✕</button>
          </div>
          {n > 0 && <div><span aria-live="polite" className="font-semibold">{t("content.cw.slideOf", { n: i + 1, m: n })}</span><div className="mt-1 h-1 rounded-full bg-stone-2"><div className="h-full rounded-full bg-primary" style={{ width: `${((i + 1) / n) * 100}%` }} /></div></div>}
          <div>
            <p ref={cap} lang={language} className={`whitespace-pre-wrap text-ink-2 ${expanded ? "" : "line-clamp-4"}`}>{caption || t("content.cv.noCaption")}</p>
            {(overflows || expanded) && <button type="button" className="mt-1 text-xs font-bold text-primary" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>{expanded ? t("content.cv.captionLess") : t("content.cv.captionMore")}</button>}
          </div>
          {s && (
            <details className="rounded-lg border border-line p-3" data-testid="slide-how">
              <summary className="flex cursor-pointer justify-between gap-2 font-semibold"><span>{t("content.cv.how")}</span><span className="text-muted">{strategyLabel(s.visual.strategy)}</span></summary>
              <div className="mt-2 space-y-2">
                <p className="text-xs font-bold text-muted">{roleLabel(s.role)}</p>
                <h3 className="font-semibold" lang={language}>{s.copy.headline}</h3>
                {s.copy.body && <p className="whitespace-pre-wrap" lang={language}>{s.copy.body}</p>}
                {s.visual.prompt && <section><h4 className="text-xs font-bold">{t("content.cv.visualPrompt")}</h4><p className="text-ink-2">{s.visual.prompt}</p></section>}
                {s.visual.strategy === "generated-context" && s.visual.referenceProduct && <p className="text-xs text-muted">{t("content.cv.byProductPhoto")}</p>}
                {sources.filter((x) => x.href).map((x) => <a key={`${x.label}${x.href}`} href={x.href} target="_blank" rel="noopener noreferrer" className="block truncate text-xs font-bold text-primary">{x.label} · {x.href}</a>)}
                {s.claimsToReview && s.claimsToReview.length > 0 && (
                  <section><h4 className="text-xs font-bold">{t("content.cv.toCheck")}</h4>
                    {s.claimsToReview.map((c, k) => <div key={k} className="mt-1"><p>{c.text}</p><span className="text-xs text-muted">{provenanceLabel(c.provenance.kind)}</span></div>)}
                  </section>
                )}
              </div>
            </details>
          )}
          {n > 1 && <p className="text-xs text-muted">{t("content.cv.keysHint")}</p>}
        </aside>
      </div>
    </div>,
    document.body,
  );
}
