"use client";
/** Photos of a sketch before an estimate exists («Сделать смету» card, the empty estimate's drop zone): picking, drag-and-drop, thumbnails. */
import { useRef, useState } from "react";
import { useToast } from "@/components/ui/toast";
import { ASSISTANT_MAX_IMAGES } from "@/lib/estimates/assistant-types";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";

export type Picked = { key: string; file: File; preview: string };
export const isImageFile = (f: File) => f.type.startsWith("image/") || /\.hei[cf]$/i.test(f.name);

export function usePickedPhotos() {
  const toast = useToast();
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [over, setOver] = useState(false);
  const add = (files: FileList | File[] | null | undefined) => {
    const given = [...(files ?? [])];
    const all = given.filter(isImageFile);
    if (all.length < given.length) toast.show({ text: t("estuxe.photo.notImage"), tone: "neutral" });
    if (!all.length) return;
    const room = Math.max(0, ASSISTANT_MAX_IMAGES - photos.length);
    if (all.length > room) toast.show({ text: t("estimates.photo.max", { n: ASSISTANT_MAX_IMAGES }), tone: "neutral" });
    setPhotos((x) => [...x, ...all.slice(0, room).map((file) => ({ key: Math.random().toString(36).slice(2), file, preview: URL.createObjectURL(file) }))]);
  };
  const remove = (key: string) => setPhotos((x) => { x.filter((p) => p.key === key).forEach((p) => URL.revokeObjectURL(p.preview)); return x.filter((p) => p.key !== key); });
  const drop = {
    onDragOver: (e: React.DragEvent) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); setOver(true); } },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); },
  };
  return { photos, add, remove, over, drop, full: photos.length >= ASSISTANT_MAX_IMAGES };
}

/** The button: a file picker; a phone offers camera, gallery and files (no `capture`: a photo from WhatsApp or the gallery must be pickable). */
export function PhotoPickButton({ onFiles, disabled, full, label }: { onFiles: (f: FileList | null) => void; disabled?: boolean; full?: boolean; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" accept="image/*,.heic,.heif" multiple className="sr-only" tabIndex={-1} data-photo-input=""
        onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <button type="button" className="btn-ghost min-h-[44px]" disabled={disabled || full} onClick={() => input.current?.click()}>
        <Icon name="camera" className="h-4 w-4" />{label ?? t("estimates.photo.add")}
      </button>
    </>
  );
}

export function PhotoStrip({ photos, onRemove }: { photos: Picked[]; onRemove: (key: string) => void }) {
  if (!photos.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2" data-photo-strip="">
      {photos.map((p, i) => (
        <span key={p.key} className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={p.preview} alt={t("estimates.photo.n", { n: i + 1 })} className="h-16 w-16 rounded-lg border border-line object-cover" />
          <button type="button" aria-label={t("estimates.photo.remove")} onClick={() => onRemove(p.key)} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-ink text-micro text-white">×</button>
        </span>
      ))}
    </div>
  );
}
