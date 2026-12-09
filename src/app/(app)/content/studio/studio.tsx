"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { NotConnected } from "@/components/ui/not-connected";
import { SelectionBar } from "@/components/ui/selection-bar";
import { DateSections } from "@/components/ui/date-sections";
import { fmtDateTime } from "@/components/ui/datetime";
import { api, errorMessage } from "@/lib/api-client";
import { PoolUploader, type Uploaded } from "@/components/marketing/pool-uploader";
import { CarouselForm, type Handoff, type Preset } from "./carousel-form";
import { PHOTO_TEXT as PT } from "@/lib/content/photo-texts";
import Link from "next/link";
import { t } from "@/i18n";
import { StudioViewer } from "./studio-viewer";
import { BIZ_KEY, BRIEF_KEY, briefWithIdea, formatAfterIdea, mayRestoreDraft, ofBusiness, pickKey, readBiz, readBriefDraft, restorePick } from "@/lib/content/keep-input";

/** `thumb` — small private preview of a pool material (/api/pool/…/thumb); `src` — full view (pool preview or public file). */
type A = { id: string; /** the material's brand; null = «Общее» */ business?: "polar" | "homestory" | null; kind: "image" | "video" | "audio"; key: string; thumb?: string | null; src?: string; description: string | null; transcript: string | null; durationSec: number | null; source: string; createdAt: string; capturedAt?: string | null };
type Idea = { id: string; title: string; format: "story" | "post" | "carousel" | "reel"; hook: string; cta: string; pillar: string; business?: "polar" | "homestory" | null };
type Lang = "lv" | "ru" | "en";

const FORMATS = [
  { id: "story", get label() { return t("content.studio.storis"); }, get hint() { return t("content.studio.kadrov"); } },
  { id: "post", get label() { return t("content.common.post"); }, get hint() { return t("content.studio.kadrPodpis"); } },
  { id: "carousel", get label() { return t("content.common.karusel"); }, get hint() { return t("content.studio.neskolkoSlaydov"); } },
  { id: "reel", label: "Reels", get hint() { return t("content.studio.videoMontazhVoVkladke"); } },
] as const;

