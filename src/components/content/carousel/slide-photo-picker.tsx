"use client";
/**
 * «Фото из материалов» of one slide (owner 13.12: «надо чтобы я мог просмотреть все фото, а не рандомно ставилась фотка»): ALL photos of this
 * business (+ «Общее») from Материалы, by day, newest first, with a search by name / description. A tap previews the photo ON the slide at once
 * (`onPreview`), «Поставить» sets it on THIS slide only (no AI cost), «Отмена» / Esc restores the slide. The grid is the one of the plan
 * «Реализовать» screen. The photo now on the slide and the photos already used by other slides of the carousel are marked.
 */
import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { MaterialPhotoGrid } from "@/components/content/material-photo-grid";
import type { MaterialPhoto } from "@/lib/pool/business-photos";

type Data = { photos: MaterialPhoto[]; slides: (string | null)[] };

export function SlidePhotoPicker({ postId, slideIndex, aspect, busy, onClose, onApply, onPreview, title }: {
  postId: string; slideIndex: number; aspect: string; busy: boolean;
  /** the dialog title (a story frame says «кадр»); default «Фото для слайда N» */
  title?: string;
  onClose: () => void;
  /** «Поставить»: the caller saves it for this slide only */
  onApply: (assetId: string, photo: MaterialPhoto) => void | Promise<void>;
  /** the photo to show on the slide while choosing (null = the slide as it was) */
  onPreview: (src: string | null) => void;
}) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<MaterialPhoto | null>(null);
  useEffect(() => {
    let live = true;
    api<Data>(`/api/content/carousel/${postId}/photos`).then((d) => { if (live) setData(d); }).catch((e) => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
  }, [postId]);
  useEffect(() => () => onPreview(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const here = data?.slides[slideIndex] ?? null;
  const elsewhere = useMemo(() => new Set((data?.slides ?? []).filter((x, i): x is string => Boolean(x) && i !== slideIndex)), [data, slideIndex]);
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (data?.photos ?? []).filter((p) => !k || `${p.name ?? ""} ${p.description ?? ""}`.toLowerCase().includes(k));
  }, [data, q]);
  const pick = (p: MaterialPhoto) => { setSel(p); onPreview(p.src); };
  const cancel = () => { onPreview(null); onClose(); };
  return (
    <Dialog open onClose={cancel} size="lg" title={title ?? t("content.slidePhoto.title", { n: slideIndex + 1 })} persistent={busy}
      footer={<>
        <button type="button" className="btn-ghost min-h-[44px]" onClick={cancel} disabled={busy} data-testid="slide-photo-cancel">{t("content.slidePhoto.cancel")}</button>
        <button type="button" className="btn-primary min-h-[44px]" disabled={!sel || busy || sel.assetId === here} onClick={() => sel && void onApply(sel.assetId, sel)} data-testid="slide-photo-apply">{busy ? t("content.slidePhoto.applying") : t("content.slidePhoto.apply")}</button>
      </>}>
      <div className="space-y-3" data-testid="slide-photo-picker">
        <div className="flex items-center gap-3">
          <div className="w-16 shrink-0 overflow-hidden rounded-lg bg-stone-2" style={{ aspectRatio: aspect }} aria-hidden>
            {sel && /* eslint-disable-next-line @next/next/no-img-element */ <img src={sel.src} alt="" className="h-full w-full object-cover" />}
          </div>
          <input type="search" className="input min-w-0 flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("content.slidePhoto.search")} aria-label={t("content.slidePhoto.search")} data-testid="slide-photo-search" />
        </div>
        <p className="text-xs text-muted" aria-live="polite">{sel ? t("content.slidePhoto.previewing") : t("content.slidePhoto.hint")}</p>
        {error ? <p role="alert" className="text-sm text-bad">{error}</p>
          : !data ? <p className="text-sm text-muted" role="status">{t("content.slidePhoto.loading")}</p>
          : data.photos.length === 0 ? <p className="text-sm text-muted">{t("content.realise.noPhotos")}</p>
          : shown.length === 0 ? <p className="text-sm text-muted">{t("content.slidePhoto.nothing")}</p>
          : <MaterialPhotoGrid photos={shown} testid="slide-photo" gridClass="grid grid-cols-3 gap-2 sm:grid-cols-4" showMonths
              picked={(p) => sel?.assetId === p.assetId || (!sel && p.assetId === here)} onPick={pick}
              badge={(p) => (p.assetId === here ? "✓" : null)}
              mark={(p) => (p.assetId === here ? t("content.slidePhoto.onSlide") : elsewhere.has(p.assetId) ? t("content.slidePhoto.inCarousel") : null)} />}
      </div>
    </Dialog>
  );
}
