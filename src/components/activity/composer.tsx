"use client";
/**
 * `Composer` + `MentionInput` (SPEC §2.2, 1B.2): `@` — colleagues with access, `#` — orders/tasks/deals/clients,
 * ⌘↵ sends, 📎 file, 📷 camera on the phone, ⌘V of a picture → attachment of the comment. «Внутреннее, клиент не видит».
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import clsx from "clsx";
import { Icon } from "../ui";
import { useToast } from "../ui/toast";
import { api } from "@/lib/api-client";
import { enqueue, removeQueued, useUploads } from "./upload-queue";
import { activityChanged, onEntityEvent } from "./shared";
import type { ComposerProps } from "./types";

type Person = { id: string; name: string; job: string };
type Ref = { type: string; id: string; label: string; title: string };
type Suggest = { kind: "@" | "#"; start: number; q: string; items: (Person | Ref)[]; active: number };

export type MentionValue = { text: string; mentions: { id: string; name: string }[]; refs: Ref[] };
export type MentionInputHandle = { focus: () => void; clear: () => void };

const isPerson = (x: Person | Ref): x is Person => "name" in x;

/** Textarea with `@` / `#` suggestions. Picked items are tracked; on submit only those still present in the text count. */
export const MentionInput = forwardRef<MentionInputHandle, {
  type: string; id: string; value: MentionValue; onChange: (v: MentionValue) => void; onSubmit: () => void;
  onPasteFiles?: (files: File[]) => void; placeholder?: string; autoFocus?: boolean; disabled?: boolean; onEscape?: () => void;
}>(function MentionInput({ type, id, value, onChange, onSubmit, onPasteFiles, placeholder, autoFocus, disabled, onEscape }, ref) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const [sug, setSug] = useState<Suggest | null>(null);
  const reqSeq = useRef(0);
  useImperativeHandle(ref, () => ({ focus: () => ta.current?.focus(), clear: () => setSug(null) }), []);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [value.text]);

  const lookup = useCallback(async (kind: "@" | "#", q: string, start: number) => {
    const seq = ++reqSeq.current;
    try {
      const url = kind === "@"
        ? `/api/entities/${type}/${encodeURIComponent(id)}/mentionable?q=${encodeURIComponent(q)}`
        : `/api/entities/search?q=${encodeURIComponent(q)}`;
      const r = await api<{ items: (Person | Ref)[] }>(url);
      if (seq === reqSeq.current) setSug({ kind, q, start, items: r.items, active: 0 });
    } catch { if (seq === reqSeq.current) setSug(null); }
  }, [type, id]);

  function detect(text: string, caret: number) {
    const before = text.slice(0, caret);
    const m = /(^|[\s(])([@#])([^\s@#]{0,30})$/u.exec(before);
    if (!m) { setSug(null); return; }
    const start = caret - m[3].length - 1;
    void lookup(m[2] as "@" | "#", m[3], start);
  }

  function pick(item: Person | Ref) {
    if (!sug) return;
    if (isPerson(item) && item.job === "no_access") return;
    const caret = ta.current?.selectionStart ?? value.text.length;
    const token = isPerson(item) ? `@${item.name}` : `#${item.title}`;
    const text = `${value.text.slice(0, sug.start)}${token} ${value.text.slice(caret)}`;
    const next: MentionValue = {
      text,
      mentions: isPerson(item) && !value.mentions.some((m) => m.id === item.id) ? [...value.mentions, { id: item.id, name: item.name }] : value.mentions,
      refs: !isPerson(item) && !value.refs.some((r) => r.type === item.type && r.id === item.id) ? [...value.refs, item] : value.refs,
    };
    onChange(next);
    setSug(null);
    const pos = sug.start + token.length + 1;
    requestAnimationFrame(() => { ta.current?.focus(); ta.current?.setSelectionRange(pos, pos); });
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (sug && sug.items.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSug({ ...sug, active: (sug.active + 1) % sug.items.length }); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setSug({ ...sug, active: (sug.active - 1 + sug.items.length) % sug.items.length }); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(sug.items[sug.active]); return; }
    }
    if (e.key === "Escape") { if (sug) { e.preventDefault(); e.stopPropagation(); setSug(null); } else onEscape?.(); return; }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSubmit(); }
  }

  return (
    <div className="relative min-w-0 flex-1">
      <textarea ref={ta} rows={1} value={value.text} disabled={disabled} autoFocus={autoFocus}
        aria-label={placeholder ?? "Комментарий"} placeholder={placeholder ?? "Комментарий… @ упомянуть, # связать"}
        aria-autocomplete="list" aria-expanded={Boolean(sug?.items.length)} aria-controls={sug ? "mention-list" : undefined}
        className="block max-h-60 min-h-[40px] w-full resize-none bg-transparent px-1 py-2 text-sm text-ink placeholder:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        onChange={(e) => { onChange({ ...value, text: e.target.value }); detect(e.target.value, e.target.selectionStart); }}
        onKeyDown={onKey}
        onBlur={() => setTimeout(() => setSug(null), 150)}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData?.files ?? []);
          if (files.length && onPasteFiles) { e.preventDefault(); onPasteFiles(files); }
        }} />
      {sug && (
        <ul id="mention-list" role="listbox" className="absolute bottom-full left-0 z-menu mb-1 max-h-64 w-72 max-w-[calc(100vw-32px)] overflow-auto rounded-xl border border-line bg-white py-1 text-sm shadow-pop">
          {!sug.items.length && <li className="px-3 py-2 text-muted">{sug.kind === "@" ? "Никого не нашлось" : "Ничего не нашлось: введите номер заказа или название"}</li>}
          {sug.items.map((it, i) => {
            const no = isPerson(it) && it.job === "no_access";
            return (
              <li key={isPerson(it) ? it.id : `${it.type}:${it.id}`} role="option" aria-selected={i === sug.active} aria-disabled={no}
                onMouseDown={(e) => { e.preventDefault(); pick(it); }}
                className={clsx("flex cursor-pointer items-center gap-2 px-3 py-2", i === sug.active && "bg-surface", no && "cursor-not-allowed opacity-60")}>
                {isPerson(it)
                  ? <><span className="font-medium">{it.name}</span>{no && <span className="text-xs text-muted">нет доступа к объекту</span>}</>
                  : <><span className="text-xs text-muted">{it.label}</span><span className="truncate">{it.title}</span></>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
});

const EMPTY: MentionValue = { text: "", mentions: [], refs: [] };

export function Composer({ type, id, placeholder, parentId, autoFocus, onPosted, onCancel, stt }: ComposerProps) {
  const toast = useToast();
  const [v, setV] = useState<MentionValue>(EMPTY);
  const [files, setFiles] = useState<{ key: string; name: string; preview?: string; attId?: string; failed?: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const input = useRef<MentionInputHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const uploads = useUploads(type, id);
  const draftKey = `composer:${type}:${id}:${parentId ?? ""}`;

  // Keep an unsent draft across reloads (and lost sessions).
  useEffect(() => { try { const d = sessionStorage.getItem(draftKey); if (d) setV(JSON.parse(d)); } catch { /* ignore */ } }, [draftKey]);
  useEffect(() => { try { if (v.text) sessionStorage.setItem(draftKey, JSON.stringify(v)); else sessionStorage.removeItem(draftKey); } catch { /* ignore */ } }, [v, draftKey]);
  useEffect(() => (parentId ? undefined : onEntityEvent("activity:focus-composer", { type, id }, () => input.current?.focus())), [type, id, parentId]);

  function attach(list: File[] | FileList) {
    const arr = Array.from(list);
    const r = enqueue(type, id, arr);
    setFiles((f) => [...f, ...r.map((x, i) => ({ key: x.key, name: arr[i].name || "Фото", preview: /^image\//.test(arr[i].type) ? URL.createObjectURL(arr[i]) : undefined }))]);
    r.forEach((x) => x.done.then(
      (attId) => setFiles((f) => f.map((y) => (y.key === x.key ? { ...y, attId } : y))),
      (e: Error) => { if (e.message !== "Отменено") { toast.error(e); setFiles((f) => f.map((y) => (y.key === x.key ? { ...y, failed: true } : y))); } },
    ));
  }

  const pending = files.filter((f) => !f.attId && !f.failed);
  const waitingNet = pending.some((f) => uploads.find((u) => u.key === f.key)?.status === "waiting_net");

  async function submit() {
    if (busy) return;
    const text = v.text.trim();
    const ready = files.filter((f) => f.attId).map((f) => f.attId!);
    if (!text && !ready.length) { input.current?.focus(); return; }
    if (pending.length) { toast.show({ text: waitingNet ? "Нет сети: файлы отправятся, когда появится связь. Отправьте комментарий позже." : "Дождитесь загрузки файлов…", tone: "neutral" }); return; }
    setBusy(true);
    try {
      const mentions = v.mentions.filter((m) => text.includes(`@${m.name}`)).map((m) => m.id);
      const refs = v.refs.filter((r) => text.includes(`#${r.title}`)).map((r) => ({ type: r.type, id: r.id }));
      await api(`/api/entities/${type}/${encodeURIComponent(id)}/comments`, {
        method: "POST", body: { body: text, parentId: parentId ?? null, mentions, refs, attachmentIds: ready, clientKey: `${Date.now()}-${Math.random().toString(16).slice(2)}` },
      });
      setV(EMPTY); setFiles([]);
      try { sessionStorage.removeItem(draftKey); } catch { /* ignore */ }
      activityChanged({ type, id });
      onPosted?.();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={clsx("rounded-xl border border-line bg-white focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20", parentId && "mt-2")} data-testid={parentId ? "reply-composer" : "composer"}>
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-2 pt-2">
          {files.map((f) => (
            <span key={f.key} className="relative inline-flex h-14 items-center gap-1 overflow-hidden rounded-lg border border-line bg-surface-sunken pr-6 text-xs">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {f.preview ? <img src={f.preview} alt="" className="h-14 w-14 object-cover" /> : <span className="max-w-[140px] truncate px-2">{f.name}</span>}
              <span className={clsx("absolute bottom-0 left-0 bg-white/90 px-1 text-micro", f.failed ? "text-bad-text" : "text-muted")}>
                {f.failed ? "ошибка" : f.attId ? "✓" : uploads.find((u) => u.key === f.key)?.status === "waiting_net" ? "⇡ ждёт сети" : `${Math.round((uploads.find((u) => u.key === f.key)?.progress ?? 0) * 100)}%`}
              </span>
              <button type="button" aria-label={`Убрать ${f.name}`} className="absolute right-0.5 top-0.5 rounded bg-white/90 px-1" onClick={() => {
                if (!f.attId) removeQueued(f.key); else void api(`/api/attachments/${f.attId}`, { method: "DELETE" }).catch(() => {});
                setFiles((l) => l.filter((x) => x.key !== f.key));
              }}>✕</button>
            </span>
          ))}
        </div>
      )}
      <div className="flex items-end gap-1 px-2 py-1">
        <MentionInput ref={input} type={type} id={id} value={v} onChange={setV} onSubmit={submit} onPasteFiles={attach}
          placeholder={placeholder ?? (parentId ? "Ответ…" : "Комментарий… @ упомянуть, # связать")} autoFocus={autoFocus} disabled={busy} onEscape={onCancel} />
        <button type="button" className="btn-quiet !min-h-[40px] !px-2" aria-label="Прикрепить файл" title="Прикрепить файл" onClick={() => fileRef.current?.click()}><span aria-hidden>📎</span></button>
        <button type="button" className="btn-quiet !min-h-[40px] !px-2 lg:hidden" aria-label="Снять фото" title="Камера" onClick={() => camRef.current?.click()}><Icon name="camera" className="h-5 w-5" /></button>
        {stt && <button type="button" className="btn-quiet !min-h-[40px] !px-2" aria-label="Надиктовать" title="Надиктовать"><span aria-hidden>🎤</span></button>}
        <button type="button" className="btn-primary !min-h-[40px] !px-3" onClick={submit} disabled={busy} aria-label="Отправить (⌘↵)" title="Отправить (⌘↵)">
          {busy ? "…" : <Icon name="send" className="h-4 w-4" />}
        </button>
      </div>
      <input ref={fileRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { if (e.target.files) attach(e.target.files); e.target.value = ""; }} />
      <input ref={camRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { if (e.target.files) attach(e.target.files); e.target.value = ""; }} />
      <div className="flex items-center justify-between gap-2 border-t border-line/60 px-3 py-1 text-micro text-muted">
        <span>🔒 Внутреннее, клиент не видит</span>
        <span className="hidden sm:inline">{parentId && onCancel ? <button type="button" className="mr-2 underline" onClick={onCancel}>Отмена</button> : null}<kbd className="kbd">⌘↵</kbd> отправить</span>
        {parentId && onCancel && <button type="button" className="underline sm:hidden" onClick={onCancel}>Отмена</button>}
      </div>
    </div>
  );
}
