"use client";
/**
 * Background upload queue (1B.4): progress, retry, offline persistence in IndexedDB.
 * A file is written to IndexedDB before the first byte goes out, so closing the tab or losing the network never loses it:
 * «⇡ ждёт сети» → resumed on `online` (and every 20 s). Each item carries a `clientKey`, so a retry after a lost
 * response never creates a duplicate (server `once()`).
 */
import { useSyncExternalStore } from "react";

export type UploadStatus = "queued" | "uploading" | "waiting_net" | "error" | "done";
export type UploadItem = {
  key: string;
  type: string;
  id: string;
  name: string;
  mime: string;
  size: number;
  tag: string | null;
  commentId?: string | null;
  checklistItemId?: string | null;
  status: UploadStatus;
  progress: number;
  error?: string;
  /** Local preview (object URL) for images. */
  preview?: string;
  /** Server attachment id once uploaded. */
  attachmentId?: string;
  createdAt: number;
};

type Stored = Omit<UploadItem, "preview" | "status" | "progress"> & { blob: Blob };

const DB = "gp-uploads";
const STORE = "uploads";
const DIRECT_LIMIT = 25 * 1024 * 1024;
const CONCURRENCY = 2;

let items: UploadItem[] = [];
const blobs = new Map<string, Blob>();
const waiters = new Map<string, { resolve: (id: string) => void; reject: (e: Error) => void }[]>();
const listeners = new Set<() => void>();
let started = false;
let active = 0;

function emit() {
  items = [...items];
  for (const l of listeners) l();
}
function patch(key: string, p: Partial<UploadItem>) {
  const i = items.findIndex((x) => x.key === key);
  if (i >= 0) { items[i] = { ...items[i], ...p }; emit(); }
}

// ------------------------------------------------------------------ IndexedDB

function idb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "key" });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
  });
}
async function idbPut(s: Stored) {
  const d = await idb();
  if (!d) return;
  await new Promise<void>((res) => { const t = d.transaction(STORE, "readwrite"); t.objectStore(STORE).put(s); t.oncomplete = () => res(); t.onerror = () => res(); });
}
async function idbDel(key: string) {
  const d = await idb();
  if (!d) return;
  await new Promise<void>((res) => { const t = d.transaction(STORE, "readwrite"); t.objectStore(STORE).delete(key); t.oncomplete = () => res(); t.onerror = () => res(); });
}
async function idbAll(): Promise<Stored[]> {
  const d = await idb();
  if (!d) return [];
  return new Promise((res) => {
    const t = d.transaction(STORE, "readonly");
    const r = t.objectStore(STORE).getAll();
    r.onsuccess = () => res((r.result as Stored[]) ?? []);
    r.onerror = () => res([]);
  });
}

// ------------------------------------------------------------------ transport

class NetError extends Error {}
class HttpFail extends Error { constructor(msg: string, public status: number) { super(msg); } }

function xhr(method: string, url: string, body: XMLHttpRequestBodyInit, onProgress: (p: number) => void, headers: Record<string, string> = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.withCredentials = true;
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onerror = () => reject(new NetError("network"));
    x.ontimeout = () => reject(new NetError("timeout"));
    x.onload = () => {
      let data: unknown = null;
      try { data = x.responseText ? JSON.parse(x.responseText) : null; } catch { data = null; }
      if (x.status >= 200 && x.status < 300) return resolve(data);
      if (x.status === 0 || x.status === 502 || x.status === 503 || x.status === 504) return reject(new NetError(`status ${x.status}`));
      const msg = (data as { error?: string } | null)?.error;
      reject(new HttpFail(typeof msg === "string" ? msg : x.status === 413 ? "Файл слишком большой." : `Не загрузилось (код ${x.status}).`, x.status));
    };
    x.send(body);
  });
}

