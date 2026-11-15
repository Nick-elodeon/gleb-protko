"use client";
/**
 * Master's «Камера» slot (request 0B → 1B): the bottom bar opens `/tasks?camera=1`; mount `<CameraSlot />` on that page.
 * Flow: «📷 Снять» (a tap — browsers open the camera only from a gesture) → «К чему?» (my tasks/orders, search)
 * → tag in one tap → background upload (offline queue) → «Ещё фото» for a series.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import { Icon } from "../ui";
import { useToast } from "../ui/toast";
import { api } from "@/lib/api-client";
import { tagPreset } from "@/lib/activity/types";
import { enqueue, useAllUploads } from "./upload-queue";

type Target = { type: string; id: string; label: string; title: string; href: string };

export function CameraSlot({ param = "camera" }: { param?: string }) {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const on = sp.get(param) === "1";
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const close = useCallback(() => {
    const q = new URLSearchParams(sp.toString()); q.delete(param);
    router.replace(`${path}${q.size ? `?${q}` : ""}`, { scroll: false });
  }, [sp, param, router, path]);
  if (!on || !mounted) return null;
  return createPortal(<CameraFlow onClose={close} />, document.body);
}

function CameraFlow({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const cam = useRef<HTMLInputElement>(null);
  const [shots, setShots] = useState<{ file: File; url: string }[]>([]);
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [q, setQ] = useState("");
  const [target, setTarget] = useState<Target | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [sent, setSent] = useState(0);
  const uploads = useAllUploads();

  useEffect(() => {
    const t = setTimeout(() => {
      void api<{ items: Target[] }>(`/api/entities/targets${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`).then((r) => setTargets(r.items), () => setTargets([]));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  function onShot(files: FileList | null) {
    if (!files?.length) return;
    const list = Array.from(files).map((file) => ({ file, url: URL.createObjectURL(file) }));
    if (target) send(list.map((x) => x.file), target, tag);
    else setShots((s) => [...s, ...list]);
    if (cam.current) cam.current.value = "";
  }
  function send(files: File[], t: Target, tg: string | null) {
    const r = enqueue(t.type, t.id, files, { tag: tg });
    r.forEach((x) => x.done.catch((e: Error) => toast.error(e)));
    setSent((n) => n + files.length);
  }
  function attach() {
    if (!target || !shots.length) return;
    send(shots.map((s) => s.file), target, tag);
    setShots([]);
  }
  const waiting = uploads.filter((u) => u.status === "waiting_net").length;
  const uploading = uploads.filter((u) => u.status === "uploading" || u.status === "queued").length;
  const tags = target ? tagPreset(target.type) : [];

  return (
    <div role="dialog" aria-modal="true" aria-label="Камера" className="fixed inset-0 z-dialog flex flex-col bg-white" data-testid="camera-slot">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <button type="button" className="btn-quiet !px-2" onClick={onClose} aria-label="Закрыть камеру"><Icon name="back" className="h-5 w-5" /></button>
        <h2 className="flex-1 text-[17px] font-semibold">Камера</h2>
        <span className="text-xs text-muted" aria-live="polite">{waiting ? `⇡ ${waiting} ждут сети` : uploading ? `Загружается: ${uploading}` : sent ? `Отправлено: ${sent}` : ""}</span>
      </div>
      <input ref={cam} type="file" accept="image/*" capture="environment" multiple className="sr-only" tabIndex={-1} aria-hidden data-testid="camera-slot-input" onChange={(e) => onShot(e.target.files)} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {shots.length > 0 && (
          <div className="mb-4 flex gap-2 overflow-x-auto">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {shots.map((s) => <img key={s.url} src={s.url} alt="" className="h-20 w-20 shrink-0 rounded-lg object-cover" />)}
          </div>
        )}
        <p className="mb-2 text-sm font-semibold">К чему прикрепить?</p>
        {target ? (
          <div className="mb-4 flex items-center gap-2 rounded-xl border border-primary bg-primary/5 px-3 py-2">
            <span className="text-xs text-muted">{target.label}</span><span className="min-w-0 flex-1 truncate text-sm font-medium">{target.title}</span>
            <button type="button" className="text-xs text-primary underline" onClick={() => setTarget(null)}>Изменить</button>
          </div>
        ) : (
          <>
            <input className="input mb-2 w-full" placeholder="Поиск: номер заказа, задача…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск объекта" />
            <ul className="mb-4 divide-y divide-line rounded-xl border border-line">
              {targets === null && <li className="px-3 py-3 text-sm text-muted">Загрузка…</li>}
              {targets?.length === 0 && <li className="px-3 py-3 text-sm text-muted">Ничего не нашлось. Введите номер заказа.</li>}
              {targets?.map((t) => (
                <li key={`${t.type}:${t.id}`}>
                  <button type="button" className="flex min-h-[48px] w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface" onClick={() => { setTarget(t); setTag(null); }}>
                    <span className="w-16 shrink-0 text-xs text-muted">{t.label}</span><span className="min-w-0 flex-1 truncate text-sm">{t.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {target && (
          <>
            <p className="mb-2 text-sm font-semibold">Тег</p>
            <div className="mb-4 flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <button key={t} type="button" aria-pressed={tag === t} onClick={() => setTag(tag === t ? null : t)}
                  className={clsx("min-h-[44px] rounded-lg border px-3 text-sm", tag === t ? "border-primary bg-primary text-white" : "border-line")}>{t}</button>
              ))}
            </div>
          </>
        )}
        {sent > 0 && target && <a href={target.href} className="text-sm text-primary underline">Открыть {target.title}</a>}
      </div>
      <div className="flex gap-2 border-t border-line px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">
        {shots.length > 0 && target
          ? <button type="button" className="btn-primary flex-1 justify-center" onClick={attach}>Прикрепить {shots.length} {shots.length === 1 ? "фото" : "фото"}</button>
          : <button type="button" className="btn-primary flex-1 justify-center" onClick={() => cam.current?.click()}>📷 {sent || shots.length ? "Ещё фото" : "Снять"}</button>}
        {(sent > 0 || shots.length > 0) && <button type="button" className="btn-ghost justify-center" onClick={shots.length && target ? () => cam.current?.click() : onClose}>{shots.length && target ? "📷 Ещё" : "Готово"}</button>}
      </div>
    </div>
  );
}