export function Studio({ assets: initial, ideas, initialIdea, defaultBusiness = "polar", aiReady = true, slot = null, carousel = null, initialPreset = null, initialSelected = [], initialBrief = "", v2 = false, proposal = null, languages, ideaLanguage, ideaBriefs = null, initialLanguage, handoff = null, formatChosen = false, businessFixed = true, fresh = false }: { /** the link chose the format (calendar slot, «Карусель» tile, style preset): an idea click does not switch it */ formatChosen?: boolean; /** the brand came from the link / header scope; false = header «Все»: the last brand picked here is used */ businessFixed?: boolean; /** `?new=1` («+ Создать»): a clean sheet, nothing restored */ fresh?: boolean; initialLanguage?: Lang; /** home composer hand-off: start at once, long brief from sessionStorage, origin, design */ handoff?: Handoff | null; ideaLanguage?: Lang; /** the idea's brief written for each language (the person may pick another language than the idea's) */ ideaBriefs?: Record<Lang, string> | null; languages?: Partial<Record<"polar" | "homestory", Lang>>; proposal?: { id: string; postId: string | null; count: number } | null; v2?: boolean; initialSelected?: string[]; initialBrief?: string; initialPreset?: string | null; assets: A[]; ideas: Idea[]; initialIdea: Idea | null; defaultBusiness?: "polar" | "homestory"; aiReady?: boolean; slot?: { at: string | null; format: Idea["format"] | null } | null; carousel?: { presets: Preset[]; geminiReady: boolean; voice?: boolean; readiness: Record<string, { ready: boolean; done: number; required: number; missing: string[] }> } | null }) {
  const router = useRouter();
  const [business, setBusiness] = useState<"polar" | "homestory">(defaultBusiness);
  const [assets, setAssets] = useState(initial);
  const [selected, setSelected] = useState<string[]>(initialSelected);
  // audit 09.12 P1-8: the pick lives in this tab (sessionStorage) and per brand; only ids still offered for that brand come back.
  const visibleIds = useCallback((b: "polar" | "homestory", list: A[] = assets) => new Set(list.filter((a) => a.kind !== "audio" && ofBusiness(a, b)).map((a) => a.id)), [assets]);
  const readPick = (b: "polar" | "homestory") => { try { return restorePick(sessionStorage.getItem(pickKey(b)), visibleIds(b)); } catch { return []; } };
  // saving starts on the render after the restore (the first commit still holds the initial values and would overwrite the stored pick)
  const [restored, setRestored] = useState(false);
  /** the home request this studio visit came from (the draft remembers it) */
  const handoffKey = handoff ? (handoff.launch ?? handoff.briefRef ?? null) : null;
  /** F4: the home brief stashed in sessionStorage is put into the brief once per visit (not again on Карусель→Пост→Карусель) */
  const stashDone = useRef(false);
  useEffect(() => {
    // P2-20: header «Все» → the brand last picked here (never silently Polar); then that brand's pick and the brief draft of this tab
    let b = business;
    if (!businessFixed) { try { const last = readBiz(localStorage.getItem(BIZ_KEY)); if (last && last !== b) { b = last; setBusiness(last); if (!langTouched.current) setLanguageRaw(languages?.[last] ?? "lv"); } } catch { /* storage off */ } }
    if (!fresh && !initialSelected.length) { const v = readPick(b); if (v.length) setSelected(v); }
    if (!fresh) {
      try {
        const d = readBriefDraft(sessionStorage.getItem(BRIEF_KEY));
        if (d && mayRestoreDraft(d, { initialBrief, idea: Boolean(initialIdea), proposal: Boolean(proposal), handoff: Boolean(handoff), handoffKey })) { setBrief(d.brief); autoBrief.current = null; if (d.ideaId && ideas.some((i) => i.id === d.ideaId)) setIdeaId(d.ideaId); }
      } catch { /* storage off */ }
    }
    // F2: «+ Создать» (`?new=1`) cleans the sheet once; the flag leaves the address, so a reload / «назад» keeps what he does next
    if (fresh) { try { const u = new URL(window.location.href); if (u.searchParams.has("new")) { u.searchParams.delete("new"); window.history.replaceState(window.history.state, "", u.toString()); } } catch { /* old browser */ } }
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (!restored) return; try { sessionStorage.setItem(pickKey(business), JSON.stringify(selected)); } catch { /* storage off */ } }, [restored, selected, business]);
  const [format, setFormatRaw] = useState<Idea["format"]>(initialIdea?.format ?? slot?.format ?? (proposal ? "post" : "story"));
  const formatTouched = useRef(formatChosen);
  const setFormat = (f: Idea["format"]) => { formatTouched.current = true; setFormatRaw(f); };
  const [language, setLanguageRaw] = useState<Lang>(ideaLanguage ?? initialLanguage ?? languages?.[defaultBusiness] ?? "lv");
  const langTouched = useRef(ideaLanguage !== undefined || initialLanguage !== undefined);
  // another language for an idea: the brief that has not been edited by hand is rebuilt in it (no text of the other language goes to the writer)
  const setLanguage = (l: Lang) => {
    langTouched.current = true;
    if (ideaBriefs && ideaBriefs[language] === brief) { setBrief(ideaBriefs[l]); autoBrief.current = ideaBriefs[l]; }
    setLanguageRaw(l);
  };
  /** Another brand (the language follows it until the person picks one by hand): its own pick comes back (never the other brand's files), the choice is remembered for the next visit. */
  function pickBusiness(b: "polar" | "homestory") {
    if (b === business) return;
    setBusiness(b); if (!langTouched.current) setLanguageRaw(languages?.[b] ?? "lv");
    setSelected(readPick(b));
    try { localStorage.setItem(BIZ_KEY, b); } catch { /* storage off */ }
  }
  const firstBrief = initialBrief || (initialIdea ? t("content.studio.hukPrizyv", { title: initialIdea.title, hook: initialIdea.hook, cta: initialIdea.cta }) : "");
  const [brief, setBrief] = useState(firstBrief);
  /** The text an idea put into the brief while nobody has edited it (that text is the machine's, the next idea may take its place). */
  const autoBrief = useRef<string | null>(initialIdea && (!initialBrief || (ideaBriefs && Object.values(ideaBriefs).includes(initialBrief))) ? firstBrief : null);
  /** After an idea was added to the person's own text: what was added, and how to undo or keep only the idea (his choice, not ours). */
  const [ideaNote, setIdeaNote] = useState<{ title: string; idea: string; appended: boolean; prevBrief: string; prevIdeaId: string | null; keptFormat: Idea["format"] | null; ideaFormat: Idea["format"] } | null>(null);
  /** The person edits the brief (typing, dictation, a hint chip): it is his text from now on. */
  const editBrief = useCallback((next: string | ((cur: string) => string)) => { setBrief(next); autoBrief.current = null; setIdeaNote(null); }, []);
  /** A post was made from this brief: the next visit starts clean. */
  const created = useCallback(() => { try { sessionStorage.removeItem(BRIEF_KEY); sessionStorage.removeItem(pickKey(business)); } catch { /* storage off */ } }, [business]);
  /** audit 09.12 P0-1: an idea never replaces what the person wrote, and never switches a format he picked. */
  function pickIdea(i: Idea) {
    const text = t("content.studio.hukPrizyv", { title: i.title, hook: i.hook, cta: i.cta });
    const m = briefWithIdea(brief, text, autoBrief.current);
    const nextFormat = formatAfterIdea(format, i.format, formatTouched.current);
    const kept = nextFormat !== i.format ? nextFormat : null;
    setIdeaNote(m.mode === "appended" || kept ? { title: i.title, idea: text, appended: m.mode === "appended", prevBrief: brief, prevIdeaId: ideaId, keptFormat: kept, ideaFormat: i.format } : null);
    setBrief(m.brief);
    autoBrief.current = m.mode === "appended" || m.mode === "same" ? null : m.brief;
    setFormatRaw(nextFormat);
    setIdeaId(i.id);
  }
  const [ideaId, setIdeaId] = useState<string | null>(initialIdea?.id ?? null);
  useEffect(() => { if (!restored) return; try { if (brief.trim()) sessionStorage.setItem(BRIEF_KEY, JSON.stringify({ brief, ideaId, src: handoffKey })); else sessionStorage.removeItem(BRIEF_KEY); } catch { /* storage off */ } }, [restored, brief, ideaId]);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Файлы, загруженные за этот заход, встают в сетку в порядке загрузки (1, 2, 3), а не наоборот.
  const uploadedNow = useRef(0);

  const selectedAssets = useMemo(() => selected.map((id) => assets.find((a) => a.id === id)).filter(Boolean) as A[], [selected, assets]);
  // The material and the calendar slot go with the person to the video editor (they used to be dropped on the way).
  // All picked videos, the brand, the language and the brief go along to the montage.
  const pickedVideos = selectedAssets.filter((a) => a.kind === "video");
  // P1-2: the post language is the CAPTIONS language only; the speech language is never guessed from it (the montage start asks / remembers it per brand)
  const reelHref = `/content/video?${[pickedVideos.length ? `asset=${pickedVideos.map((a) => a.id).join(",")}` : "", `biz=${business}`, `capLang=${language}`, brief.trim() ? `brief=${encodeURIComponent(brief.trim().slice(0, 1500))}` : "", slot?.at ? `at=${encodeURIComponent(slot.at)}` : ""].filter(Boolean).join("&")}#from-materials`;
  const needsVideo = format === "reel" && !selectedAssets.some((a) => a.kind === "video");

  function uploaded(u: Uploaded) {
    if (!u.assetId) return;
    const id = u.assetId;
    setAssets((prev) => {
      if (prev.some((x) => x.id === id)) return prev;
      const at = Math.min(uploadedNow.current, prev.length);
      uploadedNow.current += 1;
      const item = { id, business, kind: u.kind === "video" ? "video" : u.kind === "voice" ? "audio" : "image", key: "", thumb: u.kind === "voice" ? null : `/api/pool/${u.materialId}/thumb`, src: u.local, description: null, transcript: null, durationSec: null, source: "web", createdAt: new Date().toISOString() } as A;
      return [...prev.slice(0, at), item, ...prev.slice(at)];
    });
    setSelected((prev) => (prev.includes(id) ? prev : [...prev, id]));
    router.refresh();
  }

  async function create() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const j = await api<{ id: string }>("/api/posts", { method: "POST", body: { format, language, brief, assetIds: selected, ideaId, business, autoGenerate: aiReady, scheduledAt: slot?.at ?? undefined } });
      // Те же фото в другом формате: карточка карусели этой серии больше не нужна (иначе одни и те же фото предложили бы дважды).
      if (proposal) await api("/api/content/photo-post", { method: "PUT", body: { proposalId: proposal.id } }).catch(() => undefined);
      created();
      router.push(`/content/posts/${j.id}`);
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  }

  const ideasHere = ideas.filter((i) => !i.business || i.business === business);
  // only this brand's materials and «Общее» are offered (never a mix of brands)
  const pickable = useMemo(() => assets.filter((a) => a.kind !== "audio" && ofBusiness(a, business)), [assets, business]);
  // grouped by day: when it was added (default, what was just sent) or when it was shot
  const [dateBy, setDateBy] = useState<"added" | "captured">("added");
  const dateOfA = useCallback((a: A) => (dateBy === "captured" ? a.capturedAt ?? a.createdAt : a.createdAt), [dateBy]);
  const byDate = useMemo(() => [...pickable].sort((x, y) => dateOfA(y).localeCompare(dateOfA(x))), [pickable, dateOfA]);
  const clearSel = useCallback(() => setSelected([]), []);
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
      <div className="space-y-4">
        {proposal && (
          <div className="card flex flex-wrap items-center justify-between gap-3 p-4" data-proposal={proposal.id}>
            <span><span className="block font-bold">{PT.proposalTitle}</span><span className="block text-sm text-muted">{PT.proposalLead(proposal.count, Boolean(proposal.postId))}</span></span>
            {proposal.postId && <Link href={`/content/posts/${proposal.postId}`} className="btn-ghost shrink-0">{PT.proposalOpen}</Link>}
          </div>
        )}
        {initialIdea && ideaId === initialIdea.id && (
          <div className="card flex flex-wrap items-center justify-between gap-3 border-primary/40 bg-primary/5 p-4" data-idea-banner>
            <span className="min-w-0">
              <span className="block text-xs font-bold text-primary">Идея из плана · {business === "homestory" ? "HomeStory" : "Polar"} · {FORMATS.find((f) => f.id === format)?.label}</span>
              <span className="block font-bold">{initialIdea.title}</span>
              <span className="block text-sm text-muted">Запрос уже заполнен по идее. Осталось выбрать фото или видео ниже и нажать «Сделать».</span>
            </span>
            <Link href="/content/plan" className="btn-quiet shrink-0">К плану</Link>
          </div>
        )}
        {/* M1 fix: the bot is the main intake, the upload from the device is the reserve path (video > 20 MB without an own Bot API server). */}
        <PoolUploader business={business} businesses={["polar", "homestory"]} onBusiness={pickBusiness} onUploaded={uploaded} />
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-white px-4 py-3 text-sm">
          <span className="text-muted">{t("content.studio.osnovnoyPutTelegramBot")}</span>
          <a href="/content/pool" className="font-bold text-primary">{t("content.studio.vseMaterialy")}</a>
        </div>

        {pickable.length === 0 ? (
          <div className="card space-y-1 p-8 text-center text-sm text-muted">
            <p>{t("content.studio.pokaPustoZagruziteFoto")}</p>
            <p>{t("content.studio.albomStanetOdnoySeriey")}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 text-sm" role="group" aria-label="По какой дате">
              <span className="mr-1 text-muted">По дате</span>
              {(["added", "captured"] as const).map((k) => (
                <button key={k} type="button" onClick={() => setDateBy(k)} aria-pressed={dateBy === k}
                  className={clsx("rounded-full px-3 py-1", dateBy === k ? "bg-ink text-white" : "bg-white text-ink-2 ring-1 ring-line hover:bg-stone-2")}>{k === "added" ? "добавления" : "съёмки"}</button>
              ))}
            </div>
            <DateSections items={byDate} at={(a) => dateOfA(a)} keyOf={(a) => a.id} gridClass="grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-5"
              dayPicked={(xs) => { const n = xs.filter((x) => selected.includes(x.id)).length; return n === 0 ? "none" : n === xs.length ? "all" : "some"; }}
              onPickDay={(xs, on) => setSelected((cur) => on ? [...cur, ...xs.map((x) => x.id).filter((id) => !cur.includes(id))] : cur.filter((id) => !xs.some((x) => x.id === id)))}
              render={(a) => {
              const idx = selected.indexOf(a.id);
              const local = (a as A & { local?: string }).local;
              const src = local ?? a.thumb ?? a.src ?? (a.key ? `/api/files/${a.key}` : "");
              const still = Boolean(!local && a.thumb); // a pool preview is a JPEG even for a video
              return (
                <div className="group relative">
                <button type="button" onClick={() => toggle(a.id)} title={a.description ?? ""}
                  className={clsx("relative block aspect-[4/5] w-full overflow-hidden rounded-lg bg-stone-2 ring-offset-2 transition", idx >= 0 ? "ring-2 ring-primary" : "hover:opacity-90")}>
                  {(a.kind === "image" || (a.kind === "video" && still)) && src && <img src={src} alt={a.description ?? ""} loading="lazy" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} className="h-full w-full object-cover" />}
                  {a.kind === "video" && !still && src && <video src={src.includes("#") ? src : `${src}#t=0.5`} muted playsInline preload="metadata" className="h-full w-full object-cover" />}
                  {a.kind === "video" && <span className="absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5 text-micro font-bold text-white">▶ {a.durationSec ? t("content.studio.s", { durationSec: Math.round(a.durationSec) }) : t("content.studio.video2")}</span>}
                  {a.source === "telegram" && <span className="absolute right-1.5 top-1.5 rounded-full bg-white/90 p-1 text-primary"><Icon name="telegram" className="h-3 w-3" /></span>}
                  {idx >= 0 && <span className="absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-white">{idx + 1}</span>}
                </button>
                <button type="button" onClick={() => setViewing(byDate.findIndex((x) => x.id === a.id))} aria-label="Открыть на весь экран" title="Открыть на весь экран"
                  className="absolute bottom-1.5 right-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"><Icon name="expand" className="h-4 w-4" /></button>
                </div>
              );
              }} />
          </div>
        )}
      </div>

      {viewing !== null && viewing >= 0 && (
        <StudioViewer items={byDate} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} selected={selected} onToggle={toggle} />
      )}

      <SelectionBar count={selected.length} total={pickable.length} onAll={() => setSelected((s) => [...s, ...pickable.map((a) => a.id).filter((id) => !s.includes(id))])} onClear={clearSel}>
        <button type="button" className="btn-primary px-3 lg:hidden" onClick={() => document.getElementById("studio-actions")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Дальше</button>
      </SelectionBar>

      <aside id="studio-actions" className="space-y-4 side-sticky">
        <div className="card space-y-4 p-4">
          <div className="h2">{proposal ? PT.proposalOther : t("content.studio.sdelatIzEtogo")}</div>
          {slot?.at && <p className="rounded-lg bg-primary/10 px-3 py-2 text-xs text-ink-2">{t("content.studio.slotKalendarya")}<b>{fmtDateTime(slot.at, { year: true })}</b>{t("content.studio.poRige")}{slot.format ? t("content.studio.formatPodstavlen") : ""}{t("content.studio.postSozdastsyaChernovikomNa")}</p>}
          {!aiReady && (v2
            ? <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm text-ink-2" data-ai-off>{t("content.studio.iiNePodklyuchenPost")}</p>
            : <NotConnected what={t("content.common.ii")} manualAction={t("content.studio.postSozdaetsyaPustymChernovikom")} />)}
          <div className="grid grid-cols-2 gap-2">
            {FORMATS.map((f) => (
              <button key={f.id} type="button" onClick={() => setFormat(f.id)}
                className={clsx("rounded-[10px] border p-2.5 text-left transition", format === f.id ? "border-primary bg-primary/10" : "border-line hover:bg-stone-2")}>
                <div className="flex items-center gap-1.5 text-sm font-bold"><Icon name={f.id} className="h-4 w-4" />{f.label}</div>
                <div className="text-micro text-muted">{f.hint}</div>
              </button>
            ))}
          </div>
          <div>
            <span className="label">{t("content.studio.biznes")}</span>
            <div className="flex flex-wrap gap-1.5">
              {(["polar", "homestory"] as const).map((b) => (
                <button key={b} type="button" onClick={() => pickBusiness(b)} className={clsx("chip border px-3 py-1.5", business === b ? "border-primary bg-primary text-white" : "border-line bg-white")}>{b === "polar" ? "Polar" : "HomeStory"}</button>
              ))}
            </div>
          </div>
          <div>
            <span className="label">{t("content.studio.yazyk")}</span>
            <div className="flex flex-wrap gap-1.5">
              {(["lv", "ru", "en"] as const).map((l) => (
                <button key={l} type="button" onClick={() => setLanguage(l)} className={clsx("chip border px-3 py-1.5", language === l ? "border-primary bg-primary text-white" : "border-line bg-white")}>{l.toUpperCase()}</button>
              ))}
            </div>
          </div>
          {ideaNote && (
            <div role="status" className="space-y-1.5 rounded-lg bg-primary/10 px-3 py-2 text-xs text-ink-2" data-testid="idea-note">
              {ideaNote.appended && <p>{t("content.wp3.ideaAdded", { title: ideaNote.title })}</p>}
              {ideaNote.keptFormat && <p>{t("content.wp3.formatKept", { mine: FORMATS.find((f) => f.id === ideaNote.keptFormat)?.label ?? "", idea: FORMATS.find((f) => f.id === ideaNote.ideaFormat)?.label ?? "" })} <button type="button" className="font-bold text-primary underline" onClick={() => { setFormat(ideaNote.ideaFormat); setIdeaNote((n) => (n && n.appended ? { ...n, keptFormat: null } : null)); }}>{t("content.wp3.formatTake", { idea: FORMATS.find((f) => f.id === ideaNote.ideaFormat)?.label ?? "" })}</button></p>}
              {ideaNote.appended && (
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" className="chip border border-line bg-white px-2.5 py-1" onClick={() => { setBrief(ideaNote.idea); autoBrief.current = ideaNote.idea; setIdeaNote(null); }}>{t("content.wp3.ideaOnly")}</button>
                  <button type="button" className="chip border border-line bg-white px-2.5 py-1" onClick={() => { setBrief(ideaNote.prevBrief); setIdeaId(ideaNote.prevIdeaId); autoBrief.current = null; setIdeaNote(null); }}>{t("content.wp3.ideaUndo")}</button>
                </div>
              )}
            </div>
          )}
          {carousel && format === "carousel" ? (
            <CarouselForm business={business} language={language} ideaId={ideaId} assetIds={selected} presets={carousel.presets} request={brief} onRequest={editBrief} onCreated={created} stashDone={stashDone} aiReady={aiReady}
              geminiReady={carousel.geminiReady} voice={carousel.voice} readiness={carousel.readiness} scheduledAt={slot?.at} initialPreset={initialPreset ?? undefined} handoff={handoff} />
          ) : (
            <>
          <div>
            <label className="label" htmlFor="brief">{t("content.studio.brif")}</label>
            <textarea id="brief" value={brief} onChange={(e) => editBrief(e.target.value)} rows={4} className="input resize-y"
              placeholder={t("content.studio.oChemPostSobytie")} />
          </div>
          <div className="text-xs text-muted">{t("content.studio.vybranoMaterialov")}<b className="text-ink">{selected.length}</b>{needsVideo && <span className="text-warn-text">{t("content.studio.dlyaReelsVyberiteVideo")}</span>}</div>
          {format === "reel" && (
            <div className="space-y-1">
              <Link href={reelHref} aria-disabled={needsVideo} className={clsx("btn-primary block w-full text-center", needsVideo && "pointer-events-none opacity-50")} data-testid="reel-claude">{t("content.wp3.reelNext")}</Link>
              <p className="text-xs text-muted">{t("content.studio.montageClaudeHint")}</p>
            </div>
          )}
          {error && <p role="alert" className="text-sm font-semibold text-bad-text">{error}</p>}
          {/* ui.owner_v2: пустой «черновик вручную» не на главном пути — он под «Ещё»; главный путь — «Пост из фото». */}
          {format === "reel" ? null : v2 && !aiReady ? (
            <details className="rounded-lg border border-line px-3 py-2">
              <summary className="cursor-pointer text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">{t("content.studio.esche")}</summary>
              <button disabled={busy || needsVideo} onClick={create} className="btn-ghost mt-2 w-full">{busy ? t("content.common.sozdayu") : t("content.studio.chernovikVruchnuyu")}</button>
            </details>
          ) : (
            <button disabled={busy || needsVideo} onClick={create} className="btn-primary w-full">
              {busy ? t("content.common.sozdayu") : aiReady ? t("content.studio.sgenerirovat") : t("content.studio.sozdatChernovikVruchnuyu")}
            </button>
          )}
            </>
          )}
        </div>

        {ideasHere.length > 0 && (
          <div className="card p-4">
            <div className="h2 mb-2">{t("content.studio.ideiIzPleybuka")}</div>
            <div className="max-h-72 space-y-1 overflow-auto pr-1">
              {ideasHere.map((i) => (
                <button key={i.id} type="button" onClick={() => pickIdea(i)} aria-pressed={ideaId === i.id}
                  className={clsx("block w-full rounded-lg px-2.5 py-2 text-left text-sm hover:bg-stone-2", ideaId === i.id && "bg-primary/10")}>
                  <span className="font-bold">{i.title}</span>
                  <span className="ml-1.5 text-xs text-muted">{FORMATS.find((f) => f.id === i.format)?.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