async function send(it: UploadItem, blob: Blob): Promise<string> {
  const base = `/api/entities/${encodeURIComponent(it.type)}/${encodeURIComponent(it.id)}/attachments`;
  const onP = (p: number) => patch(it.key, { progress: Math.min(0.99, p) });
  if (blob.size > DIRECT_LIMIT && /^video\//.test(it.mime)) {
    const pres = await xhr("POST", "/api/attachments/presign", JSON.stringify({ type: it.type, id: it.id, name: it.name, mime: it.mime, size: blob.size }), () => {}, { "content-type": "application/json" }) as
      { mode: "direct" } | { mode: "s3"; url: string; key: string; token: string; headers: Record<string, string> };
    if (pres.mode === "s3") {
      await new Promise<void>((resolve, reject) => {
        const x = new XMLHttpRequest();
        x.open("PUT", pres.url);
        for (const [k, v] of Object.entries(pres.headers)) x.setRequestHeader(k, v);
        x.upload.onprogress = (e) => { if (e.lengthComputable) onP(e.loaded / e.total); };
        x.onerror = () => reject(new NetError("network"));
        x.onload = () => (x.status < 300 ? resolve() : reject(new HttpFail(`Хранилище не приняло файл (код ${x.status}).`, x.status)));
        x.send(blob);
      });
      const r = await xhr("POST", base, JSON.stringify({ key: pres.key, token: pres.token, name: it.name, tag: it.tag }), () => {}, { "content-type": "application/json" }) as { attachment: { id: string } };
      return r.attachment.id;
    }
  }
  const fd = new FormData();
  fd.append("file", blob, it.name);
  fd.append("clientKey", it.key);
  if (it.tag) fd.append("tag", it.tag);
  if (it.commentId) fd.append("commentId", it.commentId);
  if (it.checklistItemId) fd.append("checklistItemId", it.checklistItemId);
  const r = await xhr("POST", base, fd, onP) as { attachment: { id: string } };
  return r.attachment.id;
}

function settle(key: string, ok: string | null, err?: Error) {
  for (const w of waiters.get(key) ?? []) ok ? w.resolve(ok) : w.reject(err ?? new Error("Не загрузилось"));
  waiters.delete(key);
}

async function runOne(it: UploadItem) {
  const blob = blobs.get(it.key);
  if (!blob) { patch(it.key, { status: "error", error: "Файл потерян. Добавьте его ещё раз." }); return; }
  active++;
  patch(it.key, { status: "uploading", progress: 0, error: undefined });
  try {
    const attachmentId = await send(it, blob);
    patch(it.key, { status: "done", progress: 1, attachmentId });
    blobs.delete(it.key);
    await idbDel(it.key);
    settle(it.key, attachmentId);
    window.dispatchEvent(new CustomEvent("activity:changed", { detail: { type: it.type, id: it.id, what: "files" } }));
    // Finished items disappear from the strip after a moment (the grid shows the real file).
    setTimeout(() => { items = items.filter((x) => x.key !== it.key); emit(); }, 1500);
  } catch (e) {
    if (e instanceof NetError || !navigator.onLine) {
      patch(it.key, { status: "waiting_net", progress: 0 });
    } else {
      patch(it.key, { status: "error", error: e instanceof Error ? e.message : "Не загрузилось" });
      settle(it.key, null, e as Error);
    }
  } finally {
    active--;
    pump();
  }
}

function pump() {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    for (const it of items) if (it.status === "queued") patch(it.key, { status: "waiting_net" });
    return;
  }
  while (active < CONCURRENCY) {
    const next = items.find((x) => x.status === "queued");
    if (!next) break;
    void runOne(next);
  }
}

