"use client";
import { useEffect, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { Icon } from "@/components/ui";
import { bizName, type Tag } from "./library-types";

/**
 * Закреплённая панель действий режима «Выбрать» (SA LibraryBulkBar): «Выбрано: N», «Выбрать все видимые», «Скопировать запросы»,
 * «Удалить выбранные», «Снять выбор», теги (добавить/снять/создать и добавить), плюс избранное панели. Всегда на экране у нижнего края,
 * над нижним меню на телефоне; Esc снимает выбор; под страницей оставлено место, чтобы панель не закрывала последний ряд.
 */
export function LibraryBulkBar({ count, visibleCount, deletableCount, busy, result, tags, showBusiness, onSelectAll, onClear, onCopy, onDelete, onFavorite, onTag, onCreateTag }: {
  count: number; visibleCount: number; deletableCount: number; busy: boolean; result: string; tags: Tag[]; showBusiness: boolean;
  onSelectAll: () => void; onClear: () => void; onCopy: () => void; onDelete: () => void; onFavorite: (on: boolean) => void;
  onTag: (tagId: string, mode: "add" | "remove") => void; onCreateTag: (name: string) => void;
}) {
  const [tagId, setTagId] = useState("");
  const [name, setName] = useState("");
  const [tagsOpen, setTagsOpen] = useState(false);
  const selected = tags.some((x) => x.id === tagId) ? tagId : "";
  const off = busy || !count;
  useEffect(() => {
    const prev = document.body.style.paddingBottom;
    document.body.style.paddingBottom = count ? "168px" : "88px";
    return () => { document.body.style.paddingBottom = prev; };
  }, [count]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as HTMLElement)?.closest?.("input,textarea,select,[role=dialog]")) onClear(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClear]);
  const label = t("content.libraryView.vybrano", { n: count });
  return (
    <div className="fixed left-1/2 z-fab w-[min(calc(100vw-24px),860px)] -translate-x-1/2 bottom-[calc(80px+env(safe-area-inset-bottom))] sm:bottom-6 lg:ml-[116px]" data-testid="library-bulkbar">
      {result && <p role="status" className="mb-1 rounded-xl border border-line bg-white/95 px-3 py-1.5 text-sm shadow-pop backdrop-blur">{result}</p>}
      <div role="toolbar" aria-label={label} className="flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-white/95 px-3 py-2 text-sm shadow-pop backdrop-blur">
        <strong aria-live="polite" className="flex h-7 min-w-7 items-center justify-center rounded-full bg-primary px-2 text-xs font-bold text-white">{count}</strong>
        <span className="font-semibold">{label}</span>
        <button type="button" className="btn-quiet" disabled={busy || !visibleCount} onClick={onSelectAll}>{t("content.libraryView.vybratVse")}</button>
        {count > 0 && (<>
        <button type="button" className="btn-quiet gap-1" disabled={off} onClick={onCopy}><Icon name="copy" className="h-4 w-4" />{t("content.libraryView.skopirovatZaprosy")}</button>
        <button type="button" className="btn-quiet" disabled={off} onClick={() => onFavorite(true)}>{t("content.libraryView.vIzbrannoe")}</button>
        <button type="button" className="btn-quiet" disabled={off} onClick={() => onFavorite(false)}>{t("content.libraryView.ubratIzIzbrannogo")}</button>
        <button type="button" className="btn-danger gap-1 px-3" disabled={busy || !deletableCount} onClick={onDelete}><Icon name="trash" className="h-4 w-4" />{busy ? t("content.libraryView.udalyaem") : t("content.libraryView.udalitVybrannye")}</button>
        <button type="button" className="btn-quiet" disabled={off} onClick={onClear}>{t("content.libraryView.snyatVybor")}</button>
        <button type="button" className="btn-quiet sm:hidden" aria-expanded={tagsOpen} onClick={() => setTagsOpen((v) => !v)}>{t("content.libraryView.tegi")}</button>
        <div className={clsx("w-full flex-wrap items-center gap-2 border-t border-line pt-2 sm:flex", tagsOpen ? "flex" : "hidden")}>
          <label className="flex items-center gap-1.5 text-muted"><span>{t("content.libraryView.teg")}</span>
            <select className="input w-auto py-1" name="bulk-tag" value={selected} onChange={(e) => setTagId(e.target.value)} aria-label={t("content.libraryView.teg")}>
              <option value="">{t("content.libraryView.vyberiteTeg")}</option>
              {tags.map((x) => <option key={x.id} value={x.id}>{x.name}{showBusiness ? ` · ${bizName(x.business)}` : ""}</option>)}
            </select>
          </label>
          <button type="button" className="btn-ghost px-3" disabled={off || !selected} onClick={() => onTag(selected, "add")}>{t("content.libraryView.dobavitTeg")}</button>
          <button type="button" className="btn-ghost px-3" disabled={off || !selected} onClick={() => onTag(selected, "remove")}>{t("content.libraryView.snyatTeg")}</button>
          <form className="flex items-center gap-1" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !off) { onCreateTag(name); setName(""); } }}>
            <label className="sr-only" htmlFor="bulk-new-tag">{t("content.libraryView.novyyTeg")}</label>
            <input id="bulk-new-tag" name="bulk-new-tag" autoComplete="off" maxLength={40} className="input w-36 py-1" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("content.libraryView.novyyTeg")} />
            <button type="submit" className="btn-ghost px-3" disabled={off || !name.trim()}>{t("content.libraryView.sozdatIDobavit")}</button>
          </form>
        </div>
        </>)}
      </div>
    </div>
  );
}
