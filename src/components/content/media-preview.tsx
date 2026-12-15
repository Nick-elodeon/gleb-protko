"use client";
/**
 * Owner 15.12: «хотелось бы нажать на видео и просмотреть что я выбираю». The ONE preview of a material in every picker of «Монтаж»
 * («Новый ролик» → «Из Материалов», «Реализовать», «Ремикс», the editor's «Свой материал»):
 *   - a tap on the THUMBNAIL opens it (the selection mark next to it is a separate button and never opens it);
 *   - a large player (video: muted autoplay, a sound toggle, the thumbnail as poster; photo: large), the name, length, date, size,
 *     the frame (vertical / horizontal, from the file itself) and the speech the server already recognised;
 *   - ONE primary button «Выбрать» / «Убрать из выбора» (the caller's selection — the grid shows the same state), ← → (buttons and keys)
 *     through the same filtered list, Esc closes;
 *   - on a desktop a hovered video thumbnail plays a short muted preview in place (never with «reduce motion», never on touch: a tap opens
 *     the preview). Grid tiles load only the small poster; the file itself only on hover / in the preview (`preload="metadata"`).
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui";
import { fmtDateTime } from "@/components/ui/datetime";

export type PreviewItem = {
  /** the caller's id of the item (material id, asset id) */
  key: string;
  kind: "video" | "photo";
  name: string;
  /** the small poster (`/api/pool/…/thumb`) */
  poster?: string | null;
  /** what the player opens: a video's file (`/api/pool/…/original`), a photo's large preview (`/api/pool/…/preview`) */
  src: string;
  /** material id (or asset id) for its size and recognised speech (`/api/pool/items/[id]/info`); absent = nothing more is asked */
  infoId?: string | null;
  durationSec?: number | null;
  bytes?: number | null;
  createdAt?: string | null;
  description?: string | null;
  /** its stored file is lost: only the poster is shown */
  lost?: boolean;
};

export const HOVER_DELAY_MS = 350;

/** m:ss of a length; «—» when unknown. Pure. */
export function lengthText(s: number | null | undefined): string {
  if (!s) return "—";
  const n = Math.max(1, Math.round(s));
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`;
}
const sizeOf = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace(".", ",")} ${t("montage.start.wp1.gb")}` : `${Math.max(1, Math.round(b / 1024 ** 2))} ${t("montage.autoRun.mb")}`);

/** The next index of the preview: ← / → through the list, no wrap (the ends stop). Pure. */
export function stepPreview(at: number, dir: -1 | 1, total: number): number {
  return Math.min(Math.max(at + dir, 0), Math.max(total - 1, 0));
}

/** What a key does in the open preview: ← / → move, anything else (typing in a field, seeking a focused player, a shortcut) nothing. Pure. */
export function previewKeyAction(key: string, target: { tagName?: string; isContentEditable?: boolean } | null, mods: { alt?: boolean; ctrl?: boolean; meta?: boolean } = {}): -1 | 1 | null {
  if (mods.alt || mods.ctrl || mods.meta) return null;
  const tag = (target?.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "VIDEO" || target?.isContentEditable) return null;
  return key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : null;
}

/** «вертикальное · 1080×1920». Pure. */
export function frameText(w: number | null | undefined, h: number | null | undefined): string | null {
  if (!w || !h) return null;
  const r = w / h;
  const shape = r < 0.9 ? t("montage.preview.vertical") : r > 1.1 ? t("montage.preview.horizontal") : t("montage.preview.square");
  return `${shape} · ${w}×${h}`;
}