function retryWaiting() {
  let any = false;
  items = items.map((it) => (it.status === "waiting_net" ? ((any = true), { ...it, status: "queued" as const }) : it));
  if (any) { emit(); pump(); }
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("online", retryWaiting);
  setInterval(() => { if (navigator.onLine) retryWaiting(); }, 20_000);
  // Resume uploads left from a previous page/session.
  void idbAll().then((stored) => {
    for (const s of stored) {
      if (items.some((x) => x.key === s.key)) continue;
      blobs.set(s.key, s.blob);
      items.push({ ...s, status: navigator.onLine ? "queued" : "waiting_net", progress: 0, preview: /^image\//.test(s.mime) ? URL.createObjectURL(s.blob) : undefined });
    }
    if (stored.length) { emit(); pump(); }
  });
}

const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

export type EnqueueOpts = { tag?: string | null; commentId?: string | null; checklistItemId?: string | null };

/** Add files to the queue. Returns a promise per file with the attachment id (rejects on a validation error). */
export function enqueue(type: string, id: string, files: File[] | FileList, opts: EnqueueOpts = {}): { key: string; done: Promise<string> }[] {
  start();
  const out: { key: string; done: Promise<string> }[] = [];
  for (const f of Array.from(files)) {
    const key = uuid();
    const name = f.name && f.name !== "image.png" && f.name !== "blob" ? f.name : `${/^image\//.test(f.type) ? "Фото" : "Файл"} ${new Date().toLocaleString("ru-RU", { timeZone: "Europe/Riga" }).replace(/[/:]/g, ".")}.${(f.type.split("/")[1] || "bin").replace("jpeg", "jpg").replace("quicktime", "mov")}`;
    const it: UploadItem = {
      key, type, id, name, mime: f.type || "application/octet-stream", size: f.size, tag: opts.tag ?? null,
      commentId: opts.commentId ?? null, checklistItemId: opts.checklistItemId ?? null,
      status: navigator.onLine ? "queued" : "waiting_net", progress: 0, createdAt: Date.now(),
      preview: /^image\//.test(f.type) ? URL.createObjectURL(f) : undefined,
    };
    blobs.set(key, f);
    items.push(it);
    const done = new Promise<string>((resolve, reject) => waiters.set(key, [{ resolve, reject }]));
    done.catch(() => {});
    out.push({ key, done });
    const { preview: _p, status: _s, progress: _g, ...rest } = it;
    void idbPut({ ...rest, blob: f }).then(() => pump());
  }
  emit();
  return out;
}

/** Change the tag of a queued (or just uploaded) item. Returns the attachment id if it is already on the server. */
export function setQueuedTag(key: string, tag: string | null): string | null {
  const it = items.find((x) => x.key === key);
  if (!it) return null;
  patch(key, { tag });
  if (it.status !== "done") {
    const blob = blobs.get(key);
    if (blob) { const { preview: _p, status: _s, progress: _g, ...rest } = { ...it, tag }; void idbPut({ ...rest, blob }); }
    return null;
  }
  return it.attachmentId ?? null;
}

export function removeQueued(key: string) {
  items = items.filter((x) => x.key !== key);
  blobs.delete(key);
  void idbDel(key);
  settle(key, null, new Error("Отменено"));
  emit();
}

export function retryQueued(key: string) {
  patch(key, { status: "queued", error: undefined });
  pump();
}

const EMPTY: UploadItem[] = [];
const snap = new Map<string, { src: UploadItem[]; val: UploadItem[] }>();

/** Queue items of one entity (live). */
export function useUploads(type: string, id: string): UploadItem[] {
  return useSyncExternalStore(
    (cb) => { start(); listeners.add(cb); return () => listeners.delete(cb); },
    () => {
      const k = `${type}:${id}`;
      const c = snap.get(k);
      if (c && c.src === items) return c.val;
      const v = items.filter((x) => x.type === type && x.id === id);
      const val = v.length ? (c && c.val.length === v.length && c.val.every((x, i) => x === v[i]) ? c.val : v) : EMPTY;
      snap.set(k, { src: items, val });
      return val;
    },
    () => EMPTY,
  );
}

/** All items (for the global «⇡ ждёт сети» indicator). */
export function useAllUploads(): UploadItem[] {
  return useSyncExternalStore((cb) => { start(); listeners.add(cb); return () => listeners.delete(cb); }, () => items, () => EMPTY);
}
