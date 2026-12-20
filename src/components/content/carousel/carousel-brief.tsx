"use client";
/**
 * The carousel's «Что сделать» (owner 13.12: «выделить фотки, дать задание и всё»): the picked photos as a numbered strip (drag or ←/→ to
 * reorder, × to remove), ONE text box, and «Понял так: 5 слайдов · фото 1 → слайд 1 · LV · призыв: …» — the reading of the text, every
 * item a tap to change. Used by the one carousel screen (plan «Реализовать», «+ Создать», Студия, Library).
 */
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { api } from "@/lib/api-client";
import { Icon } from "@/components/ui";
import { MAX_SLIDES, movePhotoToSlide, planItems, roughBriefPlan, type BriefLang, type BriefPlan, type PlanItem } from "@/lib/content/carousel/brief-plan";

export type BriefPhotoView = { assetId: string; thumb: string; description: string | null };
const LANGS: BriefLang[] = ["lv", "ru", "en"];

/** ←/→ (or a drop) moves one photo of the pick; returns the new order */
export function movePick(xs: readonly string[], from: number, to: number): string[] {
  if (from < 0 || from >= xs.length || to < 0 || to >= xs.length || from === to) return [...xs];
  const next = [...xs];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x!);
  return next;
}

export function PickedStrip({ photos, picked, onChange }: { photos: BriefPhotoView[]; picked: string[]; onChange: (next: string[]) => void }) {
  const drag = useRef<number | null>(null);
  if (!picked.length) return null;
  return (
    <ul className="flex gap-2 overflow-x-auto pb-1" aria-label={t("content.realise.pickedPhotos", { n: picked.length })} data-testid="realise-picked-photos">
      {picked.map((id, n) => {
        const p = photos.find((x) => x.assetId === id);
        if (!p) return null;
        return (
          <li key={id} draggable onDragStart={() => { drag.current = n; }} onDragOver={(e) => e.preventDefault()}
            onDrop={() => { if (drag.current != null) onChange(movePick(picked, drag.current, n)); drag.current = null; }}
            className="relative h-24 w-[72px] shrink-0 cursor-grab overflow-hidden rounded-lg bg-stone-2" data-testid="picked-photo">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.thumb} alt={p.description ?? ""} loading="lazy" className="h-full w-full object-cover" draggable={false} />
            <span className="absolute left-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-micro font-bold text-white">{n + 1}</span>
            <button type="button" className="absolute right-0.5 top-0.5 flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-ink" onClick={() => onChange(picked.filter((x) => x !== id))} aria-label={t("content.realise.removePhoto", { n: n + 1 })}><Icon name="x" className="h-3.5 w-3.5" /></button>
            <span className="absolute inset-x-0 bottom-0 flex justify-between bg-white/85">
              <button type="button" className="h-7 w-7 text-sm font-bold disabled:opacity-30" disabled={n === 0} onClick={() => onChange(movePick(picked, n, n - 1))} aria-label={t("content.carBrief.left", { n: n + 1 })}>←</button>
              <button type="button" className="h-7 w-7 text-sm font-bold disabled:opacity-30" disabled={n === picked.length - 1} onClick={() => onChange(movePick(picked, n, n + 1))} aria-label={t("content.carBrief.right", { n: n + 1 })}>→</button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function itemText(i: PlanItem): string {
  switch (i.kind) {
    case "slides": return i.n ? t("content.carBrief.slides", { n: i.n }) : t("content.carBrief.slidesAuto");
    case "photo": return t("content.carBrief.photo", { photo: i.photoNo, slide: i.slide });
    case "language": return i.language ? i.language.toUpperCase() : t("content.carBrief.langAuto");
    case "tone": return t("content.carBrief.tone", { text: i.text });
    default: return t("content.carBrief.cta", { text: i.text });
  }
}

/** The text box and «Понял так». `plan` is the reading the builder gets; a new text is read again (the taps on the old reading go). */
export function CarouselBrief({ business, brief, onBrief, picked, photos, plan, onPlan, label }: {
  business: string; brief: string; onBrief: (v: string) => void; picked: string[]; photos: BriefPhotoView[];
  plan: BriefPlan; onPlan: (p: BriefPlan) => void; label?: string;
}) {
  const [reading, setReading] = useState(false);
  // «тон» / «призыв»: the chip itself turns into a field (no browser prompt window); Enter or leaving saves, Esc cancels
  const [typing, setTyping] = useState<{ kind: "cta" | "tone"; text: string } | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const local = roughBriefPlan(brief, picked.map((id) => ({ assetId: id, description: photos.find((p) => p.assetId === id)?.description ?? null })));
    onPlan(local);
    if (brief.trim().length < 3) return;
    const my = ++seq.current;
    const timer = setTimeout(() => {
      setReading(true);
      api<{ plan: BriefPlan }>("/api/content/carousel/understand", { method: "POST", body: { business, brief, assetIds: picked } })
        .then((r) => { if (my === seq.current) onPlan(r.plan); })
        .catch(() => { /* the rough reading stays */ })
        .finally(() => { if (my === seq.current) setReading(false); });
    }, 900);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read again when the text or the pick changes
  }, [brief, picked.join(","), business]);

  const tap = (i: PlanItem) => {
    if (i.kind === "slides") onPlan({ ...plan, slides: i.n == null ? Math.max(3, picked.length || 5) : i.n >= MAX_SLIDES ? null : i.n + 1, photoBySlide: plan.photoBySlide });
    else if (i.kind === "photo") { const n = Math.max(plan.slides ?? 0, picked.length); onPlan(movePhotoToSlide(plan, picked, i.assetId, i.slide >= n ? 1 : i.slide + 1)); }
    else if (i.kind === "language") { const k = i.language ? LANGS.indexOf(i.language) : -1; onPlan({ ...plan, language: k >= LANGS.length - 1 ? null : LANGS[k + 1]! }); }
    else if (i.kind === "cta" || i.kind === "tone") setTyping({ kind: i.kind, text: i.text });
  };
  const cancelTyping = useRef(false);
  const commitTyping = () => {
    if (!typing) return;
    if (cancelTyping.current) { cancelTyping.current = false; setTyping(null); return; }
    const v = typing.text.trim();
    setTyping(null);
    onPlan({ ...plan, [typing.kind]: v ? v.slice(0, 160) : null });
  };
  const slidesNow = plan.slides;
  return (
    <div className="space-y-2" data-testid="carousel-brief">
      <label className="block">
        <span className="label text-base">{label ?? t("content.carBrief.what")}</span>
        <textarea className="input min-h-[120px] resize-y text-base" rows={5} maxLength={4000} value={brief} onChange={(e) => onBrief(e.target.value)}
          placeholder={t("content.carBrief.placeholder")} data-testid="realise-request" />
      </label>
      <p className="flex flex-wrap items-center gap-1.5 text-sm" data-testid="brief-understood" aria-live="polite">
        <span className="font-semibold">{t("content.carBrief.understood")}</span>
        {planItems(plan, picked).map((i, n) => (typing && i.kind === typing.kind ? (
          <input key={`${i.kind}${n}`} className="input min-h-[36px] !w-auto min-w-[220px] flex-1 py-1 text-sm" autoFocus maxLength={160} value={typing.text} data-testid={`understood-${i.kind}-input`}
            aria-label={i.kind === "cta" ? t("content.carBrief.ctaAsk") : t("content.carBrief.toneAsk")}
            onFocus={(e) => e.currentTarget.select()} onChange={(e) => setTyping({ kind: typing.kind, text: e.target.value })} onBlur={commitTyping}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitTyping(); } else if (e.key === "Escape") { e.preventDefault(); cancelTyping.current = true; setTyping(null); } }} />
        ) : (
          <button key={`${i.kind}${n}`} type="button" onClick={() => tap(i)} title={t("content.carBrief.tapHint")}
            className={clsx("chip min-h-[32px] border px-2.5", i.kind === "photo" ? "border-line bg-white" : "border-primary/40 bg-primary/5")} data-testid={`understood-${i.kind}`}>
            {itemText(i)}
          </button>
        )))}
        {reading && <span className="text-xs text-muted">{t("content.carBrief.reading")}</span>}
      </p>
      {slidesNow == null && !picked.length && <p className="text-xs text-muted">{t("content.carBrief.noPhotos")}</p>}
    </div>
  );
}
