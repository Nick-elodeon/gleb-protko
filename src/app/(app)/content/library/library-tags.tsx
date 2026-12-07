"use client";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { Icon } from "@/components/ui";
import { bizName, type Tag } from "./library-types";

/** «Управлять тегами» (SA ManageTags): список тегов с числом постов, переименование на месте (Enter/Сохранить, Esc — отмена), удаление через подтверждение родителя, создание нового. */
export function ManageTags({ tags, businesses, defaultBusiness, busy, onRename, onDelete, onCreate }: {
  tags: Tag[]; businesses: string[]; defaultBusiness?: string; busy: boolean;
  onRename: (id: string, name: string) => Promise<boolean>; onDelete: (tag: Tag) => void; onCreate: (business: string, name: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [draft, setDraft] = useState("");
  const [name, setName] = useState("");
  const [biz, setBiz] = useState(defaultBusiness && businesses.includes(defaultBusiness) ? defaultBusiness : businesses[0] ?? "polar");
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); setEditing(undefined); trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) { setOpen(false); setEditing(undefined); } };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  const save = async (id: string) => { if (!draft.trim() || busy) return; if (await onRename(id, draft)) setEditing(undefined); };
  return (
    <div className="relative" ref={root} onKeyDown={(e) => { if (e.key === "Escape" && open && !e.defaultPrevented) { e.preventDefault(); if (editing) setEditing(undefined); else close(); } }}>
      <button ref={trigger} type="button" className="btn-quiet gap-1.5" aria-expanded={open} aria-haspopup="dialog" onClick={() => { setOpen((v) => !v); setEditing(undefined); }}>
        <Icon name="pencil" className="h-4 w-4" />{t("content.libraryView.upravlyatTegami")}
      </button>
      {open && (
        <div role="dialog" aria-label={t("content.libraryView.upravleniyeTegami")} className="absolute left-0 top-full z-menu mt-1 w-[min(92vw,360px)] space-y-2 rounded-xl border border-line bg-white p-3 text-sm shadow-pop">
          {tags.length === 0 ? <p className="text-muted">{t("content.libraryView.tegovNet")}</p> : (
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {tags.map((tag) => (
                <li key={tag.id} className="flex items-center gap-1.5">
                  {editing === tag.id ? (
                    <form className="flex w-full items-center gap-1" onSubmit={(e) => { e.preventDefault(); void save(tag.id); }}>
                      <label className="sr-only" htmlFor={`rename-${tag.id}`}>{t("content.libraryView.novoeNazvanieTega")}</label>
                      <input id={`rename-${tag.id}`} name="rename-tag" autoComplete="off" autoFocus maxLength={40} className="input min-w-0 flex-1 py-1" value={draft} onChange={(e) => setDraft(e.target.value)} />
                      <button type="submit" className="btn-primary px-2.5" disabled={busy || !draft.trim()}>{t("content.libraryView.sohranit")}</button>
                      <button type="button" className="btn-quiet px-2" aria-label={t("content.libraryView.otmena")} title={t("content.libraryView.otmena")} onClick={() => setEditing(undefined)}><Icon name="x" className="h-4 w-4" /></button>
                    </form>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate" translate="no">{tag.name} <span className="text-muted">· {bizName(tag.business)} · {tag.n}</span></span>
                      <button type="button" className="btn-quiet px-2" aria-label={`${t("content.libraryView.pereimenovatTeg")}: ${tag.name}`} title={t("content.libraryView.pereimenovatTeg")} disabled={busy} onClick={() => { setEditing(tag.id); setDraft(tag.name); }}><Icon name="pencil" className="h-4 w-4" /></button>
                      <button type="button" className="btn-quiet px-2 text-bad-text" aria-label={`${t("content.libraryView.udalitTeg")}: ${tag.name}`} title={t("content.libraryView.udalitTeg")} disabled={busy} onClick={() => onDelete(tag)}><Icon name="trash" className="h-4 w-4" /></button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <form className="flex items-center gap-1 border-t border-line pt-2" onSubmit={async (e) => { e.preventDefault(); if (name.trim() && !busy && await onCreate(biz, name)) setName(""); }}>
            {businesses.length > 1 && <select className="input w-auto py-1" value={biz} onChange={(e) => setBiz(e.target.value)} aria-label={t("content.libraryView.biznes")}>{businesses.map((b) => <option key={b} value={b}>{bizName(b)}</option>)}</select>}
            <label className="sr-only" htmlFor="library-new-tag">{t("content.libraryView.novyyTeg")}</label>
            <input id="library-new-tag" name="library-new-tag" autoComplete="off" maxLength={40} className="input min-w-0 flex-1 py-1" placeholder={t("content.libraryView.novyyTeg")} value={name} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn-primary px-2.5" disabled={busy || !name.trim()}>{t("content.libraryView.dobavit")}</button>
          </form>
          <div className="text-right"><button type="button" className="btn-quiet" onClick={close}>{t("content.libraryView.zakryt")}</button></div>
        </div>
      )}
    </div>
  );
}
