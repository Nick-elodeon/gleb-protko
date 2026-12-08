"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { readStashedBrief, shouldAutostart } from "@/lib/content/home-brief";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { NotConnected } from "@/components/ui/not-connected";
import { t as tl } from "@/i18n";
import { FormatPill } from "@/components/content/carousel/format-pill";
import { DesignGallery, lookName } from "@/components/content/carousel/design-gallery";
import { readStoredFormat, writeStoredFormat, type CanvasFormat } from "@/lib/content/carousel/format";

/** The «Дизайн» choice of the studio, remembered per business like SA (`sa-carousel-design:<brand>`); the home composer writes the same key. */
import { readDesign, writeDesign } from "@/components/content/carousel/design-choice";

export type Preset = { id: string; label: string; hint: string };
/** From the home composer: start at once (SA `autostart=1`), a long brief kept in sessionStorage (`briefRef`), where it came from.
 * The format and the design travel as in SA: the composer stores them per business, the studio reads them (`readStoredFormat`, `readDesign`). */
export type Handoff = { autostart: boolean; briefRef: string | null; origin?: string; /** one id per home request: the server creates at most one carousel for it */ launch?: string };
/** sessionStorage marker of a home request already started (its post id): a second start of the same request opens that post instead. */
export const launchMarker = (key: string) => `gp-launch:${key}`;
/**
 * May the studio start the home request by itself now? Only when the LIVE address still says `autostart=1` (SA carousel-studio reads
 * live searchParams): «Назад» restores the cached server tree with the old prop, but the address no longer has the flag. And only once
 * per request in this tab (marker). Returns the post to reopen when the request was already started.
 */
/** A «pending» marker older than this (tab closed mid-request) is stale: start again — the server returns the carousel if it was made. */
export const PENDING_STALE_MS = 2 * 60_000;
export function autostartDecision(href: string, handoff: Handoff | null, storage: Pick<Storage, "getItem"> | null, now = Date.now()): { start: boolean; reopen: string | null } {
  if (!handoff?.autostart) return { start: false, reopen: null };
  let live = false;
  try { live = new URL(href).searchParams.get("autostart") === "1"; } catch { live = false; }
  if (!live) return { start: false, reopen: null };
  const done = handoff.launch && storage ? (() => { try { return storage.getItem(launchMarker(handoff.launch!)); } catch { return null; } })() : null;
  if (done && /^[0-9a-f-]{36}$/u.test(done)) return { start: false, reopen: done };
  const since = done?.startsWith("pending:") ? Number(done.slice(8)) : NaN;
  // only a fresh «pending» waits; a stale or unreadable marker lets the start go to the server (it returns the carousel if it exists)
  if (done && Number.isFinite(since) && now - since <= PENDING_STALE_MS) return { start: false, reopen: null };
  return { start: true, reopen: null };
}
type Link = { url: string; ok: boolean; researchId: string | null; error: string | null; reused: boolean; review: string; evidence: { title: string | null; images: string[]; offers: { price: string | null; currency: string | null }[] } | null };
type Estimate = { slides: number; images: number; totalCents: number; textCents: number; imageCents: number; imagesAvailable: boolean; imagesNote?: string | null };

