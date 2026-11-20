"use client";
/**
 * «Файлы» (`EntityFiles`, SPEC §2.3, 1B.4): 96 px grid, tag filter, drop anywhere on the card, ⌘V, camera with
 * series shooting and a tag after each shot, background upload with progress, offline queue, Lightbox.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Icon } from "../ui";
import { useToast } from "../ui/toast";
import { api } from "@/lib/api-client";
import { tagPreset, type AttachmentDTO, type TagCount } from "@/lib/activity/types";
import { enqueue, removeQueued, retryQueued, setQueuedTag, useUploads, type UploadItem } from "./upload-queue";
import { Lightbox } from "./lightbox";
import { FilterChip, Thumb, bytes, onActivityChanged, onEntityEvent } from "./shared";
import type { EntityFilesProps } from "./types";

type ListResp = { items: AttachmentDTO[]; total: number; tags: TagCount[]; preset: string[]; canUpload: boolean; target: { label: string; title: string } };

const ACCEPT = "image/*,application/pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,video/mp4,video/quicktime,audio/*,.heic,.heif";
const genitive: Record<string, string> = { Задача: "задаче", Заказ: "заказу", Сделка: "сделке", Клиент: "клиенту", Запись: "записи", КП: "КП", Платёж: "платежу", Пост: "посту" };

// Only the top-most mounted block (e.g. a Sheet over a page) takes drops and pastes.
const stack: string[] = [];

export function EntityFiles({ type, id, tags, preset, checklistItemId, compact, title = "Файлы" }: EntityFilesProps & { compact?: boolean; title?: string | null }) {
  const toast = useToast();
  const [data, setData] = useState<ListResp | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [drag, setDrag] = useState(false);
  const [menu, setMenu] = useState(false);
  const [camera, setCamera] = useState<{ keys: string[]; tag: string | null } | null>(null);
  const uploads = useUploads(type, id);
  const fileRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const token = useMemo(() => `${type}:${id}:${Math.random()}`, [type, id]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const my = ++seq.current;
    try {
      const q = new URLSearchParams();
      if (preset) q.set("preset", preset);
      const d = await api<ListResp>(`/api/entities/${type}/${encodeURIComponent(id)}/attachments?${q}`);
      if (my !== seq.current) return;
      setData(d);
      setErr(null);
    } catch (e) { if (my === seq.current) setErr(e instanceof Error ? e.message : "Не удалось загрузить файлы"); }
  }, [type, id, preset]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => onActivityChanged({ type, id }, () => void load()), [type, id, load]);

  const tagList = useMemo(() => tags?.length ? tags : data?.preset ?? tagPreset(type, preset), [tags, data?.preset, type, preset]);
  const items = useMemo(() => {
    const all = data?.items ?? [];
    const scoped = checklistItemId ? all.filter((a) => a.checklistItemId === checklistItemId) : all;
    return filter ? scoped.filter((a) => a.tag === filter) : scoped;
  }, [data, filter, checklistItemId]);
  const canUpload = data?.canUpload ?? false;
  const pending = uploads.filter((u) => u.status !== "done" && (!checklistItemId || u.checklistItemId === checklistItemId));

  const add = useCallback((files: File[] | FileList, tag: string | null = filter) => {
    const list = Array.from(files).filter((f) => f.size > 0);
    if (!list.length) return [];
    const r = enqueue(type, id, list, { tag, checklistItemId: checklistItemId ?? null });
    for (const x of r) x.done.catch((e: Error) => { if (e.message !== "Отменено") toast.error(e); });
    return r.map((x) => x.key);
  }, [type, id, filter, checklistItemId, toast]);

  // Drop anywhere on the page/sheet and ⌘V of a screenshot (when not typing in a field).
  useEffect(() => {
    if (!canUpload) return;
    stack.push(token);
    const top = () => stack[stack.length - 1] === token;
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => { if (!top() || !hasFiles(e)) return; depth++; setDrag(true); };
    const over = (e: DragEvent) => { if (top() && hasFiles(e)) e.preventDefault(); };
    const leave = () => { if (!top()) return; depth = Math.max(0, depth - 1); if (!depth) setDrag(false); };
    const drop = (e: DragEvent) => {
      if (!top() || !hasFiles(e)) return;
      e.preventDefault(); depth = 0; setDrag(false);
      if (e.dataTransfer?.files.length) add(e.dataTransfer.files);
    };
    const paste = (e: ClipboardEvent) => {
      if (!top()) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) { e.preventDefault(); add(files); }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      const i = stack.indexOf(token); if (i >= 0) stack.splice(i, 1);
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  }, [canUpload, token, add]);

  useEffect(() => onEntityEvent("activity:open-camera", { type, id }, () => camRef.current?.click()), [type, id]);

  function onCamera(files: FileList | null) {
    if (!files?.length) return;
    const keys = add(files, camera?.tag ?? null);
    setCamera((c) => ({ keys: [...(c?.keys ?? []), ...keys], tag: c?.tag ?? null }));
    if (camRef.current) camRef.current.value = "";
  }
  async function tagShot(tag: string | null) {
    setCamera((c) => (c ? { ...c, tag } : c));
    const last = camera?.keys[camera.keys.length - 1];
    if (!last) return;
    const uploaded = setQueuedTag(last, tag);
    if (uploaded) { try { await api(`/api/attachments/${uploaded}`, { method: "PATCH", body: { tag } }); void load(); } catch (e) { toast.error(e); } }
  }

  const label = data ? `${genitive[data.target.label] ?? data.target.label.toLowerCase()} ${data.target.title}` : "";
  const total = checklistItemId ? items.length : data?.total ?? 0;

  return (
    <section aria-label="Файлы" className="min-w-0">
      {title !== null && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="text-[15px] font-semibold text-ink">{title}{total ? <span className="ml-1 font-normal text-muted">({total})</span> : null}</h3>
          {!compact && !checklistItemId && (data?.tags ?? []).some((t) => t.count > 0) && (
            <div className="order-last flex min-w-0 basis-full gap-1 overflow-x-auto pb-1 sm:order-none sm:basis-auto sm:flex-1" role="group" aria-label="Фильтр по тегу">
              <FilterChip on={!filter} onClick={() => setFilter(null)}>Все</FilterChip>
              {(data?.tags ?? []).filter((t) => t.count > 0).map((t) => (
                <FilterChip key={t.tag} on={filter === t.tag} onClick={() => setFilter(filter === t.tag ? null : t.tag)}>{t.tag} {t.count}</FilterChip>
              ))}
            </div>
          )}
          {canUpload && (
            <div className="relative ml-auto">
              <button type="button" className="btn-ghost !min-h-[36px]" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
                <Icon name="plus" className="h-4 w-4" /> Добавить
              </button>
              {menu && (
                <div role="menu" className="absolute right-0 z-menu mt-1 w-48 overflow-hidden rounded-xl border border-line bg-white py-1 text-sm shadow-pop" onMouseLeave={() => setMenu(false)}>
                  <button role="menuitem" type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface" onClick={() => { setMenu(false); camRef.current?.click(); }}>📷 Камера</button>
                  <button role="menuitem" type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface" onClick={() => { setMenu(false); galleryRef.current?.click(); }}>🖼 Галерея</button>
                  <button role="menuitem" type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface" onClick={() => { setMenu(false); fileRef.current?.click(); }}>📄 Файл</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <input ref={fileRef} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
      <input ref={galleryRef} type="file" multiple accept="image/*,video/*" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
      <input ref={camRef} data-testid="camera-input" type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => onCamera(e.target.files)} />

      {err && <p className="text-sm text-bad-text">{err} <button type="button" className="underline" onClick={() => void load()}>Повторить</button></p>}
      {!data && !err && <div className="flex gap-2">{[0, 1, 2].map((i) => <div key={i} className="h-24 w-24 animate-pulse rounded-lg bg-surface-sunken" />)}</div>}

      {data && (
        <div className="flex flex-wrap gap-2" data-testid="files-grid">
          {pending.map((u) => <PendingThumb key={u.key} u={u} />)}
          {items.map((a, i) => <Thumb key={a.id} a={a} onClick={() => setOpen(i)} />)}
          {canUpload && (
            <button type="button" onClick={() => fileRef.current?.click()}
              className="flex h-24 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line text-xs text-muted hover:border-primary hover:text-primary">
              <Icon name="plus" className="h-5 w-5" />
              <span className="px-1 text-center leading-tight">{items.length || pending.length ? "Ещё" : "Перетащите или выберите"}</span>
            </button>
          )}
        </div>
      )}
      {data && !items.length && !pending.length && (
        <p className="mt-2 text-xs text-muted">{canUpload ? "До 25 МБ: фото, PDF, документы; видео до 500 МБ." : "Файлов пока нет."}</p>
      )}

      {open !== null && items[open] && (
        <Lightbox items={items} index={open} onIndex={setOpen} onClose={() => setOpen(null)} tags={tagList} onChanged={() => void load()} readOnly={!canUpload} clientToggle={type === "order" && canUpload} />
      )}

      {drag && typeof document !== "undefined" && createPortal(
        <div className="pointer-events-none fixed inset-0 z-dialog flex items-center justify-center bg-primary/10 p-6">
          <div className="rounded-2xl border-2 border-dashed border-primary bg-white px-8 py-6 text-center text-ink shadow-pop">
            <Icon name="plus" className="mx-auto mb-2 h-6 w-6 text-primary" />
            <p className="text-[15px] font-semibold">Отпустите, чтобы прикрепить к {label || "объекту"}</p>
            <p className="mt-1 text-xs text-muted">до 25 МБ: фото, PDF, документы</p>
          </div>
        </div>, document.body)}

      {camera && typeof document !== "undefined" && createPortal(
        <CameraSheet count={camera.keys.length} tag={camera.tag} tags={tagList} uploads={uploads.filter((u) => camera.keys.includes(u.key))}
          onTag={tagShot} onMore={() => camRef.current?.click()} onDone={() => setCamera(null)} />, document.body)}
    </section>
  );
}

function PendingThumb({ u }: { u: UploadItem }) {
  const text = u.status === "waiting_net" ? "⇡ ждёт сети" : u.status === "error" ? "Ошибка" : u.status === "uploading" ? `${Math.round(u.progress * 100)}%` : u.status === "done" ? "✓" : "В очереди";
  return (
    <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-sunken" title={u.error || u.name} data-status={u.status} data-testid="upload-pending">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {u.preview ? <img src={u.preview} alt="" className="h-full w-full object-cover opacity-60" /> : <span className="flex h-full items-center justify-center px-1 text-center text-[11px] text-muted">{u.name}</span>}
      <span className={clsx("absolute inset-x-0 bottom-0 bg-white/90 px-1 py-0.5 text-center text-[11px] font-medium", u.status === "error" ? "text-bad-text" : u.status === "waiting_net" ? "text-warn-text" : "text-ink")}>{text}</span>
      {u.status === "uploading" && <span className="absolute left-0 top-0 h-1 bg-primary transition-all" style={{ width: `${Math.round(u.progress * 100)}%` }} />}
      {(u.status === "error" || u.status === "waiting_net") && (
        <span className="absolute right-0.5 top-0.5 flex gap-0.5">
          {u.status === "error" && <button type="button" className="rounded bg-white/90 px-1 text-[11px]" onClick={() => retryQueued(u.key)} aria-label="Повторить загрузку">↻</button>}
          <button type="button" className="rounded bg-white/90 px-1 text-[11px]" onClick={() => removeQueued(u.key)} aria-label="Убрать из очереди">✕</button>
        </span>
      )}
    </div>
  );
}

/** After each shot: tag in one tap, «Ещё фото» (series) or «Готово». Uploads continue in the background. */
function CameraSheet({ count, tag, tags, uploads, onTag, onMore, onDone }: { count: number; tag: string | null; tags: string[]; uploads: UploadItem[]; onTag: (t: string | null) => void; onMore: () => void; onDone: () => void }) {
  const last = uploads[uploads.length - 1];
  const waiting = uploads.filter((u) => u.status === "waiting_net").length;
  return (
    <div role="dialog" aria-label="Снимок" className="fixed inset-x-0 bottom-0 z-dialog rounded-t-[18px] border-t border-line bg-white p-4 pb-[max(16px,env(safe-area-inset-bottom))] shadow-sheet lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-96 lg:rounded-[18px] lg:border">
      <div className="flex items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {last?.preview && <img src={last.preview} alt="" className="h-14 w-14 rounded-lg object-cover" />}
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-semibold">Снято: {count}</p>
          <p className="text-xs text-muted" aria-live="polite">
            {waiting ? `⇡ ${waiting} ждут сети — отправятся сами` : uploads.every((u) => u.status === "done") ? "Все загружены" : "Загружается в фоне…"}
          </p>
        </div>
      </div>
      <p className="mb-1.5 mt-3 text-xs text-muted">Тег для снимка</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Тег для снимка">
        {tags.map((t) => (
          <button key={t} type="button" aria-pressed={tag === t} onClick={() => onTag(tag === t ? null : t)}
            className={clsx("min-h-[40px] rounded-lg border px-3 text-sm", tag === t ? "border-primary bg-primary text-white" : "border-line hover:bg-surface")}>{t}</button>
        ))}
      </div>
      <div className="mt-4 flex gap-2">
        <button type="button" className="btn-primary flex-1 justify-center" onClick={onMore}>📷 Ещё фото</button>
        <button type="button" className="btn-ghost flex-1 justify-center" onClick={onDone}>Готово</button>
      </div>
    </div>
  );
}

export { bytes };
