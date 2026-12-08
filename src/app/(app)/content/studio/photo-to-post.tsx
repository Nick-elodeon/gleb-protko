"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { InfoTip } from "@/components/ui/info-tip";
import { api, errorMessage } from "@/lib/api-client";
import { uploadFile } from "@/components/marketing/pool-uploader";
import { PHOTO_TEXT as T } from "@/lib/content/photo-texts";
import { BIZ_KEY, readBiz } from "@/lib/content/keep-input";

type Biz = "polar" | "homestory";
type Row = { name: string; pct: number; state: "up" | "done" | "err"; error?: string; assetId?: string | null; preview?: string };
type Result = { postId: string; mode: "ai" | "template"; used: number; skipped: number; instagram: boolean; message: string };
type Status = { state: "building" | "asked" | "draft" | "needs_fix" | "failed"; message: string; error: string | null };

/**
 * [+] → «Пост из фото» (`/content/studio?from=upload`): choose photos on the phone → upload to the pool → the carousel is built by
 * itself in the brand style → one card «Опубликовать?» in «Решения». The Instagram state is shown BEFORE the build, so the
 * person knows whether the post will go out by itself or must be published by hand.
 */
export function PhotoToPost({ businesses, defaultBusiness, businessFixed = true, instagram }: { businesses: Biz[]; defaultBusiness: Biz; /** false = header «Все»: the brand last picked in the studio */ businessFixed?: boolean; instagram: Record<Biz, { connected: boolean; label: string; tip: string | null }> }) {
  const [business, setBusinessRaw] = useState<Biz>(businesses.includes(defaultBusiness) ? defaultBusiness : businesses[0]!);
  const setBusiness = (b: Biz) => { setBusinessRaw(b); try { localStorage.setItem(BIZ_KEY, b); } catch { /* storage off */ } };
  // audit 09.12 P2-20: with «Все» in the header the brand is the one picked last, never silently Polar
  useEffect(() => {
    if (businessFixed) return;
    try { const last = readBiz(localStorage.getItem(BIZ_KEY)); if (last && businesses.includes(last)) setBusinessRaw(last); } catch { /* storage off */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const ig = instagram[business];

  async function start(assetIds: string[]) {
    setError(null);
    try { setResult(await api<Result>("/api/content/photo-post", { method: "POST", body: { business, assetIds, note: note.trim() || undefined } })); }
    catch (e) { setError(errorMessage(e)); }
  }

  async function pick(files: FileList | null) {
    const list = Array.from(files ?? []).filter((f) => f.type.startsWith("image/") || /\.(heic|heif|jpe?g|png|webp)$/iu.test(f.name)).slice(0, T.max);
    if (!list.length || busy) return;
    setBusy(true); setError(null); setResult(null); setStatus(null);
    setRows(list.map((f) => ({ name: f.name, pct: 0, state: "up", preview: f.type.startsWith("image/") && !/hei[cf]/iu.test(f.type) ? URL.createObjectURL(f) : undefined })));
    const ids: string[] = [];
    for (let i = 0; i < list.length; i++) {
      try {
        const u = await uploadFile(list[i]!, business, (pct) => setRows((r) => r.map((x, k) => (k === i ? { ...x, pct } : x))));
        if (u.assetId) ids.push(u.assetId);
        setRows((r) => r.map((x, k) => (k === i ? { ...x, pct: 100, state: "done", assetId: u.assetId } : x)));
      } catch (e) { setRows((r) => r.map((x, k) => (k === i ? { ...x, state: "err", error: (e as Error).message } : x))); }
    }
    setBusy(false);
    if (ids.length) { setBusy(true); await start(ids); setBusy(false); }
    else setError("Ни одно фото не загрузилось. Проверьте связь и повторите.");
    if (ref.current) ref.current.value = "";
  }

  // poll the build: the card appears in «Решения» by itself; the page only shows where it is
  useEffect(() => {
    if (!result || result.mode !== "ai") return;
    let stop = false, n = 0;
    const tick = async () => {
      if (stop) return;
      try {
        const s = await api<Status>(`/api/content/photo-post?id=${result.postId}`);
        setStatus(s);
        if (s.state !== "building") return;
      } catch { /* a missed poll is not an error: try again */ }
      if (++n < 100) setTimeout(tick, 3000);
    };
    tick();
    return () => { stop = true; };
  }, [result]);

  const doneState = result?.mode === "template" ? "draft" : status?.state ?? "building";
  const retryIds = rows.filter((r) => r.assetId).map((r) => r.assetId!) ;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h2 className="h2">{T.title}</h2>
        <p className="mt-1 text-sm text-muted">{T.lead}</p>
      </div>

      <div className="card space-y-4 p-4">
        {businesses.length > 1 && (
          <div>
            <span className="label">Бизнес</span>
            <div className="flex gap-1.5">
              {businesses.map((b) => (
                <button key={b} type="button" disabled={busy} onClick={() => setBusiness(b)} aria-pressed={business === b}
                  className={clsx("chip-btn chip border px-3 py-1.5", business === b ? "border-primary bg-primary text-white" : "border-line bg-white")}>{b === "polar" ? "Polar" : "HomeStory"}</button>
              ))}
            </div>
          </div>
        )}
        <div>
          <label className="label inline-flex items-center gap-1" htmlFor="photo-note">{T.noteLabel}<InfoTip text={T.noteTip} /></label>
          <textarea id="photo-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy || !!result} className="input resize-y" placeholder={T.notePlaceholder} maxLength={1000} />
        </div>
        <p className={clsx("rounded-lg px-3 py-2 text-sm", ig.connected ? "bg-ok/10 text-ink-2" : "bg-warn/10 text-ink-2")} data-ig={ig.connected ? "on" : "off"}>
          {ig.label}{ig.tip && <InfoTip text={ig.tip} className="ml-1" />}
        </p>
        <input ref={ref} type="file" accept="image/*,.heic,.heif" multiple className="sr-only" tabIndex={-1} onChange={(e) => pick(e.target.files)} aria-label={T.pick} />
        <button type="button" disabled={busy || !!result} onClick={() => ref.current?.click()} className="btn-primary w-full py-3 text-base">
          <Icon name="image" className="h-5 w-5" />{busy ? T.uploading : T.pick}
        </button>
        <p className="text-center text-xs text-muted">До {T.max} фото<InfoTip text={T.limitTip} className="ml-1" /></p>
      </div>

      {rows.length > 0 && (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Выбранные фото">
          {rows.map((r, i) => (
            <li key={i} className="relative aspect-[4/5] overflow-hidden rounded-lg bg-stone-2">
              {r.preview && <img src={r.preview} alt="" className="h-full w-full object-cover" />}
              <span className={clsx("absolute inset-x-0 bottom-0 px-1.5 py-1 text-micro font-semibold", r.state === "err" ? "bg-bad text-white" : "bg-black/60 text-white")}>
                {r.state === "up" ? `${r.pct}%` : r.state === "done" ? "Готово" : "Не загрузилось"}
              </span>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <div role="alert" className="space-y-2">
          <p className="text-sm font-semibold text-bad-text">{error}</p>
          {retryIds.length > 0 && !result && <button type="button" className="btn-ghost" disabled={busy} onClick={async () => { setBusy(true); await start(retryIds); setBusy(false); }}>{T.go}</button>}
        </div>
      )}

      {result && (
        <div className="card space-y-3 p-4" role="status" aria-live="polite">
          {doneState === "building" && <p className="text-sm font-semibold">{T.building}<InfoTip text={T.buildingTip} className="ml-1" /></p>}
          {doneState === "asked" && <p className="text-sm font-semibold text-ok-text">{T.readyAsk}</p>}
          {doneState === "draft" && <p className="text-sm font-semibold">{T.readyTemplate}<span className="block pt-1 font-normal text-muted">{T.noKey}</span></p>}
          {doneState === "needs_fix" && <p className="text-sm font-semibold text-warn-text">{T.needFix}</p>}
          {doneState === "failed" && <p className="text-sm font-semibold text-bad-text">{status?.message ?? T.failed}</p>}
          {result.skipped > 0 && <p className="text-xs text-muted">{T.skipped(result.skipped)}</p>}
          <div className="flex flex-wrap gap-2">
            {doneState === "asked" && <Link href="/decisions" className="btn-primary">{T.openDecisions}</Link>}
            {doneState !== "building" && doneState !== "asked" && <Link href={`/content/posts/${result.postId}`} className="btn-primary">{T.openDraft}</Link>}
            <Link href="/content/studio" className="btn-ghost">Другие способы</Link>
          </div>
        </div>
      )}
    </div>
  );
}