const HINTS = ["Покажи товар крупно, без скидок", "Сделай спокойный тон, без восклицаний", "Последний слайд — приглашение записаться", "Добавь пользу в первый слайд"];
const URL_RE = /https?:\/\/[^\s<>"')]+/giu;

/** Carousel request (rows 1, 3, 5, 6, 17): brief, goal preset, links with per-link explanations, estimate, manual twin without a key. */
export function CarouselForm({ business, language, ideaId, assetIds, presets, request, onRequest, onCreated, stashDone, aiReady, geminiReady, readiness, scheduledAt, voice = false, initialPreset, handoff = null }: { initialPreset?: string; handoff?: Handoff | null;
  business: "polar" | "homestory"; language: "lv" | "ru" | "en"; ideaId: string | null; assetIds: string[]; presets: Preset[];
  /** the studio's one brief (audit 09.12 P0-1/P1-9): the same text in every format, an idea click and a reload never leave a stale request here */
  request: string; onRequest: (next: string | ((cur: string) => string)) => void; onCreated?: () => void;
  /** the studio's «home brief already applied» flag: the stash is applied once per visit and never over his text */
  stashDone?: { current: boolean }; aiReady: boolean; geminiReady: boolean;
  readiness: Record<string, { ready: boolean; done: number; required: number; missing: string[] }>; scheduledAt?: string | null; voice?: boolean;
}) {
  const router = useRouter();
  const setRequest = onRequest;
  const [preset, setPreset] = useState(presets.some((p) => p.id === initialPreset) ? initialPreset! : "auto");
  const [links, setLinks] = useState<Link[]>([]);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [est, setEst] = useState<Estimate | null>(null);
  const urls = useMemo(() => Array.from(new Set(request.match(URL_RE) ?? [])).slice(0, 6), [request]);
  const rd = readiness[business];
  // SA «Формат» and «Дизайн»: remembered per business, sent with the request, applied to the first version.
  const [format, setFormat] = useState<CanvasFormat>("4:5");
  const [design, setDesign] = useState<{ key: string; name: string }>({ key: "auto", name: "" });
  const [designOpen, setDesignOpen] = useState(false);
  // the stored format and design are read after mount; the home autostart waits for them (it creates with what was picked on «Сегодня»)
  const [choiceFor, setChoiceFor] = useState<string | null>(null);
  useEffect(() => { setFormat(readStoredFormat(business)); setDesign(readDesign(business)); setChoiceFor(business); }, [business]);
  const pickFormat = (f: CanvasFormat) => { setFormat(f); writeStoredFormat(business, f); };
  const pickDesign = (key: string, o?: { name?: string }) => { const v = { key, name: o?.name ?? "" }; setDesign(v); writeDesign(business, v); };
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  async function toggleVoice() {
    if (rec) { rec.stop(); setRec(null); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream); const chunks: Blob[] = [];
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const fd = new FormData(); fd.append("business", business); fd.append("file", new File(chunks, "voice.webm", { type: r.mimeType || "audio/webm" }));
        try { const res = await fetch("/api/content/voice", { method: "POST", body: fd }); const j = await res.json(); if (!res.ok) throw new Error(j.error); setRequest((x) => `${x}${x ? "\n" : ""}${j.text}`); }
        catch (e) { setError((e as Error).message || tl("content.carouselForm.neUdalosRaspoznatZapis")); }
      };
      r.start(); setRec(r);
    } catch { setError(tl("content.carouselForm.netDostupaKMikrofonu")); }
  }

  useEffect(() => {
    const t = setTimeout(() => { api<Estimate>(`/api/content/estimate?business=${business}&preset=${preset}&request=${encodeURIComponent(request.slice(0, 1000))}`).then(setEst).catch(() => setEst(null)); }, 300);
    return () => clearTimeout(t);
  }, [business, preset, request]);

  // Home hand-off: the long brief arrives from sessionStorage after mount; then, once, the creation starts by itself (SA studio autostart).
  // `autostart` is taken off the address first, so «Назад» or a reload never starts a second carousel.
  const [handoffReady, setHandoffReady] = useState(!handoff?.briefRef);
  useEffect(() => {
    if (!handoff?.briefRef) return;
    const text = readStashedBrief(window.sessionStorage, handoff.briefRef);
    // once per visit, and only into an empty brief: a remount (format switched back) or his own text never gets the stash again
    if (text && !stashDone?.current && !request.trim()) setRequest(text.slice(0, 4000));
    if (stashDone) stashDone.current = true;
    setHandoffReady(true);
  }, [handoff?.briefRef]);
  const started = useRef(false);
  useEffect(() => {
    if (!handoff?.autostart || !handoffReady || choiceFor !== business || started.current) return;
    started.current = true;
    const d = autostartDecision(window.location.href, handoff, window.sessionStorage);
    const url = new URL(window.location.href);
    url.searchParams.delete("autostart");
    window.history.replaceState(window.history.state, "", url.toString());
    if (d.reopen) { router.replace(`/content/posts/${d.reopen}`); return; }
    if (d.start && shouldAutostart({ request, aiReady })) void create(false, handoff.launch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff?.autostart, handoffReady, choiceFor]);

  async function check() {
    setChecking(true); setError(null);
    try { setLinks((await api<{ links: Link[] }>("/api/content/research", { method: "POST", body: { business, urls, fresh: false } })).links); }
    catch (e) { setError(errorMessage(e)); }
    setChecking(false);
  }
  async function create(manual: boolean, launchKey?: string) {
    if (busy) return;
    setBusy(true); setError(null);
    const mark = (v: string) => { if (launchKey) try { window.sessionStorage.setItem(launchMarker(launchKey), v); } catch { /* storage may be blocked */ } };
    mark(`pending:${Date.now()}`);
    try {
      const j = await api<{ id: string }>("/api/content/carousel", { method: "POST", body: { business, request, language, preset, assetIds, ideaId, manual: manual || undefined, scheduledAt: scheduledAt ?? undefined, format, ...(design.key !== "auto" ? { design: design.key } : {}), origin: handoff?.origin, launchKey } });
      mark(j.id);
      onCreated?.();
      router.push(`/content/posts/${j.id}`);
    } catch (e) { if (launchKey) try { window.sessionStorage.removeItem(launchMarker(launchKey)); } catch { /* optional */ } setError(errorMessage(e)); setBusy(false); }
  }

  async function blank() {
    setBusy(true); setError(null);
    try {
      const j = await api<{ postId: string }>("/api/content/editor/blank", { method: "POST", body: { business, slides: 5, language, brief: request.trim() || undefined, assetIds: assetIds.length ? assetIds : undefined, format } });
      onCreated?.();
      router.push(`/content/posts/${j.postId}/editor`);
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  }

  return (
    <div className="space-y-4" data-testid="carousel-form">
      <div>
        <span className="label">{tl("content.carouselForm.celKaruseli")}</span>
        <div className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button key={p.id} type="button" title={p.hint} onClick={() => setPreset(p.id)}
              className={clsx("chip border px-2.5 py-1.5", preset === p.id ? "border-primary bg-primary text-white" : "border-line bg-white")}>{p.label}</button>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted">{presets.find((p) => p.id === preset)?.hint}</p>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <FormatPill value={format} onChange={pickFormat} disabled={busy} />
        <div>
          <span className="label">{tl("content.dg.pill")}</span>
          <button type="button" className="chip inline-flex items-center gap-1.5 border border-line bg-white px-2.5 py-1.5" aria-haspopup="dialog" aria-expanded={designOpen}
            onClick={() => setDesignOpen(true)} disabled={busy} data-testid="design-pill">
            <span className="text-muted">{tl("content.dg.pill")}:</span><b>{design.key === "auto" ? tl("content.dg.autoName") : design.name || lookName(design.key, null)}</b>
          </button>
        </div>
      </div>
      <DesignGallery open={designOpen} onClose={() => setDesignOpen(false)} business={business} format={format} request={request} value={design.key === "auto" ? "unique" : design.key} onPick={pickDesign} />
      <div>
        <label className="label" htmlFor="car-request">{tl("content.carouselForm.oChemKarusel")}</label>
        <textarea id="car-request" value={request} onChange={(e) => setRequest(e.target.value)} rows={5} className="input resize-y"
          placeholder={tl("content.carouselForm.opishiteZadachuSvoimiSlovami")} />
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {voice && <button type="button" onClick={toggleVoice} className={clsx("chip border px-2 py-1 text-xs", rec ? "border-bad bg-bad/10 text-bad-text" : "border-line bg-white")}>{rec ? tl("content.carouselForm.ostanovitZapis") : tl("content.carouselForm.nadiktovat")}</button>}
          {HINTS.map((h) => <button key={h} type="button" onClick={() => setRequest((r) => (r ? `${r.trim()}\n${h}.` : `${h}.`))} className="chip border border-line bg-white px-2 py-1 text-xs text-ink-2 hover:bg-stone-2">+ {h}</button>)}
        </div>
      </div>

      {urls.length > 0 && (
        <div className="rounded-xl border border-line bg-stone-2/50 p-3" data-testid="links-block">
          <div className="flex items-center justify-between gap-2">
            <b className="text-sm">{tl("content.carouselForm.ssylki", { length: urls.length })}</b>
            <button type="button" onClick={check} disabled={checking} className="btn-ghost px-3 py-1.5 text-xs">{checking ? tl("content.carouselForm.otkryvayu") : tl("content.carouselForm.proveritSsylki")}</button>
          </div>
          <ul className="mt-2 space-y-1.5">
            {urls.map((u) => {
              const r = links.find((l) => l.url.replace(/\/$/u, "") === u.replace(/\/$/u, "") || l.url === u);
              return (
                <li key={u} className="text-xs">
                  <div className="truncate font-semibold text-ink-2">{u}</div>
                  {r?.ok && <div className="text-ok-text">{tl("content.carouselForm.nashli", { title: r.evidence?.title ?? tl("content.carouselForm.tovar") })}{r.evidence?.offers[0]?.price ? ` · ${r.evidence.offers[0].price} ${r.evidence.offers[0].currency ?? ""}` : ""}{r.evidence?.images.length ? tl("content.carouselForm.foto", { length: r.evidence.images.length }) : ""}{r.reused ? tl("content.carouselForm.izKesha") : ""}</div>}
                  {r && !r.ok && <div className="text-bad-text" role="alert">{r.error}</div>}
                  {!r && <div className="text-muted">{tl("content.carouselForm.escheNeProverenaBez")}</div>}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {rd && !rd.ready && (
        <p className="rounded-lg bg-warn/10 px-3 py-2 text-xs text-ink-2">{tl("content.carouselForm.firmennyyStilZapolnenNa", { done: rd.done, required: rd.required, missing: rd.missing.join(", ") || tl("content.carouselForm.dannyh") })}<a className="font-bold text-primary" href={`/content/knowledge?business=${business}`}>{tl("content.carouselForm.zapolnit")}</a></p>
      )}
      {!aiReady && <NotConnected what={tl("content.common.ii")} manualAction={tl("content.carouselForm.knopkaSozdatZadachuSobrat")} />}
      {aiReady && !geminiReady && <p className="rounded-lg bg-stone-2 px-3 py-2 text-xs text-ink-2">{tl("content.carouselForm.kartinkiIiVyklyuchenySlaydy")}</p>}
      {est && aiReady && <p className="text-xs text-muted" data-testid="estimate">{tl("content.carouselForm.ocenkaDo")}<b className="text-ink">{(est.totalCents / 100).toFixed(2)} €</b>{tl("content.carouselForm.tekst", { textCents: (est.textCents / 100).toFixed(2) })}{est.images ? tl("content.carouselForm.kartinkiDo", { images: est.images }) : ""}{tl("content.carouselForm.tochnayaSummaPoyavitsyaNa")}</p>}
      {est && aiReady && est.imagesNote && <p className="text-xs text-warn-text" data-testid="images-note">{tl("content.carouselForm.imagesNote", { note: est.imagesNote })}</p>}
      {error && <p role="alert" className="text-sm font-semibold text-bad-text">{error}</p>}
      <div className="flex flex-col gap-2 sm:flex-row">
        <button disabled={busy || (!request.trim() && !ideaId)} onClick={() => create(!aiReady)} className="btn-primary flex-1">{busy ? tl("content.common.sozdayu") : aiReady ? tl("content.carouselForm.sobratKarusel") : tl("content.carouselForm.sozdatZadachuSobratVruchnuyu")}</button>
        {aiReady && <button disabled={busy || (!request.trim() && !ideaId)} onClick={() => create(true)} className="btn-ghost">{tl("content.carouselForm.sobratVruchnuyu")}</button>}
        <button type="button" disabled={busy} onClick={blank} className="btn-ghost" data-testid="blank-carousel">{busy ? tl("content.carouselForm.sozdayuKaruselEtoNeskolko") : tl("content.carouselForm.pustayaKaruselBezIi")}</button>
      </div>
    </div>
  );
}
