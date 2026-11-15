"use client";
import clsx from "clsx";
import { Icon } from "../ui";
import type { AttachmentDTO } from "@/lib/activity/types";

const TZ = "Europe/Riga";

/** «сейчас», «12 мин», «3 ч», «вчера, 15:00», «пн, 10:12» (до 7 дней), потом «чт 19 ноя, 15:00» (SPEC §8.3). */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const s = Math.round((now.getTime() - d.getTime()) / 1000);
  const hm = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  if (s < 60) return "сейчас";
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  const day = (x: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(x);
  if (day(d) === day(now)) return `сегодня, ${hm}`;
  const y = new Date(now.getTime() - 86400_000);
  if (day(d) === day(y)) return `вчера, ${hm}`;
  if (s < 7 * 86400) return `${new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, weekday: "short" }).format(d)}, ${hm}`;
  const p = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(d).replace(/\./g, "");
  return `${p}, ${hm}`;
}

export function fullTime(iso: string) {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, dateStyle: "long", timeStyle: "short" }).format(new Date(iso));
}

export function bytes(n: number) {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} КБ`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0).replace(".", ",")} МБ`;
}

// ------------------------------------------------------------------ cross-component events

export type EntityRefKey = { type: string; id: string };
const same = (d: unknown, e: EntityRefKey) => (d as EntityRefKey | null)?.type === e.type && (d as EntityRefKey | null)?.id === e.id;

/** Tell every «Активность»/«Файлы» block of this object to reload (after a comment, upload, delete…). */
export function activityChanged(e: EntityRefKey, what: "comments" | "files" | "all" = "all") {
  window.dispatchEvent(new CustomEvent("activity:changed", { detail: { ...e, what } }));
}
export function onActivityChanged(e: EntityRefKey, fn: (what: string) => void) {
  const h = (ev: Event) => { const d = (ev as CustomEvent).detail; if (same(d, e)) fn(d.what ?? "all"); };
  window.addEventListener("activity:changed", h);
  return () => window.removeEventListener("activity:changed", h);
}

/** For the phone bottom bar `[💬]`: focus the composer of this object. */
export function focusComposer(e: EntityRefKey) {
  window.dispatchEvent(new CustomEvent("activity:focus-composer", { detail: e }));
}
/** For the phone bottom bar `[📷]`: open the camera of the «Файлы» block of this object. Must run in a tap handler. */
export function openCamera(e: EntityRefKey) {
  window.dispatchEvent(new CustomEvent("activity:open-camera", { detail: e }));
}
export function onEntityEvent(name: "activity:focus-composer" | "activity:open-camera", e: EntityRefKey, fn: () => void) {
  const h = (ev: Event) => { if (same((ev as CustomEvent).detail, e)) fn(); };
  window.addEventListener(name, h);
  return () => window.removeEventListener(name, h);
}

// ------------------------------------------------------------------ thumbnails

export function FileIcon({ mime, className }: { mime: string; className?: string }) {
  const label = /^image\//.test(mime) ? "ФОТО" : /pdf/.test(mime) ? "PDF" : /word/.test(mime) ? "DOC" : /sheet|csv/.test(mime) ? "XLS" : /^video/.test(mime) ? "ВИДЕО" : /^audio/.test(mime) ? "АУДИО" : /heic/.test(mime) ? "HEIC" : /text/.test(mime) ? "TXT" : "ФАЙЛ";
  return (
    <span className={clsx("flex h-full w-full flex-col items-center justify-center gap-1 bg-surface-sunken text-muted", className)}>
      <Icon name={/^video/.test(mime) ? "post" : "note"} className="h-6 w-6" />
      <span className="text-[11px] font-semibold tracking-wide">{label}</span>
    </span>
  );
}

/** 96 px square preview of an attachment. */
export function Thumb({ a, size = 96, onClick, className }: { a: AttachmentDTO; size?: number; onClick?: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} title={a.label || a.name}
      className={clsx("group relative shrink-0 overflow-hidden rounded-lg border border-line bg-surface-sunken focus-visible:ring-2 focus-visible:ring-primary", className)}
      style={{ width: size, height: size }} aria-label={`Открыть ${a.name}`}>
      {a.thumbUrl || /^image\/(jpeg|png|webp)$/.test(a.mime)
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={a.thumbUrl ?? a.url} alt="" loading="lazy" className="h-full w-full object-cover" />
        : <FileIcon mime={a.mime} />}
      {a.tag && <span className="absolute bottom-1 left-1 max-w-[calc(100%-8px)] truncate rounded bg-ink/70 px-1 text-[10px] font-medium text-white">{a.tag}</span>}
      {a.clientVisible && <span className="absolute left-1 top-1 rounded bg-home px-1 text-[10px] font-medium text-white" title="Клиент видит это фото на странице заказа">Клиент</span>}
      {a.origin !== "files" && <span className="absolute right-1 top-1 rounded bg-white/90 px-1 text-[10px] text-muted" title={a.origin === "comment" ? "Из комментария" : "Из чек-листа"}>{a.origin === "comment" ? "💬" : "☑"}</span>}
    </button>
  );
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
}

export function Face({ name, size = 28, className }: { name: string; size?: number; className?: string }) {
  return (
    <span className={clsx("inline-flex shrink-0 items-center justify-center rounded-full bg-stone-3 font-semibold text-ink-2", className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} title={name} aria-hidden>{initials(name)}</span>
  );
}

/** Filter chip (Всё · Комментарии · …), 32 px, 44 px on touch. */
export function FilterChip({ on, onClick, children, testId }: { on: boolean; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} data-testid={testId}
      className={clsx("chip-btn inline-flex min-h-[32px] shrink-0 items-center rounded-full border px-3 text-xs font-medium transition-colors duration-fast",
        on ? "border-ink bg-ink text-white" : "border-line bg-white text-ink-2 hover:bg-surface")}>{children}</button>
  );
}
