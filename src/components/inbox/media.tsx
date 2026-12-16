"use client";
/**
 * Files in the thread and in the composer (Main / PhoneThread artboards, 16.12):
 *  - photos (one or a grid, «1 / 2», a lightbox with arrows and Esc), voice notes (player + «Расшифровка · …»), audio / video players,
 *    PDF and document chips (name, size, opens as a download), a file that did not arrive says why;
 *  - composer: the paper-clip button and drag-drop of files onto the thread; chips of chosen files with ×; the text becomes the caption;
 *  - WhatsApp with the 24-hour window closed: «Окно 24 ч закрыто — отправить шаблон» → approved templates, fields for the variables,
 *    a preview of what the client reads, «Отправить шаблон».
 */
import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { api as request, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";

export type MediaView = { url: string | null; mime: string; name: string | null; kind: "image" | "audio" | "voice" | "video" | "document" | "sticker"; bytes: number | null; durationSec: number | null; transcript: string | null; failed: string | null; pending: boolean };

export const fmtBytes = (n: number | null) => (n == null ? "" : n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
const fmtDur = (s: number | null) => (s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

function ClipIcon({ className = "h-4 w-4" }: { className?: string }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}><path d="M20.5 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7" /></svg>;
}

function Lightbox({ images, start, onClose }: { images: MediaView[]; start: number; onClose: () => void }) {
  const [i, setI] = useState(start);
  const n = images.length;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); if (e.key === "ArrowRight") setI((v) => (v + 1) % n); if (e.key === "ArrowLeft") setI((v) => (v - 1 + n) % n); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [n, onClose]);
  const cur = images[i];
  return (
    <div role="dialog" aria-modal="true" aria-label={t("channels.media.photo")} className="fixed inset-0 z-50 flex items-center justify-center bg-ink/85 p-4" onClick={onClose}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={cur.url ?? ""} alt={cur.name ?? t("channels.media.photo")} className="max-h-[88vh] max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
      <div className="absolute right-3 top-3 flex gap-2" onClick={(e) => e.stopPropagation()}>
        <a href={`${cur.url}?download=1`} className="btn min-h-[44px] bg-white/15 text-white hover:bg-white/25">{t("channels.media.download")}</a>
        <button type="button" onClick={onClose} aria-label={t("channels.media.close")} className="btn min-h-[44px] min-w-[44px] bg-white/15 text-white hover:bg-white/25">×</button>
      </div>
      {n > 1 && (
        <>
          <button type="button" aria-label={t("channels.media.prev")} onClick={(e) => { e.stopPropagation(); setI((v) => (v - 1 + n) % n); }} className="absolute left-3 top-1/2 min-h-[44px] min-w-[44px] -translate-y-1/2 rounded-full bg-white/15 text-2xl text-white hover:bg-white/25">‹</button>
          <button type="button" aria-label={t("channels.media.next")} onClick={(e) => { e.stopPropagation(); setI((v) => (v + 1) % n); }} className="absolute right-3 top-1/2 min-h-[44px] min-w-[44px] -translate-y-1/2 rounded-full bg-white/15 text-2xl text-white hover:bg-white/25">›</button>
          <span className="num absolute bottom-4 left-1/2 -translate-x-1/2 rounded bg-ink/70 px-2 py-0.5 text-small text-white">{i + 1} / {n}</span>
        </>
      )}
    </div>
  );
}

function Voice({ m, out }: { m: MediaView; out: boolean }) {
  return (
    <div className="min-w-[240px] max-w-[320px]">
      <div className="flex items-center gap-2">
        {m.url ? <audio controls preload="none" src={m.url} className="h-10 w-full" aria-label={m.kind === "voice" ? t("channels.media.listenVoice") : t("channels.media.listenAudio")} /> : null}
        {m.durationSec != null && <span className={clsx("num shrink-0 text-micro", out ? "text-white/80" : "text-muted")}>{fmtDur(m.durationSec)}</span>}
      </div>
      {m.transcript
        ? <div className={clsx("mt-2 border-t border-dashed pt-2 text-small", out ? "border-white/30 text-white/90" : "border-line text-ink/80")}><span className={clsx("font-semibold", out ? "text-white/80" : "text-muted")}>{t("channels.media.transcript")} · </span>«{m.transcript}»</div>
        : m.kind === "voice" && <div className={clsx("mt-1 text-micro", out ? "text-white/70" : "text-muted")}>{t("channels.media.noTranscript")}</div>}
    </div>
  );
}