/** Hover playback is for a mouse on a desktop and never with «reduce motion». */
function hoverPlayAllowed(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A thumbnail: the small poster; a video plays muted in place while a mouse rests on it (after `HOVER_DELAY_MS`, so a pass over the grid
 * loads nothing) and carries its length. Put it inside the caller's «open the preview» button.
 */
export function MediaThumb({ poster, video, durationSec, className, badge = true }: {
  poster?: string | null; video?: string | null; durationSec?: number | null; className?: string;
  /** the length badge on a video (off where the row already says it) */ badge?: boolean;
}) {
  const [live, setLive] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; setLive(false); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const enter = (e: ReactPointerEvent) => {
    if (!video || e.pointerType !== "mouse" || !hoverPlayAllowed()) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setLive(true), HOVER_DELAY_MS);
  };
  return (
    <span className={clsx("relative block overflow-hidden bg-stone", className)} onPointerEnter={enter} onPointerLeave={stop} data-testid="media-thumb">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {poster ? <img src={poster} alt="" loading="lazy" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
        : <span className="flex h-full w-full items-center justify-center"><Icon name={video ? "reel" : "image"} className="h-4 w-4 text-muted" /></span>}
      {live && video && <video src={video} muted autoPlay loop playsInline preload="metadata" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full object-cover" data-testid="media-thumb-live" />}
      {video && badge && (
        <span className="pointer-events-none absolute bottom-0.5 right-0.5 inline-flex items-center gap-0.5 rounded bg-ink/75 px-1 text-micro font-semibold tabular-nums text-white" data-testid="media-thumb-duration">
          <svg viewBox="0 0 10 10" className="h-2 w-2" aria-hidden><path d="M2 1.5v7l6-3.5z" fill="currentColor" /></svg>{durationSec ? lengthText(durationSec) : ""}
        </span>
      )}
    </span>
  );
}

type Info = { width: number | null; height: number | null; durationSec: number | null; bytes: number | null; speech: { text: string; language: string | null } | null; noSound?: boolean };
const infoCache = new Map<string, Promise<Info | null>>();
function loadInfo(id: string): Promise<Info | null> {
  let p = infoCache.get(id);
  if (!p) {
    p = fetch(`/api/pool/items/${id}/info`).then((r) => (r.ok ? r.json() : null)).then((j: { info?: Info } | null) => j?.info ?? null).catch(() => null);
    infoCache.set(id, p);
    void p.then((v) => { if (!v) infoCache.delete(id); });
  }
  return p;
}
function useInfo(id: string | null | undefined): { info: Info | null; loading: boolean } {
  const [state, setState] = useState<{ id: string | null; info: Info | null }>({ id: null, info: null });
  useEffect(() => {
    if (!id) return;
    let live = true;
    void loadInfo(id).then((info) => { if (live) setState({ id, info }); });
    return () => { live = false; };
  }, [id]);
  return { info: state.id === id ? state.info : null, loading: !!id && state.id !== id };
}

export type PreviewFooterProps = {
  at: number; total: number; picked: boolean;
  /** the item's number in an ordered pick (1-based); null = not picked / the order does not matter */
  order?: number | null;
  /** why this item cannot be picked now (the pick is full, the file is lost); only an unpicked item is blocked */
  blocked?: string | null;
  pickedCount?: number;
  pickLabel?: string; unpickLabel?: string;
  onAt: (i: number) => void; onToggle: () => void;
};

/** ← n из N → · «Выбрано: k» · the ONE primary button. No hooks: the pickers' tests call it directly. */
export function PreviewFooter({ at, total, picked, order, blocked, pickedCount, pickLabel, unpickLabel, onAt, onToggle }: PreviewFooterProps) {
  const stopped = !picked && !!blocked;
  return (
    <div className="flex w-full flex-wrap items-center gap-2" data-testid="preview-footer">
      <div className="flex items-center gap-1" role="group" aria-label={t("montage.preview.nav")}>
        <button type="button" className="btn-ghost min-h-[44px] min-w-[44px] !px-2" disabled={at <= 0} onClick={() => onAt(stepPreview(at, -1, total))} aria-label={t("montage.preview.prev")} data-testid="preview-prev">
          <Icon name="back" className="h-4 w-4" />
        </button>
        <span className="min-w-[4.5rem] text-center text-sm tabular-nums text-muted" data-testid="preview-pos">{t("montage.preview.pos", { i: at + 1, n: total })}</span>
        <button type="button" className="btn-ghost min-h-[44px] min-w-[44px] !px-2" disabled={at >= total - 1} onClick={() => onAt(stepPreview(at, 1, total))} aria-label={t("montage.preview.next")} data-testid="preview-next">
          <Icon name="chevron" className="h-4 w-4" />
        </button>
      </div>
      <span className="flex-1" />
      {pickedCount != null && <span className="text-sm text-muted" data-testid="preview-count">{t("montage.preview.pickedCount", { n: pickedCount })}</span>}
      {stopped && <span className="w-full text-right text-xs text-warn-text sm:w-auto" data-testid="preview-blocked">{blocked}</span>}
      <button type="button" aria-pressed={picked} disabled={stopped} onClick={onToggle} data-testid="preview-pick"
        className={clsx("min-h-[44px] px-5", picked ? "btn-ghost" : "btn-primary")}>
        {picked ? (unpickLabel ?? t("montage.preview.unpick")) : (pickLabel ?? t("montage.preview.pick"))}
        {picked && order ? <span className="ml-1 text-muted">· {t("montage.preview.orderShort", { n: order })}</span> : null}
      </button>
    </div>
  );
}

export type MediaPreviewProps = {
  items: readonly PreviewItem[];
  /** the open item's index in `items`; null = closed */
  at: number | null;
  onAt: (i: number | null) => void;
  picked: (it: PreviewItem) => boolean;
  order?: (it: PreviewItem) => number | null;
  blocked?: (it: PreviewItem) => string | null;
  onToggle: (it: PreviewItem) => void;
  pickedCount?: number;
  pickLabel?: string; unpickLabel?: string;
};

export function MediaPreview({ items, at, onAt, picked, order, blocked, onToggle, pickedCount, pickLabel, unpickLabel }: MediaPreviewProps) {
  const it = at == null ? null : items[at] ?? null;
  const [muted, setMuted] = useState(true);
  const [failed, setFailed] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const { info, loading } = useInfo(it?.infoId ?? null);
  const key = it?.key ?? null;
  useEffect(() => { setFailed(false); setDims(null); }, [key]);
  // ← → through the list (not while typing or while the player itself has the focus: there the keys seek)
  const atRef = useRef(at);
  atRef.current = at;
  useEffect(() => {
    if (key == null) return;
    const onKey = (e: KeyboardEvent) => {
      const dir = previewKeyAction(e.key, e.target as HTMLElement | null, { alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey });
      const cur = atRef.current;
      if (dir == null || cur == null) return;
      // the preview owns ← → while it is open (the editor under it must not seek at the ends of the list either)
      e.preventDefault();
      const next = stepPreview(cur, dir, items.length);
      if (next !== cur) onAt(next);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [key, items.length, onAt]);
  if (!it || at == null) return null;
  const isVideo = it.kind === "video" && !it.lost;
  const isPicked = picked(it);
  const w = dims?.w ?? info?.width ?? null, h = dims?.h ?? info?.height ?? null;
  const frame = frameText(w, h);
  const duration = it.durationSec ?? info?.durationSec ?? null;
  const bytes = it.bytes ?? info?.bytes ?? null;
  const no = isPicked ? order?.(it) ?? null : null;
  const autoplay = !reducedMotion();
  return (
    <Dialog open onClose={() => onAt(null)} title={it.name} size="lg" className="sm:max-w-3xl"
      footer={<PreviewFooter at={at} total={items.length} picked={isPicked} order={no} blocked={blocked?.(it) ?? null} pickedCount={pickedCount}
        pickLabel={pickLabel} unpickLabel={unpickLabel} onAt={(i) => onAt(i)} onToggle={() => onToggle(it)} />}>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]" data-testid="media-preview" data-key={it.key}>
        <div className="relative flex items-center justify-center overflow-hidden rounded-xl bg-ink">
          {isVideo ? (
            <>
              <video key={it.key} ref={video} src={it.src} poster={it.poster ?? undefined} controls playsInline muted={muted} autoPlay={autoplay} preload="metadata"
                className="max-h-[60vh] w-full object-contain" aria-label={it.name} data-testid="preview-video"
                onLoadedMetadata={(e) => { const v = e.currentTarget; if (v.videoWidth && v.videoHeight) setDims({ w: v.videoWidth, h: v.videoHeight }); }}
                onVolumeChange={(e) => setMuted(e.currentTarget.muted)} onError={() => setFailed(true)} />
              <button type="button" className="absolute left-2 top-2 inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-white/90 px-3 text-sm font-semibold text-ink shadow"
                aria-pressed={!muted} onClick={() => { const v = video.current; const next = !muted; setMuted(next); if (v) { v.muted = next; if (!next && v.paused) void v.play().catch(() => undefined); } }} data-testid="preview-sound">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M4 9h4l5-4v14l-5-4H4z" />{muted ? <path d="M17 9l4 6M21 9l-4 6" /> : <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />}
                </svg>
                {muted ? t("montage.preview.soundOn") : t("montage.preview.soundOff")}
              </button>
            </>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={it.key} src={it.lost ? it.poster ?? "" : it.src} alt={it.description ?? it.name} className="max-h-[60vh] w-full object-contain" data-testid="preview-photo"
              onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth) setDims({ w: i.naturalWidth, h: i.naturalHeight }); }} onError={() => setFailed(true)} />
          )}
          {failed && <p className="absolute inset-x-2 bottom-2 rounded-lg bg-white/95 p-2 text-xs text-ink" role="status" data-testid="preview-failed">{isVideo ? t("montage.preview.cantPlay") : t("montage.preview.cantShow")}</p>}
        </div>
        <div className="min-w-0 space-y-3 text-sm">
          {no ? <span className="chip bg-primary text-white" data-testid="preview-order">{t("montage.preview.order", { n: no })}</span> : isPicked ? <span className="chip bg-primary text-white">{t("montage.preview.picked")}</span> : null}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {it.kind === "video" && <><dt className="text-muted">{t("montage.preview.duration")}</dt><dd className="tabular-nums" data-testid="preview-duration">{lengthText(duration)}</dd></>}
            {it.createdAt && <><dt className="text-muted">{t("montage.preview.date")}</dt><dd>{fmtDateTime(it.createdAt)}</dd></>}
            {frame && <><dt className="text-muted">{t("montage.preview.frame")}</dt><dd data-testid="preview-frame">{frame}</dd></>}
            {bytes ? <><dt className="text-muted">{t("montage.preview.size")}</dt><dd>{sizeOf(bytes)}</dd></> : null}
          </dl>
          {it.description && !isVideo && <p className="text-muted">{it.description}</p>}
          {isVideo && !it.lost && (
            <section aria-label={t("montage.preview.speech")} data-testid="preview-speech">
              <h3 className="mb-1 font-semibold">{t("montage.preview.speech")}</h3>
              {info?.speech ? <p className="max-h-48 overflow-y-auto whitespace-pre-line rounded-lg bg-stone p-2 leading-snug" lang={info.speech.language ?? undefined} data-testid="preview-speech-text">{info.speech.text}</p>
                : loading ? <p className="text-muted" role="status">{t("montage.preview.loading")}</p>
                  : <p className="text-muted">{info?.noSound ? t("montage.preview.noSound") : t("montage.preview.speechNone")}</p>}
            </section>
          )}
          <p className="hidden text-xs text-muted sm:block">{t("montage.preview.keys")}</p>
        </div>
      </div>
    </Dialog>
  );
}
