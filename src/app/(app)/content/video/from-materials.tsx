"use client";
/**
 * «Из Материалов» — the second SOURCE of the one «Новый ролик» flow (start.tsx), not a separate montage any more (audit 09.12 P0-3:
 * two cards with different logic). Videos sent to the bot (and uploaded ones) of this business, grouped by day, with a search.
 * Owner 15.12 («хотелось бы нажать на видео и просмотреть что я выбираю»): a tap on the thumbnail / name opens the large preview
 * (media-preview.tsx: player, length, date, frame, recognised speech, «Выбрать» / «Убрать из выбора», ← →); «Добавить» on the right is the
 * ONLY thing that adds or removes a video (it never opens the preview, the preview button never adds). A mouse resting on a thumbnail
 * plays it muted in place. Main / b-roll, languages, text and the two buttons live in the flow itself.
 */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { DateSections } from "@/components/ui/date-sections";
import { groupByDay } from "@/lib/ui/date-groups";
import { MediaPreview, MediaThumb, type PreviewItem } from "@/components/content/media-preview";

export type VideoMaterial = { id: string; assetId: string; name: string; bytes: number; durationSec: number | null; business: string | null; createdAt: string;
  /** words already recognised in it (server, asset_speech); absent = unknown */
  speechWords?: number;
  /** its stored file is lost on the server (owner 12.12): «Файл потерян — пришлите заново», cannot be added (only removed if it was) */
  lost?: boolean };

