"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { PoolCard } from "@/lib/pool/query";
import { t } from "@/i18n";
import { DateSections } from "@/components/ui/date-sections";
import { fmtDate } from "@/lib/ui/fmt-date";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { SelectionBar } from "@/components/ui/selection-bar";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm";
import { restorePatch } from "@/lib/pool/bulk-undo";
import { captionsOnlyHref } from "@/lib/video-editor/speech-source";
import { importNoteOf } from "@/lib/pool/import-note";

const LAYOUT_KEY = "gp-pool-layout";

const KIND = { photo: "Фото", video: "Видео", voice: "Голос", text: "Заметка" } as const;
const BIZ: Record<string, string> = { homestory: "HomeStory", polar: "Polar" };
const FORMATS = [["post", "пост (одно фото)"], ["carousel", "карусель"], ["story", "сторис"], ["reel", "Reels"]] as const;

export function PoolGrid({ initial, nextCursor, query, canWrite, canConsent, tab }: { initial: PoolCard[]; nextCursor: string | null; query: Record<string, string>; canWrite: boolean; canConsent: boolean; tab: string }) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState(nextCursor);
  const [open, setOpen] = useState<PoolCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();
  const toast = useToast();
  // «Плитки / Список» и режим «Выбрать» с закреплённой панелью действий (SA library toolbar); выбор не теряется при догрузке «Ещё».
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  useEffect(() => { try { const v = localStorage.getItem(LAYOUT_KEY); if (v === "list" || v === "grid") setLayout(v); } catch { /* optional */ } }, []);
  const chooseLayout = (v: "grid" | "list") => { setLayout(v); try { localStorage.setItem(LAYOUT_KEY, v); } catch { /* optional */ } };
  const toggle = (id: string) => setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const clearPicked = useCallback(() => setPicked(new Set()), []);

  /** One PATCH per material (the same endpoint as the card); a summary and «Отменить» that puts every changed material back. */
  async function bulk(body: (c: PoolCard) => Record<string, unknown>, undo: (c: PoolCard) => Record<string, unknown>, doneText: string) {
    const cards = items.filter((c) => picked.has(c.id));
    if (!cards.length || bulkBusy) return;
    setBulkBusy(true); setErr(null);
    const send = async (id: string, b: Record<string, unknown>) => { const r = await fetch(`/api/pool/items/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "fail"); return r.json().catch(() => ({})) as Promise<{ transcriptionQueued?: number }>; };
    const ok: PoolCard[] = []; let failed = 0, recognising = 0;
    for (const c of cards) { try { recognising += (await send(c.id, body(c))).transcriptionQueued ?? 0; ok.push(c); } catch { failed += 1; } }
    setBulkBusy(false);
    const gone = new Set(ok.filter((c) => body(c).state !== undefined).map((c) => c.id));
    setItems((x) => x.filter((c) => !gone.has(c.id)));
    setPicked((cur) => new Set([...cur].filter((id) => !ok.some((c) => c.id === id))));
    router.refresh();
    const base = failed ? `${t("content.poolView.gotovoN", { n: ok.length })} ${t("content.poolView.neSpravilis", { n: failed })}` : doneText.replace("{n}", String(ok.length));
    const text = recognising ? `${base} ${t("content.poolView.raspoznavanieN", { n: recognising })}` : base;
    if (ok.length) toast.undo(text, async () => { for (const c of ok) await send(c.id, undo(c)); router.refresh(); window.location.reload(); }); else setErr(t("content.poolView.neSpravilis", { n: failed }));
  }

  /** «Титры» on a video card: one click → a captions-only project from this pool video (brand language), the editor builds them. */
  const [capBusy, setCapBusy] = useState<string | null>(null);
  // round 7: the brand of a photo changes only after a yes (one click moved it to the other brand's posts), and the toast can undo it
  const [brandAsk, setBrandAsk] = useState<{ id: string; was: "polar" | "homestory" | null; to: "polar" | "homestory" | null; label: string } | null>(null);
  async function captions(c: PoolCard) {
    if (!c.assetId || !c.business || capBusy) return;
    setCapBusy(c.id); setErr(null);
    try {
      const r = await fetch("/api/video/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ business: c.business, fromAsset: c.assetId, captionsOnly: true }) });
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !j.url) { setErr(j.error ?? t("content.poolGrid.titryFail")); setCapBusy(null); return; }
      router.push(captionsOnlyHref(j.url));
    } catch { setErr(t("content.poolGrid.titryFail")); setCapBusy(null); }
  }
  const canCaption = (c: PoolCard) => canWrite && c.kind === "video" && !!c.assetId && !!c.business && !c.lost;

  async function more() {
    if (!cursor) return;
    setBusy(true); setErr(null);
    try {
      const qs = new URLSearchParams({ ...query, ...(tab === "archive" ? { state: "archived" } : {}), cursor });
      const r = await fetch(`/api/pool?${qs}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return setErr(j.error ?? "Не загрузилось. Попробуйте ещё раз.");
      setItems((x) => [...x, ...j.items]); setCursor(j.nextCursor);
    } catch { setErr("Нет связи с сервером. Проверьте интернет и попробуйте ещё раз."); }
    finally { setBusy(false); }
  }
  async function patch(id: string, body: Record<string, unknown>): Promise<boolean> {
    if (busy) return false;
    setErr(null); setBusy(true);
    let r: Response, j: { error?: string; material?: Record<string, unknown> };
    try { r = await fetch(`/api/pool/items/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); j = await r.json().catch(() => ({})); }
    catch { setBusy(false); setErr("Нет связи с сервером. Попробуйте ещё раз."); return false; }
    setBusy(false);
    if (!r.ok) { setErr(j.error ?? "Не получилось. Попробуйте ещё раз."); return false; }
    const gone = body.state === "archived" || (body.state === "inbox" && tab === "archive");
    setItems((x) => gone ? x.filter((c) => c.id !== id) : x.map((c) => (c.id === id ? { ...c, ...j.material, consent: c.consent } : c)));
    setOpen((o) => (gone || !o || o.id !== id ? null : { ...o, ...j.material, consent: o.consent }));
    router.refresh();
    return true;
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-[10px] border border-line" role="group" aria-label={t("content.poolView.vid")}>
          {(["grid", "list"] as const).map((l) => (
            <button key={l} type="button" aria-pressed={layout === l} aria-label={l === "grid" ? t("content.poolView.plitki") : t("content.poolView.spisok")} title={l === "grid" ? t("content.poolView.plitki") : t("content.poolView.spisok")} onClick={() => chooseLayout(l)}
              className={clsx("flex min-h-[40px] w-10 items-center justify-center", layout === l ? "bg-ink text-white" : "bg-white text-muted hover:bg-stone-2")}><Icon name={l === "grid" ? "grid" : "list"} className="h-4 w-4" /></button>
          ))}
        </div>
        {canWrite && items.length > 0 && <button type="button" className={clsx("btn-ghost px-3", selecting && "border-primary text-primary")} aria-pressed={selecting} onClick={() => { setSelecting((v) => !v); setPicked(new Set()); }}>{selecting ? t("content.poolView.zakonchitVybor") : t("content.poolView.vybrat")}</button>}
      </div>
      {err && <div role="alert" className="mb-3 rounded-lg bg-bad/10 p-3 text-sm text-bad-text">{err}</div>}
      <DateSections items={items} at={(c) => c.at} keyOf={(c) => c.id} gridClass={layout === "grid" ? "grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" : "grid grid-cols-1 gap-2"}
        dayPicked={selecting ? (xs) => { const n = xs.filter((x) => picked.has(x.id)).length; return n === 0 ? "none" : n === xs.length ? "all" : "some"; } : undefined}
        onPickDay={selecting ? (xs, on) => setPicked((cur) => { const n = new Set(cur); xs.forEach((x) => (on ? n.add(x.id) : n.delete(x.id))); return n; }) : undefined}
        render={(c) => (
          <div className="relative">
            <button onClick={() => (selecting ? toggle(c.id) : setOpen(c))} aria-pressed={selecting ? picked.has(c.id) : undefined} className={clsx("relative block w-full overflow-hidden rounded-xl bg-white text-left ring-1", layout === "list" && "flex items-stretch", picked.has(c.id) ? "ring-2 ring-primary" : "ring-line")}>
              {selecting && <input type="checkbox" tabIndex={-1} readOnly checked={picked.has(c.id)} aria-label={t("content.poolView.vybratMaterial")} className="pointer-events-none absolute left-2 top-2 z-10 h-5 w-5" />}
              <div className={clsx("bg-surface-sunken", layout === "grid" ? "aspect-square" : "h-20 w-24 shrink-0")}>
                {c.thumb ? <img src={c.thumb} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center p-2 text-center text-xs text-muted">{c.kind === "text" ? (c.title ?? c.body ?? "").slice(0, 80) : KIND[c.kind as keyof typeof KIND]}</div>}
              </div>
              <div className="space-y-1 p-2">
                <div className="text-micro text-muted">{KIND[c.kind as keyof typeof KIND]}{c.business ? ` · ${BIZ[c.business]}` : " · без бренда"}</div>
                {c.lost && <div className="text-xs font-semibold text-bad-text" data-testid="pool-lost">{t("montage.lost.badge")}</div>}
                {c.note && (importNoteOf(c.note) ? <div className="text-xs text-muted" data-testid="pool-import-note">{importNoteOf(c.note)!.label}</div> : <div className="line-clamp-2 text-xs">{c.note}</div>)}
              </div>
            </button>
            {!selecting && canCaption(c) && (
              <button type="button" className="absolute right-2 top-2 z-10 min-h-[36px] rounded-lg bg-white/95 px-3 text-sm font-semibold text-ink shadow ring-1 ring-line hover:bg-white" disabled={!!capBusy} onClick={() => void captions(c)} data-testid="pool-captions">
                {capBusy === c.id ? t("content.poolGrid.titryBusy") : t("content.poolGrid.titry")}
              </button>
            )}
          </div>
        )} />
      {selecting && picked.size > 0 && (
        <SelectionBar count={picked.size} total={items.length} onAll={() => setPicked(new Set(items.map((c) => c.id)))} onClear={clearPicked}>
          {tab === "archive"
            ? <button className="btn-ghost px-3" disabled={bulkBusy} onClick={() => void bulk(() => ({ state: "inbox" }), restorePatch, t("content.poolView.vernuliN"))}>{t("content.poolView.vernutIzArhiva")}</button>
            : <button className="btn-ghost px-3" disabled={bulkBusy} onClick={() => void bulk(() => ({ state: "archived" }), restorePatch, t("content.poolView.vArhivN"))}>{t("content.poolView.vArhiv")}</button>}
          {(["homestory", "polar"] as const).map((b) => <button key={b} className="btn-ghost px-3" disabled={bulkBusy} onClick={() => void bulk(() => ({ business: b }), (c) => ({ business: c.business }), t("content.poolView.brendN", { biz: BIZ[b] }))}>{BIZ[b]}</button>)}
        </SelectionBar>
      )}
      {cursor && <button disabled={busy} onClick={more} className="btn-secondary mt-4 w-full">{busy ? "Загружаю…" : "Ещё"}</button>}

      {open && (
        <div role="dialog" aria-label={KIND[open.kind as keyof typeof KIND] ?? "Файл"} className="fixed inset-x-0 bottom-0 z-40 max-h-[80vh] overflow-y-auto rounded-t-2xl bg-white p-4 shadow-2xl sm:inset-x-auto sm:right-4 sm:w-[380px] sm:rounded-2xl">
          <div className="mb-2 flex items-center justify-between"><div className="font-bold">{KIND[open.kind as keyof typeof KIND]}</div><button onClick={() => setOpen(null)} aria-label="Закрыть" className="px-2 text-lg">×</button></div>
          {open.lost && <p className="mb-2 rounded-lg bg-bad/10 p-2 text-sm font-semibold text-bad-text" role="status" data-testid="pool-open-lost">{t("montage.lost.badge")}</p>}
          {open.kind === "video" && open.assetId && !open.lost
            ? <video key={open.id} src={`/api/pool/${open.id}/original`} poster={open.thumb ? `/api/pool/${open.id}/thumb` : undefined} controls playsInline preload="metadata" className="mb-3 max-h-[60vh] w-full rounded-lg bg-ink" aria-label="Видео" />
            : open.thumb && <img src={`/api/pool/${open.id}/preview`} alt="" className="mb-3 max-h-64 w-full rounded-lg object-contain" />}
          <p className="mb-2 text-xs text-muted">{open.capturedAt ? `Снято ${fmtDate(open.capturedAt)} · ` : ""}Добавлено {fmtDate(open.createdAt)}</p>
          {(open.note || open.body) && (() => {
            // round 3: an Instagram import says «Из Instagram · 18 нояб 2026» with a small «Открыть ↗», not its raw note with the address
            const imp = importNoteOf(open.note);
            return imp
              ? <p className="mb-2 text-sm text-muted">{imp.label}{imp.href && <> · <a href={imp.href} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary">{t("content.poolGrid.openIg")}</a></>}</p>
              : <p className="mb-2 whitespace-pre-wrap text-sm">{open.note ?? open.body}</p>;
          })()}
          {canWrite && (
            <div className="space-y-3">
              {/* round 3: the brand is a light segmented control under its label (it read as a second dark main button), with «Отменить» */}
              <div className="space-y-1">
                <span className="text-micro font-semibold text-muted">{t("content.poolGrid.brand")}</span>
                <div className="flex rounded-full bg-stone-2 p-0.5" role="radiogroup" aria-label={t("content.poolGrid.brand")} data-testid="pool-brand">
                  {([["homestory", BIZ.homestory], ["polar", BIZ.polar], [null, t("montage.start.wp1.noBrand")]] as const).map(([b, label]) => {
                    const on = (open.business ?? null) === b;
                    return (
                      <button key={b ?? "none"} type="button" role="radio" aria-checked={on} data-testid={b ? `pool-brand-${b}` : "pool-no-brand"}
                        onClick={() => { if (on || busy) return; setBrandAsk({ id: open.id, was: open.business ?? null, to: b, label }); }}
                        className={clsx("min-h-[36px] flex-1 rounded-full px-3 text-sm font-medium transition-colors", on ? "bg-white text-ink shadow-sm ring-1 ring-line" : "text-muted hover:text-ink")}>{label}</button>
                    );
                  })}
                </div>
              </div>
              {/* round 2: ONE main button — a photo «Сделать пост», a video «Титры» (or «Сделать Reels» without a brand); the other formats under «⋯» */}
              {open.assetId && !open.lost && (open.kind === "photo" || open.kind === "video") && (() => {
                const hrefOf = (f: string) => (f === "reel" ? `/content/video?asset=${open.assetId}${open.business ? `&biz=${open.business}` : ""}` : `/content/studio?asset=${open.assetId}&format=${f}`);
                const mainFormat = open.kind === "video" ? "reel" : "post";
                const videoCaptions = open.kind === "video" && canCaption(open);
                const others = FORMATS.filter(([f]) => (f !== "reel" || open.kind === "video") && (videoCaptions || f !== mainFormat));
                return (
                  <div className="flex items-stretch gap-2" data-testid="pool-open-actions">
                    {videoCaptions
                      ? <button type="button" className="btn-primary min-h-[48px] flex-1 text-base" disabled={!!capBusy} onClick={() => void captions(open)} data-testid="pool-open-captions">{capBusy === open.id ? t("content.poolGrid.titryBusy") : t("content.poolGrid.titryBig")}</button>
                      : <a className="btn-primary min-h-[48px] flex-1 text-center text-base" href={hrefOf(mainFormat)} data-testid="pool-open-make">{open.kind === "video" ? `${t("content.poolGrid.sdelat")} Reels` : t("content.poolGrid.makePost")}</a>}
                    <details className="relative" data-testid="pool-open-more">
                      <summary className="btn-ghost flex min-h-[48px] min-w-[48px] cursor-pointer list-none items-center justify-center" aria-label={t("content.poolGrid.otherFormats")} title={t("content.poolGrid.otherFormats")}>⋯</summary>
                      <div className="absolute bottom-[calc(100%+6px)] right-0 z-10 grid min-w-[200px] rounded-xl border border-line bg-white p-1.5 shadow-pop" role="menu">
                        {others.map(([f, label]) => <a key={f} role="menuitem" className="flex min-h-[44px] items-center rounded-lg px-3 text-sm hover:bg-stone-2" href={hrefOf(f)}>{t("content.poolGrid.sdelat")} {label}</a>)}
                      </div>
                    </details>
                  </div>
                );
              })()}
              {open.kind === "video" && open.assetId && !open.lost && !canCaption(open) && <p className="text-xs text-muted">{t("content.poolGrid.titryNoBrand")}</p>}
              <div className="text-right">
                {open.state === "archived" ? <button className="btn-quiet text-sm" onClick={() => patch(open.id, { state: "inbox" })}>Вернуть из архива</button> : <button className="btn-quiet text-sm" onClick={() => patch(open.id, { state: "archived" })}>В архив</button>}
              </div>
            </div>
          )}
        </div>
      )}
      <ConfirmDialog open={!!brandAsk} onClose={() => setBrandAsk(null)} busy={busy} title={t("content.poolGrid.brandAskTitle", { biz: brandAsk?.label ?? "" })}
        description={t("content.poolGrid.brandAskText")} confirmLabel={t("content.poolGrid.brandAskOk")} cancelLabel={t("content.common.otmena")}
        onConfirm={async () => {
          const ask = brandAsk; if (!ask) return;
          setBrandAsk(null);
          if (await patch(ask.id, { business: ask.to })) toast.undo(t("content.poolGrid.brandSet", { biz: ask.label }), () => void patch(ask.id, { business: ask.was }));
        }} />
    </div>
  );
}
