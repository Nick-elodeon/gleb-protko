"use client";
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { t } from "@/i18n";

export type Uploaded = { status: "created" | "duplicate"; materialId: string; assetId: string | null; kind: "photo" | "video" | "voice" | null; name: string; local?: string };
type Biz = "polar" | "homestory";
type Row = { name: string; pct: number; state: "up" | "done" | "dup" | "err"; error?: string };

const BIZ: Record<Biz, string> = { polar: "Polar", homestory: "HomeStory" };
const RETRIES = 4;

async function post<T>(body: object): Promise<{ ok: boolean; status: number; j: T & { error?: string; received?: number } }> {
  const r = await fetch("/api/pool/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) };
}

/** One file in 8 MB pieces: a lost connection resends the piece, the server says where it is (409 `received`). Nothing is read whole into memory. */
export async function uploadFile(f: File, business: Biz, onProgress: (pct: number) => void): Promise<Uploaded> {
  const s = await post<{ uploadId: string; chunkBytes: number }>({ action: "start", name: f.name, size: f.size, mime: f.type, business });
  if (!s.ok) throw new Error(s.j.error ?? "Не удалось начать загрузку");
  const { uploadId, chunkBytes } = s.j;
  let offset = 0;
  while (offset < f.size) {
    const end = Math.min(f.size, offset + chunkBytes);
    let ok = false, lastErr = "Нет связи";
    for (let attempt = 0; attempt < RETRIES && !ok; attempt++) {
      try {
        const r = await fetch(`/api/pool/upload?id=${uploadId}&offset=${offset}`, { method: "PUT", body: f.slice(offset, end) });
        const j = await r.json().catch(() => ({}));
        if (r.ok) ok = true;
        else if (r.status === 409 && typeof j.received === "number") { offset = j.received; ok = j.received >= end ? true : false; if (!ok) { attempt--; continue; } }
        else if (r.status >= 400 && r.status < 500) { throw Object.assign(new Error(j.error ?? "Файл не принят"), { fatal: true }); }
        else lastErr = j.error ?? `Ошибка ${r.status}`;
      } catch (e) {
        if ((e as { fatal?: boolean }).fatal) throw e;
        lastErr = "Нет связи";
      }
      if (!ok) await new Promise((res) => setTimeout(res, 800 * (attempt + 1)));
    }
    if (!ok) { await post({ action: "abort", id: uploadId }).catch(() => undefined); throw new Error(`${lastErr}: загрузка прервана, повторите.`); }
    offset = end;
    onProgress(Math.round((offset / f.size) * 100));
  }
  const d = await post<Uploaded>({ action: "finish", id: uploadId });
  if (!d.ok) throw new Error(d.j.error ?? "Файл не сохранён");
  return d.j;
}

/**
 * Upload from the device (reserve path: the Telegram bot is the main one). Business is chosen first (required); rights = «своё»,
 * people = «не определено» (such a material goes to AI only after a person marks it).
 */
export function PoolUploader({ business, businesses, onBusiness, onUploaded, compact = false, incoming = null }: {
  business: Biz | null; businesses: Biz[]; onBusiness?: (b: Biz) => void; onUploaded?: (u: Uploaded) => void; compact?: boolean;
  /** Files dropped on the whole page (the parent owns the page-wide drop); each new `seq` starts one upload run. */
  incoming?: { seq: number; files: File[] } | null;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [drag, setDrag] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const [hint, setHint] = useState<string | null>(null);

  async function run(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    if (!business) { setHint("Сначала выберите бизнес: куда загружаем."); return; }
    setHint(null);
    const base = rows.length;
    setRows((r) => [...r, ...list.map((f) => ({ name: f.name, pct: 0, state: "up" as const }))]);
    const set = (i: number, p: Partial<Row>) => setRows((r) => r.map((x, k) => (k === base + i ? { ...x, ...p } : x)));
    for (let i = 0; i < list.length; i++) {
      try {
        const u = await uploadFile(list[i], business, (pct) => set(i, { pct }));
        set(i, { pct: 100, state: u.status === "duplicate" ? "dup" : "done" });
        onUploaded?.({ ...u, local: list[i].type.startsWith("image/") ? URL.createObjectURL(list[i]) : undefined });
      } catch (e) { set(i, { state: "err", error: (e as Error).message }); }
    }
  }

  const lastSeq = useRef(0);
  useEffect(() => {
    if (incoming && incoming.seq !== lastSeq.current) { lastSeq.current = incoming.seq; void run(incoming.files); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Бизнес для загрузки">
        <span className="text-xs font-semibold text-muted">Загрузить в:</span>
        {businesses.map((b) => (
          <button key={b} type="button" aria-pressed={business === b} onClick={() => onBusiness?.(b)}
            className={clsx("chip border px-3 py-1.5", business === b ? "border-primary bg-primary text-white" : "border-line bg-white")}>{BIZ[b]}</button>
        ))}
      </div>
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); void run(e.dataTransfer.files); }}
        onClick={() => ref.current?.click()} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") ref.current?.click(); }}
        role="button" tabIndex={0} aria-label="Загрузить фото и видео с устройства"
        className={clsx("flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 text-center transition", compact ? "py-4" : "py-6", drag ? "border-primary bg-primary/10" : "border-line bg-white hover:border-primary/50")}>
        <Icon name="plus" className="h-6 w-6 text-primary" />
        <div className="mt-1 font-bold">Загрузить с устройства</div>
        <div className="text-xs text-muted" title={t("content.poolView.formatyTitle")}>{t("content.poolView.limityFayla")}</div>
        <input ref={ref} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => { if (e.target.files) void run(e.target.files); e.target.value = ""; }} />
      </div>
      {hint && <div className="text-sm text-warn-text" role="alert">{hint}</div>}
      {rows.length > 0 && (
        <ul className="space-y-1 text-sm" aria-live="polite">
          {rows.slice(-8).map((r, i) => (
            <li key={i} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{r.name}</span>
              {r.state === "up" && <span className="font-bold text-primary">{r.pct}%</span>}
              {r.state === "done" && <span className="text-ok-text">загружено</span>}
              {r.state === "dup" && <span className="text-muted">уже есть в материалах</span>}
              {r.state === "err" && <span className="text-warn-text">{r.error}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
