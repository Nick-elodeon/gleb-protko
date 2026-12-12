"use client";
/**
 * «Из Материалов» — the second SOURCE of the one «Новый ролик» flow (start.tsx), not a separate montage any more (audit 09.12 P0-3:
 * two cards with different logic). Videos sent to the bot (and uploaded ones) of this business, grouped by day, with a search; a tap adds
 * or removes a video from the new reel. Main / b-roll, languages, text and the two buttons live in the flow itself.
 */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { DateSections } from "@/components/ui/date-sections";

export type VideoMaterial = { id: string; assetId: string; name: string; bytes: number; durationSec: number | null; business: string | null; createdAt: string;
  /** words already recognised in it (server, asset_speech); absent = unknown */
  speechWords?: number;
  /** its stored file is lost on the server (owner 12.12): «Файл потерян — пришлите заново», cannot be added (only removed if it was) */
  lost?: boolean };

export const sizeText = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace(".", ",")} ${t("montage.start.wp1.gb")}` : `${Math.max(1, Math.round(b / 1024 ** 2))} ${t("montage.autoRun.mb")}`);
export const durText = (s: number | null | undefined) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "—");

export function MaterialPicker({ materials, business, pickedIds, onToggle, full, disabled }: {
  materials: VideoMaterial[]; business: string; pickedIds: readonly string[]; onToggle: (m: VideoMaterial) => void;
  /** the reel has as many videos as it may: only removing is possible */
  full: boolean; disabled?: boolean;
}) {
  const [q, setQ] = useState("");
  const usable = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return materials.filter((m) => (!m.business || m.business === business) && (!needle || m.name.toLowerCase().includes(needle)));
  }, [materials, business, q]);
  const ofBiz = materials.some((m) => !m.business || m.business === business);
  return (
    <div className="space-y-2" data-testid="material-picker">
      {ofBiz && <input type="search" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("montage.start.wp1.matSearch")} aria-label={t("montage.start.wp1.matSearch")} data-testid="material-search" />}
      {!ofBiz ? <p className="text-sm text-muted" data-testid="material-empty">{t("montage.start.wp1.matEmpty")}</p>
        : usable.length === 0 ? <p className="text-sm text-muted">{t("montage.start.wp1.matNothing")}</p>
          : (
            <div className="max-h-[55vh] overflow-y-auto pr-1">
              <DateSections items={usable} at={(m) => m.createdAt} keyOf={(m) => m.id} showMonths={false} gridClass="grid gap-2 sm:grid-cols-2"
                render={(m) => {
                  const on = pickedIds.includes(m.id);
                  const lost = !!m.lost;
                  return (
                    <button type="button" aria-pressed={on} disabled={disabled || (!on && (full || lost))} onClick={() => onToggle(m)} data-testid="material-option" data-lost={lost ? "" : undefined}
                      className={clsx("flex w-full items-center gap-3 rounded-xl border p-2 text-left", on ? "border-primary bg-primary/5" : "border-line bg-white hover:bg-stone-2", !on && (full || lost) && "opacity-50")}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/pool/${m.assetId}/thumb`} alt="" className="h-14 w-10 shrink-0 rounded bg-stone object-cover" loading="lazy" />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="block truncate font-medium text-ink" translate="no">{m.name}</span>
                        {lost ? <span className="block text-xs font-semibold text-bad-text" data-testid="material-lost">{t("montage.lost.badge")}</span>
                          : <span className="block text-xs text-muted">{durText(m.durationSec)} · {sizeText(m.bytes)}</span>}
                      </span>
                      {(!lost || on) && <span className={clsx("chip shrink-0", on ? "bg-primary text-white" : "bg-stone text-ink")}>{on ? t("montage.start.wp1.matAdded") : t("montage.start.wp1.matAdd")}</span>}
                    </button>
                  );
                }} />
            </div>
          )}
      {full && <p className="text-xs text-muted">{t("montage.start.wp1.matFull")}</p>}
    </div>
  );
}
