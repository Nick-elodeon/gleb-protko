"use client";
/** SA carousel-format-pill.tsx: the «Формат» pill of the carousel composer — Лента 4:5 (default), Квадрат 1:1, Stories 9:16. */
import clsx from "clsx";
import { t } from "@/i18n";
import { formatLabel } from "./labels";
import { FORMAT_IDS, formatSize, type CanvasFormat } from "@/lib/content/carousel/format";
import { rovingIndex } from "./design-gallery";

export const formatName = (f: CanvasFormat) => formatLabel(f);

export function FormatPill({ value, onChange, disabled }: { value: CanvasFormat; onChange: (f: CanvasFormat) => void; disabled?: boolean }) {
  return (
    <div>
      <span className="label" id="cfmt-label">{t("content.cfmt.label")}</span>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby="cfmt-label" data-testid="format-pill">
        {FORMAT_IDS.map((f, i) => (
          <button key={f} type="button" role="radio" aria-checked={value === f} tabIndex={value === f ? 0 : -1} disabled={disabled}
            onClick={() => onChange(f)}
            onKeyDown={(e) => { const n = rovingIndex(e.key, i, FORMAT_IDS.length); if (n !== null) { e.preventDefault(); onChange(FORMAT_IDS[n]!); (e.currentTarget.parentElement?.children[n] as HTMLElement | undefined)?.focus(); } }}
            className={clsx("chip inline-flex items-center gap-2 border px-2.5 py-1.5", value === f ? "border-primary bg-primary text-white" : "border-line bg-white")}>
            <span aria-hidden className={clsx("inline-block rounded-[3px] border-2", value === f ? "border-white" : "border-ink-3")} style={{ width: 12, height: f === "1:1" ? 12 : f === "4:5" ? 15 : 21 }} />
            {formatName(f)}<span className={clsx("text-xs", value === f ? "text-white/80" : "text-muted")}>{formatSize(f)}</span>
          </button>
        ))}
      </div>
      {value === "9:16" && <p className="mt-1 text-xs text-muted" data-testid="format-story-note">{t("content.cfmt.storyNote")}</p>}
    </div>
  );
}
