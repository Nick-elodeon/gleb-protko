"use client";
import type { RefObject } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { Icon } from "@/components/ui";
import type { Layout, LibrarySort } from "./library-types";

/** Одна строка фильтров, как в SA: поиск (`/` фокус, Esc очищает), сортировка, вид «Плитки / Список», «Выбрать»; под ней — статусы со счётчиками. */
export function LibraryToolbar({ query, onQuery, sort, onSort, layout, onLayout, canSelect, selecting, onToggleSelect, searchRef, format, onFormat, formats, status, children }: {
  query: string; onQuery: (v: string) => void; sort: LibrarySort; onSort: (v: LibrarySort) => void; layout: Layout; onLayout: (v: Layout) => void;
  canSelect: boolean; selecting: boolean; onToggleSelect: () => void; searchRef: RefObject<HTMLInputElement | null>;
  format: string; onFormat: (v: string) => void; formats: { value: string; label: string }[]; status: React.ReactNode; children?: React.ReactNode;
}) {
  return (
    <div className="space-y-2" data-testid="library-toolbar">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={searchRef} className="input max-w-xs" type="search" name="library-search" placeholder={t("content.libraryView.poiskPlaceholder")} value={query} aria-label={t("content.libraryView.poisk")}
          onChange={(e) => onQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); onQuery(""); } }} />
        <label className="flex items-center gap-1.5 text-sm text-muted">
          <span>{t("content.libraryView.sortirovka")}</span>
          <select className="input w-auto" name="library-sort" value={sort} onChange={(e) => onSort(e.target.value as LibrarySort)} aria-label={t("content.libraryView.sortirovka")}>
            <option value="new">{t("content.libraryView.sortNew")}</option>
            <option value="old">{t("content.libraryView.sortOld")}</option>
            <option value="attention">{t("content.libraryView.sortAttention")}</option>
            <option value="date">{t("content.libraryView.sortDate")}</option>
          </select>
        </label>
        <select className="input w-auto" value={format} onChange={(e) => onFormat(e.target.value)} aria-label={t("content.libraryView.format")}>
          <option value="">{t("content.libraryView.lyuboyFormat")}</option>
          {formats.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
        <div className="inline-flex overflow-hidden rounded-[10px] border border-line" role="group" aria-label={t("content.libraryView.vid")}>
          {(["grid", "list"] as const).map((l) => (
            <button key={l} type="button" aria-pressed={layout === l} aria-label={l === "grid" ? t("content.libraryView.plitki") : t("content.libraryView.spisok")} title={l === "grid" ? t("content.libraryView.plitki") : t("content.libraryView.spisok")}
              onClick={() => onLayout(l)} className={clsx("flex min-h-[40px] w-10 items-center justify-center", layout === l ? "bg-ink text-white" : "bg-white text-muted hover:bg-stone-2")}>
              <Icon name={l === "grid" ? "grid" : "list"} className="h-4 w-4" />
            </button>
          ))}
        </div>
        {canSelect && <button type="button" className={clsx("btn-ghost px-3", selecting && "border-primary text-primary")} aria-pressed={selecting} onClick={onToggleSelect}>{selecting ? t("content.libraryView.zakonchitVybor") : t("content.libraryView.vybrat")}</button>}
        {children}
      </div>
      {status}
      <p className="hidden text-xs text-muted sm:block">{t("content.libraryView.nazhmiteDlyaPoiska")}</p>
    </div>
  );
}