export const sizeText = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace(".", ",")} ${t("montage.start.wp1.gb")}` : `${Math.max(1, Math.round(b / 1024 ** 2))} ${t("montage.autoRun.mb")}`);
export const durText = (s: number | null | undefined) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "—");

/** A material as the preview shows it. Pure. */
export const materialPreviewItem = (m: VideoMaterial): PreviewItem => ({
  key: m.id, kind: "video", name: m.name, poster: `/api/pool/${m.assetId}/thumb`, src: `/api/pool/${m.assetId}/original`, infoId: m.id,
  durationSec: m.durationSec, bytes: m.bytes, createdAt: m.createdAt, ...(m.lost ? { lost: true } : {}),
});

/**
 * One row of the picker: [thumbnail + name → preview] [«Добавить» / «№ 2 · В ролике» → pick]. Two separate buttons side by side (never
 * nested), so a tap meant to look never adds and a tap on the pick never opens the preview. No hooks: the tests call it directly.
 */
export function MaterialRow({ m, on, canAdd, disabled, onPreview, onToggle }: {
  m: VideoMaterial; on: boolean; canAdd: boolean; disabled?: boolean; onPreview: () => void; onToggle: () => void;
}) {
  const lost = !!m.lost;
  return (
    <div className={clsx("flex w-full items-center gap-2 rounded-xl border p-1.5", on ? "border-primary bg-primary/5" : "border-line bg-white", !on && !canAdd && "opacity-60")}
      data-testid="material-option" data-on={on ? "" : undefined} data-lost={lost ? "" : undefined}>
      <button type="button" onClick={onPreview} aria-label={t("montage.preview.open", { name: m.name })} data-testid="material-preview"
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-0.5 text-left hover:bg-stone-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        <MediaThumb poster={`/api/pool/${m.assetId}/thumb`} video={lost ? null : `/api/pool/${m.assetId}/original`} className="h-16 w-12 shrink-0 rounded" />
        <span className="min-w-0 flex-1 text-sm">
          <span className="block truncate font-medium text-ink" translate="no">{m.name}</span>
          {lost ? <span className="block text-xs font-semibold text-bad-text" data-testid="material-lost">{t("montage.lost.badge")}</span>
            : <span className="block text-xs text-muted">{durText(m.durationSec)} · {sizeText(m.bytes)}</span>}
        </span>
      </button>
      {(!lost || on) && (
        <button type="button" aria-pressed={on} disabled={disabled || (!on && !canAdd)} onClick={onToggle} data-testid="material-pick"
          aria-label={on ? t("montage.preview.deselect", { name: m.name }) : t("montage.preview.select", { name: m.name })}
          className={clsx("chip min-h-[44px] shrink-0 border px-3 text-sm font-semibold", on ? "border-primary bg-primary text-white" : "border-line bg-white text-ink hover:border-primary")}>
          {on ? <>✓ {t("montage.start.wp1.matAdded")}</> : <>+ {t("montage.start.wp1.matAdd")}</>}
        </button>
      )}
    </div>
  );
}

export function MaterialPicker({ materials, business, pickedIds, onToggle, full, disabled, onDone }: {
  materials: VideoMaterial[]; business: string; pickedIds: readonly string[]; onToggle: (m: VideoMaterial) => void;
  /** the reel has as many videos as it may: only removing is possible */
  full: boolean; disabled?: boolean;
  /** «Готово» of the sticky bar under the list (closes the picker); absent = no bar (the screen has its own) */
  onDone?: () => void;
}) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState<number | null>(null);
  const usable = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = materials.filter((m) => (!m.business || m.business === business) && (!needle || m.name.toLowerCase().includes(needle)));
    // the preview's ← → go in the order the grid shows (by day)
    return groupByDay(list, (m) => m.createdAt).flatMap((g) => g.items);
  }, [materials, business, q]);
  const previewItems = useMemo(() => usable.map(materialPreviewItem), [usable]);
  const ofBiz = materials.some((m) => !m.business || m.business === business);
  const canAdd = (m: VideoMaterial) => !full && !m.lost;
  const byId = useMemo(() => new Map(usable.map((m) => [m.id, m])), [usable]);
  return (
    <div className="space-y-2" data-testid="material-picker">
      {ofBiz && <input type="search" className="input" value={q} onChange={(e) => { setQ(e.target.value); setAt(null); }} placeholder={t("montage.start.wp1.matSearch")} aria-label={t("montage.start.wp1.matSearch")} data-testid="material-search" />}
      {ofBiz && usable.length > 0 && <p className="text-xs text-muted" data-testid="material-tap-hint">{t("montage.preview.tapHint")}</p>}
      {!ofBiz ? <p className="text-sm text-muted" data-testid="material-empty">{t("montage.start.wp1.matEmpty")}</p>
        : usable.length === 0 ? <p className="text-sm text-muted">{t("montage.start.wp1.matNothing")}</p>
          : (
            <div className="max-h-[55vh] overflow-y-auto pr-1">
              <DateSections items={usable} at={(m) => m.createdAt} keyOf={(m) => m.id} showMonths={false} gridClass="grid gap-2 sm:grid-cols-2"
                render={(m) => {
                  const on = pickedIds.includes(m.id);
                  return <MaterialRow m={m} on={on} canAdd={canAdd(m)} disabled={disabled}
                    onPreview={() => setAt(usable.indexOf(m))} onToggle={() => onToggle(m)} />;
                }} />
            </div>
          )}
      {full && <p className="text-xs text-muted">{t("montage.start.wp1.matFull")}</p>}
      {onDone && pickedIds.length > 0 && (
        <div className="sticky bottom-0 z-10 -mx-1 flex items-center gap-3 rounded-xl border border-line bg-white/95 px-3 py-2 shadow-lg backdrop-blur" data-testid="material-done-bar">
          <span className="min-w-0 flex-1 text-sm font-semibold" role="status">{t("montage.preview.pickedCount", { n: pickedIds.length })}</span>
          <button type="button" className="btn-primary min-h-[44px] px-5" onClick={onDone} data-testid="material-done">{t("montage.preview.done")}</button>
        </div>
      )}
      <MediaPreview items={previewItems} at={at} onAt={setAt} pickedCount={pickedIds.length}
        picked={(it) => pickedIds.includes(it.key)}
        blocked={(it) => { const m = byId.get(it.key); return !m || canAdd(m) ? null : m.lost ? t("montage.lost.badge") : t("montage.start.wp1.matFull"); }}
        onToggle={(it) => { const m = byId.get(it.key); if (m && !disabled) onToggle(m); }} />
    </div>
  );
}