function DocChip({ m, out }: { m: MediaView; out: boolean }) {
  const ext = (m.name?.split(".").pop() ?? m.mime.split("/").pop() ?? "").slice(0, 4).toUpperCase();
  const pdf = m.mime === "application/pdf";
  return (
    <a href={m.url ? `${m.url}?download=1` : undefined} className={clsx("flex min-h-[44px] items-center gap-2.5 rounded-lg no-underline", out ? "text-white" : "text-ink")}>
      <span className={clsx("inline-flex h-[42px] w-9 shrink-0 items-center justify-center rounded-md border bg-white text-micro font-bold", pdf ? "text-[#9C211A]" : "text-muted", out ? "border-white/40" : "border-line")}>{ext || "FILE"}</span>
      <span className="min-w-0"><span className="block truncate text-small font-semibold">{m.name ?? t("channels.media.file")}</span><span className={clsx("text-micro", out ? "text-white/80" : "text-muted")}>{fmtBytes(m.bytes)}</span></span>
    </a>
  );
}

/** Files of one message, above its text. */
export function MessageMedia({ media, out }: { media: MediaView[]; out: boolean }) {
  const [box, setBox] = useState<number | null>(null);
  const images = media.filter((m) => (m.kind === "image" || m.kind === "sticker") && m.url && !m.failed);
  const rest = media.filter((m) => !images.includes(m));
  return (
    <div className="mb-1.5 space-y-2">
      {images.length > 0 && (
        <div className={clsx("grid gap-1", images.length > 1 && "grid-cols-2")}>
          {images.slice(0, 4).map((m, i) => (
            <button key={i} type="button" onClick={() => setBox(i)} className="relative block overflow-hidden rounded-lg focus-visible:ring-2 focus-visible:ring-ink" aria-label={t("channels.media.openPhoto", { n: i + 1, of: images.length })}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={m.url!} alt={m.name ?? t("channels.media.photo")} loading="lazy" className={clsx("block w-full bg-stone object-cover", m.kind === "sticker" ? "h-28 w-28 bg-transparent object-contain" : images.length > 1 ? "h-28" : "max-h-64")} />
              {i === 3 && images.length > 4 && <span className="absolute inset-0 flex items-center justify-center bg-ink/55 text-lg font-semibold text-white">+{images.length - 4}</span>}
              {i === 0 && images.length > 1 && <span className="num absolute bottom-1.5 right-1.5 rounded bg-ink/70 px-1.5 text-micro text-white">1 / {images.length}</span>}
            </button>
          ))}
        </div>
      )}
      {rest.map((m, i) => (
        <div key={i}>
          {m.failed ? <div className={clsx("text-small italic", out ? "text-white/85" : "text-muted")}>{t("channels.media.failed", { what: m.name ?? t(`channels.kind.${m.kind}`), why: m.failed })}</div>
            : m.pending ? <div className={clsx("text-small", out ? "text-white/85" : "text-muted")}>{t("channels.media.pending")}</div>
            : m.kind === "voice" || m.kind === "audio" ? <Voice m={m} out={out} />
            : m.kind === "video" && m.url ? <video controls preload="none" src={m.url} className="max-h-64 w-full max-w-[320px] rounded-lg bg-ink" />
            : <DocChip m={m} out={out} />}
        </div>
      ))}
      {box !== null && <Lightbox images={images} start={box} onClose={() => setBox(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ composer: files

export const ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/heic,application/pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,audio/*,video/mp4,video/quicktime";
const MAX = 25 * 1024 * 1024;

/** Chosen files of the composer: a list with checks (size), remove one, drop zone handlers for the thread. */
export function useComposerFiles() {
  const [files, setFiles] = useState<File[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const add = useCallback((list: FileList | File[] | null) => {
    if (!list) return;
    const arr = Array.from(list);
    const big = arr.filter((f) => f.size > (f.type.startsWith("video/") ? 4 * MAX : MAX));
    setProblem(big.length ? t("channels.composer.tooBig", { names: big.map((f) => f.name).join(", ") }) : null);
    setFiles((cur) => [...cur, ...arr.filter((f) => !big.includes(f))].slice(0, 10));
  }, []);
  const drop = {
    onDragOver: (e: React.DragEvent) => { if (Array.from(e.dataTransfer.types).includes("Files")) { e.preventDefault(); setOver(true); } },
    onDragLeave: (e: React.DragEvent) => { if (e.currentTarget === e.target) setOver(false); },
    onDrop: (e: React.DragEvent) => { if (e.dataTransfer.files?.length) { e.preventDefault(); add(e.dataTransfer.files); } setOver(false); },
  };
  return { files, add, remove: (i: number) => setFiles((cur) => cur.filter((_, j) => j !== i)), clear: () => { setFiles([]); setProblem(null); }, problem, over, drop };
}

export function AttachButton({ onFiles, disabled }: { onFiles: (f: FileList | null) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" multiple accept={ACCEPT} className="sr-only" tabIndex={-1} onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <button type="button" disabled={disabled} onClick={() => input.current?.click()} className="btn-quiet min-h-[40px] min-w-[40px] px-2 py-1.5 text-small" aria-label={t("channels.composer.attach")} title={t("channels.composer.attach")}>
        <ClipIcon /><span className="hidden sm:inline">{t("channels.composer.file")}</span>
      </button>
    </>
  );
}

export function FileChips({ files, onRemove }: { files: File[]; onRemove: (i: number) => void }) {
  if (!files.length) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 px-3 pt-2.5" aria-label={t("channels.composer.chosen")}>
      {files.map((f, i) => (
        <li key={`${f.name}-${i}`} className="flex min-h-[32px] max-w-[240px] items-center gap-1.5 rounded-lg border border-line bg-stone pl-2.5 text-small">
          <span className="truncate">{f.name}</span><span className="num shrink-0 text-micro text-muted">{fmtBytes(f.size)}</span>
          <button type="button" onClick={() => onRemove(i)} aria-label={t("channels.composer.remove", { name: f.name })} className="min-h-[32px] min-w-[32px] text-muted hover:text-ink">×</button>
        </li>
      ))}
    </ul>
  );
}

/** Drop overlay over the thread while files are dragged. */
export function DropOverlay({ show }: { show: boolean }) {
  if (!show) return null;
  return <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-primary/5 text-sm font-semibold text-primary">{t("channels.composer.drop")}</div>;
}

/** Send chosen files (the text is the caption). Returns the stored message (delivery may be «failed» with the reason). */
export async function postFiles(conversationId: string, files: File[], caption: string): Promise<{ message: { delivery: string; error: string | null } }> {
  const form = new FormData();
  for (const f of files) form.append("file", f, f.name);
  if (caption.trim()) form.append("caption", caption.trim());
  const res = await fetch(`/api/inbox/${conversationId}/files`, { method: "POST", body: form });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: { delivery: string; error: string | null } };
  if (!res.ok || !data.message) throw new Error(data.error ?? t("channels.composer.sendFailed"));
  return { message: data.message };
}

// ------------------------------------------------------------------ WhatsApp templates (closed 24-hour window)

type Tpl = { id: string; name: string; language: string; category: string; text: string; vars: number };

export function TemplateSender({ conversationId, vars, onSent }: { conversationId: string; vars: Record<string, string | undefined>; onSent: (r: { delivery: string; error: string | null }) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Tpl[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState<Tpl | null>(null);
  const [params, setParams] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const load = async (refresh = false) => {
    setErr(null);
    try {
      const r = await request<{ templates: Tpl[]; error?: string }>(`/api/inbox/${conversationId}/templates${refresh ? "?refresh=1" : ""}`);
      setList(r.templates);
      if (r.error && !r.templates.length) setErr(r.error);
    } catch (e) { setErr(errorMessage(e)); setList([]); }
  };
  const choose = (tp: Tpl) => { setPick(tp); setParams(Array.from({ length: tp.vars }, (_, i) => (i === 0 ? vars["имя"] ?? "" : ""))); };
  const preview = pick ? pick.text.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n: string) => params[Number(n) - 1]?.trim() || m) : "";
  const send = async () => {
    if (!pick) return;
    setBusy(true); setErr(null);
    try {
      const r = await request<{ message: { delivery: string; error: string | null } }>(`/api/inbox/${conversationId}/templates`, { method: "POST", body: { templateId: pick.id, params } });
      onSent(r.message); setOpen(false); setPick(null);
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <div className="mb-2 rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn-text">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1">{t("channels.tpl.closed")}</span>
        {!open && <button type="button" className="btn min-h-[40px] bg-ink px-3 text-small text-white hover:bg-ink/90" onClick={() => { setOpen(true); if (!list) void load(); }}>{t("channels.tpl.sendTemplate")}</button>}
      </div>
      {open && (
        <div className="mt-2 rounded-lg border border-line bg-white p-2.5 text-ink">
          {list === null && <div className="py-2 text-small text-muted">{t("channels.tpl.loading")}</div>}
          {err && <div role="alert" className="mb-2 text-small text-bad-text">{err}</div>}
          {list && !pick && (
            <>
              {list.length === 0 && !err && <div className="py-1 text-small text-muted">{t("channels.tpl.none")}</div>}
              <ul className="max-h-56 space-y-1 overflow-y-auto">
                {list.map((tp) => (
                  <li key={tp.id}><button type="button" onClick={() => choose(tp)} className="block w-full rounded-lg px-2.5 py-2 text-left hover:bg-stone">
                    <span className="text-small font-semibold">{tp.name}</span> <span className="text-micro text-muted">{tp.language.toUpperCase()}</span>
                    <span className="line-clamp-2 block text-xs text-muted">{tp.text}</span>
                  </button></li>
                ))}
              </ul>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className="btn-quiet min-h-[40px] px-2 text-small" onClick={() => { setList(null); void load(true); }}>{t("channels.tpl.refresh")}</button>
                <button type="button" className="btn-quiet min-h-[40px] px-2 text-small" onClick={() => setOpen(false)}>{t("channels.common.cancel")}</button>
              </div>
            </>
          )}
          {pick && (
            <form onSubmit={(e) => { e.preventDefault(); void send(); }} className="space-y-2">
              <div className="text-small font-semibold">{pick.name}</div>
              {params.map((v, i) => (
                <label key={i} className="block text-xs text-muted">{t("channels.tpl.field", { n: i + 1 })}
                  <input className="input mt-0.5 py-1.5" value={v} maxLength={1000} required onChange={(e) => setParams((p) => p.map((x, j) => (j === i ? e.target.value : x)))} />
                </label>
              ))}
              <div className="rounded-lg bg-stone px-2.5 py-2 text-small"><span className="text-micro font-semibold text-muted">{t("channels.tpl.preview")}</span><div className="whitespace-pre-wrap">{preview}</div></div>
              <div className="flex flex-wrap gap-2">
                <button disabled={busy || params.some((p) => !p.trim())} className="btn min-h-[44px] bg-primary px-3 text-small text-white hover:bg-primary/90 disabled:opacity-50">{busy ? t("channels.tpl.sending") : t("channels.tpl.send")}</button>
                <button type="button" className="btn-quiet min-h-[44px] px-2 text-small" onClick={() => setPick(null)}>{t("channels.tpl.back")}</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
