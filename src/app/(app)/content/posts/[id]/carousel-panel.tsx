"use client";
/**
 * Carousel workspace (SA carousel-workspace.tsx, «review/edit workspace»): one screen with «Просмотр / Правка», the strip of slides with
 * their roles, a large slide with ← / →, the panel «Этот слайд / О версии» (review) or «Текст / Оформление / Фон / Доработать с ИИ»
 * (edit), and the bar pinned to the bottom with the one main action (save edits / ask the AI / send for approval / publish / ZIP),
 * undo / redo of slide edits, ZIP and «Попросить изменить». Version picker in the header, «⋯» with single-slide files and the
 * danger zone, a read-only banner for a past version, the «Утверждено → следующий шаг» moment, the full-screen viewer.
 * While a carousel is being made the page is SA's creation screen (stages, percent, ETA, «Остановить?», «Остановлено», errors).
 * Panel features stay: quality checks and the «Стоп» rule for approval, approvals in «Решения», versions compare/restore,
 * the layer editor, slide picture source (brand photo rules), cost, alt texts.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage, ApiError } from "@/lib/api-client";
import { ConfirmDialog } from "@/components/ui/confirm";
import { Dialog } from "@/components/ui/dialog";
import { fmtWhen } from "@/components/content/post-when";
import { WhenPicker, initialPlan, planCheck, planSpec, confirmLabel, channelsNote, stickerOf, storyMargins, type WhenPlan } from "@/components/content/series/when-picker";
import { t } from "@/i18n";
import { elementName } from "@/lib/content/editor/element-name";
import { formatLabel, statusLabel, templateLabel, roleLabel, slideSourceLabel, reasonLabel, provenanceLabel, tabLabel, versionSourceLabel, versionNoteLabel, slideBadgeLabel } from "@/components/content/carousel/labels";
import type { GenProgress } from "@/lib/content/carousel/progress";
import { formatAspect, type CanvasFormat } from "@/lib/content/carousel/format";
import type { Dna } from "@/lib/content-core/carousel-design/dna/types";
import { GenerationLive, GenerationStopped, GenerationFailed } from "@/components/content/carousel/generation-screen";
import { CarouselViewer, type ViewerSlide } from "@/components/content/carousel/carousel-viewer";
import { SlidePhotoPicker } from "@/components/content/carousel/slide-photo-picker";
import { DesignGallery } from "@/components/content/carousel/design-gallery";
import { StyleBlock } from "@/components/content/carousel/style-block";
import { useLayoutEditor, EditorCanvas, TextPane, LookPane, BackgroundPane } from "@/components/content/carousel/layout-editor";
import { layerLabel } from "@/components/content/carousel/labels";
import { isCaptionDirty, primaryKind, tagsText } from "./caption-dirty";

type Issue = { code: string; label: string; detail: string; slide?: number };
type Slide = ViewerSlide & { copy: { headline: string; body: string; kicker?: string; accent?: string; cta?: string } };
type Version = { version: number; source: string; instruction: string | null; createdAt: string; headline: string; slides: number; outputAssetIds: string[] };
type Detail = {
  manualTaskId: string | null; manualReason: string | null;
  post: { id: string; business: "polar" | "homestory"; status: string; caption: string; hashtags: string[]; language: string; currentVersion: number; error: string | null; outputAssetIds: string[]; brief: string; scheduledAt: string | null; format: CanvasFormat; seriesId?: string | null; storySticker?: { link?: string; note?: string } | null; quality: { pass: boolean; blocks: Issue[]; warns: Issue[] } | null };
  composition: { slides: Slide[] } | null;
  urls: Record<string, string>; progress: GenProgress; ratings: { slide: number; sentiment: string; reasons: string[] }[];
  alts: string[]; notes: (string | null)[]; sources?: ("photo" | "ai" | "design")[];
  versions: Version[];
  spent: { cents: number; runs: number }; estimate: { totalCents: number };
  events: { type: string; phase: string | null; message: string; at?: string }[];
  compare: { captionChanged: boolean; slides: { slide: number; changed: boolean; a?: { headline: string; body: string }; b?: { headline: string; body: string } }[] } | null;
  design?: { mode: "style" | "unique" | "template"; template?: string; variant?: number; archetype?: string | null } | null;
};
type Mode = "review" | "edit";
type EditTab = "text" | "look" | "bg" | "ai";
type Draft = Record<number, { headline: string; body: string }>;
const REASONS = ["hard-to-read", "stripes", "stock-look", "product-distorted", "too-much-text", "wrong-colours", "dull", "wrong-font", "overlap"] as const;
/** The server redraws every slide of a design switch; past this the page stops waiting (the work may still finish). */
const DESIGN_TIMEOUT_MS = 120_000;
const eur = (c: number) => `${(c / 100).toFixed(2)} €`;
const momentKey = (id: string, v: number) => `gp:carousel-moment:${id}:${v}`;
type Moment = { kind: "approved" | "submitted"; when?: string | null };
function readMoment(id: string, v: number): Moment | null {
  try { const raw = sessionStorage.getItem(momentKey(id, v)); const m = raw ? JSON.parse(raw) as Moment & { at: number } : null; return m && Date.now() - m.at < 10 * 60_000 ? m : null; } catch { return null; }
}
function writeMoment(id: string, v: number, m: Moment) { try { sessionStorage.setItem(momentKey(id, v), JSON.stringify({ ...m, at: Date.now() })); } catch { /* the status itself still shows */ } }

/** A button that opens a small floating panel; closes on Escape or an outside click and returns focus to the button (SA `Pop`). */
function Pop({ label, trigger, children, testid }: { label: string; trigger: ReactNode; children: (close: () => void) => ReactNode; testid?: string }) {
  const [open, setOpen] = useState(false);
  // round 2: a menu near the bottom of the window (or above the sticky action bar) opens upwards instead of being covered
  const [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const r = root.current?.getBoundingClientRect();
    if (r) setUp(window.innerHeight - r.bottom < 380 && r.top > window.innerHeight - r.bottom);
    const down = (e: PointerEvent) => { if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); root.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="relative" ref={root}>
      <button type="button" className="btn-ghost inline-flex min-h-[44px] items-center gap-1.5" aria-label={label} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid={testid}>{trigger}</button>
      {open && <div className={clsx("absolute right-0 z-40 max-h-[70vh] min-w-[260px] max-w-[min(92vw,340px)] overflow-auto rounded-2xl border border-line bg-white p-2 shadow-pop", up ? "bottom-[calc(100%+8px)]" : "top-[calc(100%+8px)]")}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

export function CarouselPanel({ postId, files: _files, aiReady, editor = false, canApprove = true, scheduledAt: _scheduledAt = null, back, canSetDesign = false, title: pageTitle, slotAt = null, packageReady = false }: {
  postId: string; files: Record<string, string>; aiReady: boolean; editor?: boolean; canApprove?: boolean; scheduledAt?: string | null; back?: { href: string; label: string }; /** SA canSet: owner / manager may make a look the brand's default. */ canSetDesign?: boolean;
  /** The post's human name (idea title / caption's first line, `namedPostTitle`) — never the raw request. */
  title?: string;
  /** The brand's nearest free time: the default moment of «Когда выпустить?». */
  slotAt?: string | null;
  /** «Скачать пакет для ручной публикации» in «⋯». */
  packageReady?: boolean;
}) {
  const router = useRouter();
  const backLink = back ?? { href: "/content/plan", label: t("content.postPage.plan") };
  const [d, setD] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("review");
  const [tab, setTab] = useState<EditTab>("text");
  const [reviewTab, setReviewTab] = useState<"slide" | "about">("slide");
  const [index, setIndex] = useState(0);
  const [viewVersion, setViewVersion] = useState<number | null>(null);
  const [viewer, setViewer] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [nowOpen, setNowOpen] = useState(false);
  const [redoOpen, setRedoOpen] = useState(false);
  // «Текст поста» (caption + hashtags) edited here: part of the unsaved changes (round 2 data loss — «Одобрить» used to approve the old text)
  const [cap, setCap] = useState<{ caption: string; tags: string } | null>(null);
  const [capState, setCapState] = useState<"idle" | "saving" | "saved">("idle");
  const capTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The version the last load saw (a save right after another one must not send a stale base version). */
  const verRef = useRef(0);
  const [instr, setInstr] = useState("");
  const [aiScope, setAiScope] = useState<"slide" | "all">("slide");
  const [cmp, setCmp] = useState<[number, number] | null>(null);
  const [designing, setDesigning] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [moment, setMoment] = useState<Moment | null>(null);
  const [rate, setRate] = useState<{ sentiment: "good" | "bad" | null; reasons: string[] }>({ sentiment: null, reasons: [] });
  // slide text edits: drafts per slide with undo / redo (SA layout editor history; the panel edits text, the layer editor edits layers)
  const [hist, setHist] = useState<{ stack: Draft[]; at: number }>({ stack: [{}], at: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef(false);
  // SA conflict: another tab / the AI / a colleague saved a version meanwhile; the slide text drafts stay and can be put on the latest version
  const [conflict, setConflict] = useState(false);
  const keepDrafts = useRef(false);

  /** The loaded current version, or null when the load failed. */
  const load = useCallback(async (): Promise<number | null> => {
    try { const x = await api<Detail>(`/api/content/carousel/${postId}${cmp ? `?compare=${cmp[0]}..${cmp[1]}` : ""}`); verRef.current = x.post.currentVersion; setD(x); return x.post.currentVersion; } catch (e) { setErr(errorMessage(e)); return null; }
  }, [postId, cmp]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (d?.post.status !== "generating") return;
    timer.current = setTimeout(() => void load(), 2500);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [d, load]);
  useEffect(() => { if (d) setMoment(readMoment(postId, d.post.currentVersion)); }, [d?.post.currentVersion, postId]); // eslint-disable-line react-hooks/exhaustive-deps

  const drafts = hist.stack[hist.at]!;
  const slides = d?.composition?.slides ?? [];
  const count = slides.length;
  const slide = slides[index];
  const draftOf = (i: number) => drafts[i] ?? { headline: slides[i]?.copy.headline ?? "", body: slides[i]?.copy.body ?? "" };
  const formDirty = Object.entries(drafts).filter(([i, v]) => slides[+i] && (v.headline !== slides[+i]!.copy.headline || v.body !== slides[+i]!.copy.body)).map(([i]) => +i);
  const setDraft = (i: number, v: { headline: string; body: string }) => setHist((h) => ({ stack: [...h.stack.slice(0, h.at + 1), { ...h.stack[h.at], [i]: v }].slice(-60), at: Math.min(h.at + 1, 59) }));
  const resetDrafts = () => setHist({ stack: [{}], at: 0 });
  useEffect(() => { if (keepDrafts.current) { keepDrafts.current = false; return; } resetDrafts(); }, [d?.post.currentVersion]);
  // SA «Правка»: the slide on the stage is the editable layout (drag, size, colour, background), all slides saved as one version.
  // Without the slide editor (flag `content.editor` or rights) the text form below stands in, also saved as one version.
  const ed = useLayoutEditor({ postId, version: d?.post.currentVersion ?? 0, slideIndex: index, enabled: editor && mode === "edit" && Boolean(d?.post.outputAssetIds.length), onSaved: () => void load() });
  const canvasMode = editor && Boolean(ed.layout);
  const dirty = canvasMode ? ed.dirty : formDirty;
  const capDirty = isCaptionDirty(cap, d?.post ?? null);
  /** Unsaved changes of the post: slides AND the caption («Текст поста»). While any are there the main button is «Сохранить правки». */
  const anyDirty = dirty.length > 0 || capDirty;
  const undo = () => (canvasMode ? ed.undo() : setHist((h) => ({ ...h, at: Math.max(0, h.at - 1) })));
  const redo = () => (canvasMode ? ed.redo() : setHist((h) => ({ ...h, at: Math.min(h.stack.length - 1, h.at + 1) })));
  const canUndo = canvasMode ? ed.canUndo : hist.at > 0;
  const canRedo = canvasMode ? ed.canRedo : hist.at < hist.stack.length - 1;
  useEffect(() => { const r = d?.ratings.find((x) => x.slide === index + 1); setRate(r ? { sentiment: r.sentiment as "good" | "bad", reasons: r.reasons } : { sentiment: null, reasons: [] }); }, [d?.ratings, index]);
  useEffect(() => { if (index >= count && count) setIndex(0); }, [count, index]);

  /** true — the server took it. */
  async function act(body: Record<string, unknown>, ok: string): Promise<boolean> {
    if (inflight.current) return false;
    inflight.current = true;
    const isDesign = body.action === "design";
    setBusy(true); setErr(null); setMsg(null); setConflict(false);
    if (isDesign) { setDesigning(String(body.choice)); setSlow(false); }
    const ctrl = new AbortController();
    const abort = setTimeout(() => ctrl.abort(), isDesign ? DESIGN_TIMEOUT_MS : 600_000);
    const hint = isDesign ? setTimeout(() => setSlow(true), 8000) : null;
    let done = false;
    try { await api(`/api/content/carousel/${postId}`, { method: "POST", body, signal: ctrl.signal }); setMsg(ok); await load(); done = true; }
    catch (e) {
      if ((e as { name?: string })?.name === "AbortError") { setErr(t("content.design.timeout")); await load(); }
      else { setErr(errorMessage(e)); if (e instanceof ApiError && e.status === 409 && e.code === "version_conflict" && body.action === "edits") setConflict(true); }
    }
    clearTimeout(abort); if (hint) clearTimeout(hint);
    inflight.current = false; setDesigning(null); setSlow(false); setBusy(false);
    return done;
  }
  async function postCall(method: "POST" | "DELETE", body: Record<string, unknown> | undefined, ok: string): Promise<boolean> {
    setBusy(true); setErr(null); setMsg(null);
    let done = false;
    try { await api(`/api/posts/${postId}`, { method, body }); setMsg(ok); await load(); router.refresh(); done = true; } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
    return done;
  }

  /** Saves «Текст поста» as a new version; true when nothing is left to save. Typing during the save is kept as the next draft. */
  async function saveCaption(): Promise<boolean> {
    const post = d?.post;
    if (!post || !cap || !isCaptionDirty(cap, post)) return true;
    const sent = cap;
    setCapState("saving");
    const hashtags = sent.tags.split(/\s+/).filter(Boolean).map((x) => (x.startsWith("#") ? x : `#${x}`));
    const ok = await act({ action: "caption", caption: sent.caption, hashtags, version: verRef.current || post.currentVersion }, t("content.cw.captionSaved"));
    setCapState(ok ? "saved" : "idle");
    if (ok) setCap((c) => (c && c.caption === sent.caption && c.tags === sent.tags ? null : c));
    return ok;
  }

  // keys: ← / → between slides (not while typing or with a window open), Ctrl+Z / Ctrl+Shift+Z for slide edits
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (viewer || galleryOpen || publishOpen || document.querySelector("[data-modal-layer]")) return;
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable;
      if (mode === "edit" && canvasMode && ed.onKey(e)) return;
      if (mode === "edit" && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !typing) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (typing || el.closest("[role=tablist],[role=radiogroup]") || !count) return;
      if (e.key === "ArrowLeft") setIndex((v) => (v - 1 + count) % count);
      if (e.key === "ArrowRight") setIndex((v) => (v + 1) % count);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });
  // unsaved slide edits: the browser asks before the tab closes
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [anyDirty]);
  // the caption saves itself a moment after typing stops (and on leaving the field) — only when no slide edits wait, so a new version
  // never resets slide drafts; with slide edits it is saved together with them by «Сохранить правки»
  useEffect(() => {
    if (capTimer.current) clearTimeout(capTimer.current);
    if (!capDirty || dirty.length) return;
    capTimer.current = setTimeout(() => void saveCaption(), 2500);
    return () => { if (capTimer.current) clearTimeout(capTimer.current); };
  }, [cap, capDirty, dirty.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // the stage is fitted above the sticky action bar (hooks stay above the early returns)
  const stageRef = useRef<HTMLDivElement>(null), barRef = useRef<HTMLDivElement>(null);
  const [w0, h0] = formatAspect(d?.post.format ?? "4:5").split("/").map((x) => Number(x.trim()));
  const stageFit = useStageFit(stageRef, barRef, (w0 || 4) / (h0 || 5), `${mode}-${d?.post.format}-${d?.post.outputAssetIds.length ? 1 : 0}`);

  // round 3: «Одобрить и запланировать» of a post card on «Сегодня» / «Ждут меня» lands here with `?approve=1` and opens THIS window —
  // one way to approve a post, with its own channels and time (the card used to approve for Instagram only, at a time nobody chose)
  const askedApprove = useRef<boolean | null>(null);
  useEffect(() => {
    if (askedApprove.current === null) askedApprove.current = new URLSearchParams(window.location.search).get("approve") === "1";
    if (!askedApprove.current || !d) return;
    askedApprove.current = false;
    const x = d.post;
    if (canApprove && x.outputAssetIds.length > 0 && x.quality?.pass && !["generating", "approved", "scheduled", "publishing", "published"].includes(x.status)) setPublishOpen(true);
    try { const url = new URL(window.location.href); url.searchParams.delete("approve"); window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`); } catch { /* only the address */ }
  }, [d, canApprove]);

  if (!d) return <div className="card p-6 text-sm text-muted" role="status">{err ?? t("content.cw.loading")}</div>;
  const p = d.post, q = p.quality, generating = p.status === "generating";
  const hasSlides = p.outputAssetIds.length > 0;
  const locked = ["scheduled", "publishing", "published"].includes(p.status);
  const planned = ["approved", "scheduled"].includes(p.status);
  const lastAt = d.events.reduce((m, e) => Math.max(m, e.at ? Date.parse(e.at) : 0), 0);
  const stale = generating && lastAt > 0 && Date.now() - lastAt > 6 * 60_000;
  const format = p.format;

  // ---------------------------------------------------------------- WP4: creation screen (no slides yet)
  if (!hasSlides) {
    return (
      <section className="space-y-4" data-testid="carousel-panel">
        {err && <p role="alert" className="text-sm font-semibold text-bad-text">{err}</p>}
        {generating && !stale && <GenerationLive progress={d.progress} format={format} busy={busy} onStop={() => void act({ action: "cancel" }, t("content.gen.stopped"))} />}
        {stale && <div className="card space-y-3 p-5"><p className="text-sm">{t("content.cw.stale")}</p><button className="btn-primary" disabled={busy} onClick={() => void act({ action: "regenerate" }, t("content.cw.restarting"))} data-testid="carousel-restart">{t("content.gen.createAgain")}</button></div>}
        {!generating && d.manualTaskId && <p className="card p-4 text-sm" role="status">{t("content.cw.manual", { why: d.manualReason === "no_key" ? t("content.cw.manualNoKey") : t("content.cw.manualHuman") })} <Link href={`/tasks/${d.manualTaskId}`} className="font-bold text-primary">{t("content.cw.manualFill")}</Link></p>}
        {!generating && !d.manualTaskId && d.progress.ended === "cancelled" && <GenerationStopped postId={postId} request={p.brief} busy={busy} back={backLink} onRestart={() => void act({ action: "regenerate", manual: !aiReady || undefined }, t("content.cw.restarting"))} />}
        {!generating && !d.manualTaskId && d.progress.ended !== "cancelled" && <GenerationFailed postId={postId} error={p.error ?? t("content.gen.failedUnknown")} busy={busy} onRestart={() => void act({ action: "regenerate", manual: !aiReady || undefined }, t("content.cw.restarting"))} />}
      </section>
    );
  }

  // ---------------------------------------------------------------- WP5: workspace
  const past = viewVersion !== null && viewVersion !== p.currentVersion ? d.versions.find((v) => v.version === viewVersion) ?? null : null;
  const readOnly = Boolean(past);
  const outIds = past ? past.outputAssetIds : p.outputAssetIds;
  const urls = outIds.map((id) => d.urls[id] ?? null);
  const running = generating; // a revision / redesign is being made: nothing may approve or edit the version on screen
  const editing = mode === "edit" && !readOnly && !running && !locked;
  const title = pageTitle || slides[0]?.copy.headline || t("content.cw.untitled");
  const statusText = statusLabel(p.status);
  const go = (delta: number) => count && setIndex((v) => (v + delta + count) % count);
  const designName = !d.design || d.design.mode === "style" ? t("content.dg.styleName") : d.design.mode === "template" ? templateLabel(d.design.template ?? "") : t("content.dg.uniqueNow", { n: d.design.variant ?? 1 });
  const currentKey = !d.design || d.design.mode === "style" ? "style" : d.design.mode === "template" ? d.design.template ?? "style" : "unique";
  const blocked = !q?.pass;

  /** All edited slides as ONE version (SA «Сохранить как новую версию»). */
  async function saveEdits() {
    // slides first (a new version resets slide drafts, never the caption draft), then the caption on the version that came back
    if (dirty.length) {
      if (canvasMode) await ed.save();
      else {
        const edits = dirty.map((i) => ({ slide: i + 1, patch: { headline: drafts[i]!.headline, body: drafts[i]!.body } }));
        if (!(await act({ action: "edits", edits, version: p.currentVersion }, t("content.cw.savedVersion")))) return;
        resetDrafts();
      }
    }
    if (capDirty) await saveCaption();
  }
  async function askAi() {
    if (instr.trim().length < 2) return;
    const ok = await act({ action: "revise", instruction: instr, ...(aiScope === "slide" ? { slide: index + 1 } : {}), manual: !aiReady || undefined }, aiReady ? t("content.cw.aiStarted") : t("content.cw.aiHuman"));
    if (ok) { setInstr(""); setMode("review"); window.scrollTo({ top: 0 }); }
  }
  async function submit() {
    if (await act({ action: "submit" }, t("content.cw.submitted"))) { writeMoment(postId, p.currentVersion, { kind: "submitted" }); setMoment({ kind: "submitted" }); }
  }
  const applyVariant = async (dna: Dna) => act({ action: "design", choice: "variant", dna }, t("content.cs.applied"));

  // the one main action of the bar (SA: depends on what the person is doing right now)
  type Primary = { label: string; onClick?: () => void; disabled?: boolean; testid: string };
  let primary: Primary;
  let zipPrimary = false;
  const kind = primaryKind({ readOnly, running, slidesDirty: dirty.length > 0, captionDirty: capDirty, aiTab: editing && tab === "ai", planned: locked || planned, canApprove, pending: p.status === "pending_approval" });
  if (kind === "readonly") primary = { label: t("content.cw.needCurrent"), disabled: true, testid: "cw-primary-readonly" };
  else if (kind === "running") primary = { label: t("content.cw.running"), disabled: true, testid: "cw-primary-running" };
  else if (kind === "save") primary = { label: busy ? t("content.cw.saving") : t("content.cw.saveEdits"), onClick: () => void saveEdits(), disabled: busy || ed.saving || (dirty.length > 0 && (canvasMode ? ed.errors.length > 0 : dirty.some((i) => !drafts[i]!.headline.trim()))), testid: "cw-primary-save" };
  else if (kind === "ai") primary = { label: aiReady ? t("content.cw.askAi") : t("content.cw.toHuman"), onClick: () => void askAi(), disabled: busy || instr.trim().length < 2, testid: "cw-primary-ai" };
  else if (kind === "zip") { zipPrimary = true; primary = { label: t("content.cw.zip"), onClick: () => { window.location.href = `/api/content/carousel/${postId}/export?kind=zip`; }, testid: "cw-primary-zip" }; }
  else if (kind === "approve") primary = { label: t("content.cw.publish"), onClick: () => setPublishOpen(true), disabled: busy || blocked, testid: "cw-primary-publish" };
  else if (kind === "waiting") primary = { label: t("content.cw.waitingDecision"), disabled: true, testid: "cw-primary-waiting" };
  else primary = { label: t("content.cw.submit"), onClick: () => void submit(), disabled: busy || blocked, testid: "cw-primary-submit" };

  const stateLine = readOnly ? t("content.cw.stateViewing", { v: viewVersion ?? 0 })
    : running ? t("content.cw.stateRunning")
    : dirty.length ? t("content.cw.stateDirty", { n: dirty.length })
    : capDirty ? t("content.cw.stateCaptionDirty")
    : editing && tab === "ai" ? t("content.cw.stateAi")
    : p.status === "published" ? t("content.cw.statePublished", { v: p.currentVersion })
    : p.status === "scheduled" ? t("content.cw.stateScheduled", { v: p.currentVersion, when: p.scheduledAt ? fmtWhen(p.scheduledAt) : "" })
    : p.status === "approved" ? t("content.cw.stateApproved", { v: p.currentVersion })
    : p.status === "pending_approval" ? t("content.cw.statePending", { v: p.currentVersion })
    : t("content.cw.stateReview", { v: p.currentVersion });

  const showMoment = moment && !readOnly && !running;
  const aspect = formatAspect(format);
  const fallbackWidth = format === "9:16" ? "min(100%, 420px, max(240px, calc((100dvh - 470px) * 0.5625)))" : format === "1:1" ? "min(100%, 540px, max(300px, calc(100dvh - 470px)))" : "min(100%, 540px, max(300px, calc((100dvh - 470px) * 0.8)))";
  // SA fits the stage to the viewport: the whole slide and its ‹ › row stay above the sticky action bar (a 1568×783 laptop included).
  const stageWidth = stageFit ? `min(100%, ${format === "9:16" ? 420 : 540}px, ${stageFit}px)` : fallbackWidth;

  return (
    <article className="space-y-4" data-testid="carousel-panel" data-mode={editing ? "edit" : "review"} data-canvas={format}>
      {/* header: brand + status, title, version picker, «⋯» */}
      <header className="card sticky top-14 z-30 flex flex-wrap items-center gap-3 px-4 py-2.5">
        <div className="min-w-[min(280px,100%)] flex-1">
          <p className="flex items-center gap-2 text-xs text-muted"><span>{p.business === "polar" ? "Polar" : "HomeStory"}</span>
            <span className={clsx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 font-semibold", running ? "bg-primary/10 text-primary" : planned || p.status === "published" ? "bg-ok/10 text-ok-text" : "bg-stone-2 text-ink-2")} data-testid="cw-status"><i className="h-1.5 w-1.5 rounded-full bg-current" />{running ? t("content.cw.status.revising") : statusText}</span>
            <span>{formatLabel(format)}</span>
          </p>
          {/* round 3: the page already shows the post's name as its title — once is enough */}
          {!pageTitle && <h2 className="line-clamp-2 break-words text-lg font-bold" title={title}>{title}</h2>}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {/* the design is changed for the whole carousel in one click from the header (SA: the template switch sits on the workspace, not inside a tab) */}
          {!readOnly && !locked && (
            <button type="button" className="btn-ghost min-h-[40px] max-w-[220px] px-3 text-sm" disabled={busy || running || dirty.length > 0}
              title={dirty.length > 0 ? t("content.le.saveFirst") : t("content.cw.changeDesign")} onClick={() => setGalleryOpen(true)} data-testid="cw-design-header">
              <span className="truncate"><span className="hidden sm:inline">{t("content.design.title")}: </span><b>{designName}</b> ▾</span>
            </button>
          )}
          <Pop label={t("content.cw.versionPicker")} testid="cw-versions" trigger={<><span className="hidden sm:inline">{t("content.cw.version")} </span><b>{viewVersion ?? p.currentVersion}</b> ▾</>}>
            {(close) => (
              <div role="radiogroup" aria-label={t("content.cw.versionPicker")} className="grid gap-0.5">
                {d.versions.map((v) => (
                  <button key={v.version} type="button" role="radio" aria-checked={(viewVersion ?? p.currentVersion) === v.version} onClick={() => { close(); if (!dirty.length || window.confirm(t("content.cw.leaveAsk"))) { setViewVersion(v.version === p.currentVersion ? null : v.version); setIndex(0); } }}
                    className={clsx("flex min-h-[44px] w-full flex-col items-start rounded-xl px-3 py-1.5 text-left text-sm hover:bg-stone-2", (viewVersion ?? p.currentVersion) === v.version && "bg-primary/10")}>
                    <b>v{v.version}{v.version === p.currentVersion ? ` · ${t("content.cw.current")}` : ""}</b>
                    <span className="w-full truncate text-xs text-muted">{versionSourceLabel(v.source)} · {v.instruction ? versionNoteLabel(v.instruction) : v.headline}</span>
                  </button>
                ))}
              </div>
            )}
          </Pop>
          <Pop label={t("content.cw.more")} testid="cw-more" trigger={<span aria-hidden>⋯</span>}>
            {(close) => (
              <div className="grid" role="menu">
                {/* «Выложить сейчас» (with its confirmation) — the main step stays «Одобрить и запланировать» in the bar */}
                {canApprove && !locked && <button type="button" role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-left text-sm hover:bg-stone-2 disabled:opacity-40" disabled={busy || running || blocked || anyDirty || readOnly} title={anyDirty ? t("content.le.saveFirst") : undefined} onClick={() => { close(); setNowOpen(true); }} data-testid="cw-now">{t("content.editor.opublikovatSeychas")}</button>}
                {planned && canApprove && <button type="button" role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-left text-sm hover:bg-stone-2" disabled={busy} onClick={() => { close(); void postCall("POST", { action: "unschedule" }, t("content.editor.snyatoSRaspisaniya")); }}>{t("content.editor.snyatSRaspisaniya")}</button>}
                {editor && !readOnly && <Link role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-sm hover:bg-stone-2" href={`/content/posts/${postId}/editor`} data-testid="open-editor">{t("content.cw.openLayers")}</Link>}
                <Link role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-sm hover:bg-stone-2" href="/decisions">{t("content.cw.decisions")}</Link>
                <div className="mx-1 my-1.5 h-px bg-line" aria-hidden />
                <p className="px-3 pb-0.5 text-xs text-muted">{t("content.cw.formats")}</p>
                {/* round 3: «Скачать слайды» (all slides in one file) lives here, not as a «ZIP» button in the bar */}
                {!zipPrimary && <a role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-sm hover:bg-stone-2" href={`/api/content/carousel/${postId}/export?kind=zip`} data-testid="cw-zip">{t("content.cw.zip")}</a>}
                <a role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-sm hover:bg-stone-2" href={`/api/content/carousel/${postId}/export?kind=png&slide=${index + 1}`}>{t("content.cw.slideFile", { n: index + 1, f: "PNG" })}</a>
                <a role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-sm hover:bg-stone-2" href={`/api/content/carousel/${postId}/export?kind=jpeg&slide=${index + 1}`}>{t("content.cw.slideFile", { n: index + 1, f: "JPEG" })}</a>
                {packageReady && <a role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-sm hover:bg-stone-2" href={`/api/content/posts/${postId}/package?download=1`} download data-testid="cw-package">{t("content.postPage.package")}</a>}
                <div className="mx-1 my-1.5 h-px bg-line" aria-hidden />
                <button type="button" role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-left text-sm hover:bg-stone-2 disabled:opacity-40" disabled={busy || locked || running} onClick={() => { close(); setRedoOpen(true); }}>{t("content.carouselPanel.sdelatZanovo")}</button>
                {!locked && <button type="button" role="menuitem" className="flex min-h-[44px] items-center rounded-xl px-3 text-left text-sm hover:bg-bad/5 hover:text-bad-text focus-visible:text-bad-text" disabled={busy} onClick={() => { close(); setDelOpen(true); }} data-testid="cw-delete">{t("content.common.udalit")}</button>}
                {locked && <p className="px-3 py-1 text-xs text-muted">{t("content.editor.chtobyUdalitSnachalaSnimite")}</p>}
              </div>
            )}
          </Pop>
        </div>
      </header>

      {running && <GenerationLive compact progress={d.progress} format={format} busy={busy} onStop={() => void act({ action: "cancel" }, t("content.gen.stopped"))} />}
      {stale && <p className="rounded-lg bg-warn/10 px-3 py-2 text-sm">{t("content.cw.stale")} <button className="font-bold text-primary" onClick={() => void act({ action: "regenerate" }, t("content.cw.restarting"))} data-testid="carousel-restart">{t("content.gen.createAgain")}</button></p>}
      {readOnly && (
        <p className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-stone-2 px-4 py-2.5 text-sm" role="status" data-testid="cw-readonly">
          <span>{t("content.cw.readOnly", { v: viewVersion ?? 0 })}</span>
          <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setViewVersion(null)}>{t("content.cw.openCurrent")}</button>
          {!locked && <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={busy} onClick={() => void act({ action: "restore", version: viewVersion }, t("content.cw.restored", { v: viewVersion ?? 0 })).then((ok) => { if (ok) setViewVersion(null); })}>{t("content.cw.restore")}</button>}
          <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => { setCmp([viewVersion!, p.currentVersion]); setReviewTab("about"); setMode("review"); }}>{t("content.cw.compare")}</button>
        </p>
      )}
      {p.error && !running && p.status !== "failed" && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm"><b>{t("content.cw.whatHappened")}</b> {p.error}</p>}
      {err && <p role="alert" className="text-sm font-semibold text-bad-text">{err}</p>}
      {conflict && (
        <button type="button" className="btn-secondary min-h-[40px] text-sm" data-testid="cw-keep-reload"
          onClick={async () => {
            // the drafts survive only the switch to the newer version; a failed reload (or no newer version) leaves the next reset as usual
            const from = p.currentVersion; keepDrafts.current = true; setConflict(false); setErr(null);
            const v = await load(); if (v === null || v === from) keepDrafts.current = false;
          }}>{t("content.le.keepAndReload")}</button>
      )}
      {msg && <p role="status" className="text-sm font-semibold text-ok-text">{msg}</p>}

      {showMoment && (
        <section className="card flex flex-wrap items-start gap-4 p-4" role="status" aria-labelledby="cw-moment-title" data-testid="cw-moment">
          <div className="w-20 shrink-0 overflow-hidden rounded-lg bg-stone-2" style={{ aspectRatio: aspect }}>{urls[0] && <img src={urls[0]} alt="" className="h-full w-full object-cover" />}</div>
          <div className="min-w-0 flex-1 space-y-2">
            <h3 id="cw-moment-title" className="h2">✓ {moment!.kind === "approved" ? t("content.cw.momentApproved", { v: p.currentVersion }) : t("content.cw.momentSubmitted", { v: p.currentVersion })}</h3>
            <p className="text-sm text-ink-2">{moment!.kind === "approved" ? (moment!.when ? t("content.cw.momentWhen", { when: fmtWhen(moment!.when) }) : t("content.cw.momentApprovedBody")) : t("content.cw.momentSubmittedBody")}</p>
            {moment!.kind !== "approved" && <p className="text-xs text-muted">{t("content.cw.momentSafe")}</p>}
            <div className="flex flex-wrap gap-2">
              {moment!.kind === "approved" ? <Link className="btn-primary" href="/content/plan?view=calendar">{t("content.cw.nextCalendar")}</Link> : <Link className="btn-primary" href="/decisions">{t("content.cw.decisions")}</Link>}
              <Link className="btn-ghost" href="/content/carousel/new">{t("content.cw.nextCreate")}</Link>
              <Link className="btn-ghost" href={backLink.href}>{backLink.label}</Link>
            </div>
          </div>
          <button type="button" className="btn-quiet min-h-[40px] min-w-[40px]" aria-label={t("content.cv.close")} onClick={() => { setMoment(null); try { sessionStorage.removeItem(momentKey(postId, p.currentVersion)); } catch { /* ignore */ } }}>✕</button>
        </section>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-[76px_minmax(0,1fr)_400px]">
        <div className="flex flex-wrap items-center justify-between gap-3 xl:col-span-3">
          <div className="inline-flex rounded-2xl border border-line bg-stone-2 p-1" role="group" aria-label={t("content.cw.mode")}>
            <button type="button" aria-pressed={!editing} onClick={() => setMode("review")} className={clsx("min-h-[40px] rounded-xl px-5 text-sm font-semibold", !editing ? "bg-white text-ink shadow-sm" : "text-muted")} data-testid="cw-mode-review">{t("content.cw.review")}</button>
            <button type="button" aria-pressed={editing} disabled={readOnly || running || locked} title={locked ? t("content.cw.editBlockedLocked") : undefined} onClick={() => setMode("edit")} className={clsx("min-h-[40px] rounded-xl px-5 text-sm font-semibold disabled:opacity-50", editing ? "bg-white text-ink shadow-sm" : "text-muted")} data-testid="cw-mode-edit">{t("content.cw.edit")}</button>
          </div>
          <p className="text-sm text-muted">{running ? t("content.cw.editLocked") : locked ? t("content.cw.editBlockedLocked") : editing ? t("content.cw.hintEdit") : t("content.cw.hintReview")}</p>
        </div>

        {/* rail: slides with roles */}
        <ol className="order-2 flex gap-2.5 overflow-x-auto pb-1 xl:sticky xl:top-24 xl:order-none xl:flex-col xl:overflow-visible" aria-label={t("content.cw.slides")} data-testid="slides">
          {slides.map((s, i) => (
            <li key={i} className="w-16 shrink-0 xl:w-full">
              <button type="button" aria-label={t("content.cw.railItem", { n: i + 1, role: roleLabel(s.role) })} aria-current={i === index ? "true" : undefined} onClick={() => setIndex(i)}
                className={clsx("relative block w-full rounded-xl border-2 p-0.5", i === index ? "border-primary" : "border-transparent")}>
                {urls[i] ? <img src={urls[i]!} alt="" loading={i > 1 ? "lazy" : "eager"} className="block w-full rounded-lg bg-stone-2 object-cover" style={{ aspectRatio: aspect }} /> : <span className="block w-full rounded-lg bg-stone-2" style={{ aspectRatio: aspect }} />}
                <span className="absolute bottom-1.5 left-1.5 grid h-5 w-5 place-items-center rounded-full bg-black/60 text-micro font-bold text-white">{i + 1}</span>
                {(s.claimsToReview?.length ?? 0) > 0 && <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-warn" title={t("content.cw.flag")} />}
                {d.notes[i] && <span className="absolute left-1.5 top-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-bad" title={d.notes[i] ?? ""} />}
                {dirty.includes(i) && <span className="absolute bottom-1.5 right-1.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-primary" aria-hidden />}
              </button>
              <span className="mt-0.5 block truncate text-center text-micro text-muted" title={roleLabel(s.role)}>{roleLabel(s.role)}</span>
            </li>
          ))}
        </ol>

        {/* stage */}
        <section className="order-1 grid justify-items-center gap-3 xl:order-none" aria-label={t("content.cw.slide")}>
          {/* round 3: the text toolbar is a row of its own above the slide (it floated over the hint and covered it) */}
          {editing && canvasMode && (
            <div className="flex min-h-[44px] items-center justify-center gap-1 rounded-xl border border-line bg-white p-1 shadow-sm" style={{ width: stageWidth }} role="toolbar" aria-label={t("content.le.floating")} data-testid="le-floating">
              <span className="min-w-0 truncate px-2 text-xs font-semibold">{ed.selected ? layerLabel(ed.selected) : ""}</span>
              <button type="button" className="btn-quiet min-h-[36px] px-2 text-sm" aria-label={t("content.le.smaller")} onClick={() => ed.nudgeSize(-6)}>A−</button>
              <button type="button" className="btn-quiet min-h-[36px] px-2 text-sm" aria-label={t("content.le.bigger")} onClick={() => ed.nudgeSize(6)}>A+</button>
              <button type="button" className="btn-quiet min-h-[36px] px-2 text-xs" aria-label={t("content.le.allProps")} onClick={() => { setTab("look"); window.setTimeout(() => document.getElementById("le-size")?.focus(), 0); }}>{t("content.le.props")}</button>
            </div>
          )}
          <div ref={stageRef} className={clsx("relative transition-opacity", designing && "pointer-events-none opacity-50")} style={{ width: stageWidth }} aria-busy={Boolean(designing)}>
            {editing && canvasMode ? <div className="shadow-pop rounded-2xl"><EditorCanvas ed={ed} onPick={() => setTab((x) => (x === "ai" ? "look" : x))} /></div> : <div className="relative w-full overflow-hidden rounded-2xl bg-stone-2 shadow-pop" style={{ aspectRatio: aspect }}>
              {urls[index] ? (
                <button type="button" className="block h-full w-full cursor-zoom-in" aria-label={t("content.cw.openLarge", { n: index + 1 })} onClick={() => setViewer(true)} data-testid="cw-open-viewer">
                  <img src={urls[index]!} alt={d.alts[index] ?? t("content.cw.slideN", { n: index + 1 })} onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} className="h-full w-full object-cover" />
                </button>
              ) : <div className="grid h-full place-items-center text-muted" role="img" aria-label={t("content.cw.slideN", { n: index + 1 })}>—</div>}
              {photoPreview && /* eslint-disable-next-line @next/next/no-img-element */ <img src={photoPreview} alt="" className="pointer-events-none absolute inset-0 h-full w-full object-cover" data-testid="slide-photo-preview" />}
            </div>}
            {d.sources?.[index] && !readOnly && !(editing && canvasMode) && <span className="absolute bottom-2 left-2 rounded-full bg-white/90 px-2 py-0.5 text-micro font-bold text-ink" data-testid={`source-${index + 1}`} title={t("content.slideSource.badgeTip")}>{slideBadgeLabel(d.sources[index])}</span>}
          </div>
          <div className="flex items-center justify-between gap-2" style={{ width: stageWidth }}>
            <button type="button" className="btn-ghost grid min-h-[44px] min-w-[44px] place-items-center text-lg" aria-label={t("content.cw.prev")} onClick={() => go(-1)}>‹</button>
            <div className="min-w-0 flex-1 text-center font-semibold" aria-live="polite">{t("content.cw.slideOf", { n: index + 1, m: count })}<small className="block break-words font-normal text-muted">{slide ? roleLabel(slide.role) : ""}</small></div>
            <button type="button" className="btn-ghost grid min-h-[44px] min-w-[44px] place-items-center text-lg" aria-label={t("content.cw.next")} onClick={() => go(1)}>›</button>
          </div>
          {editing && canvasMode && (ed.message || ed.errors.length > 0) && (
            <div className="space-y-1 text-sm" style={{ width: stageWidth }}>
              {ed.errors.map((i) => <p key={i} role="alert" className="text-bad-text">{t("content.le.slideError", { n: i + 1 })}</p>)}
              {ed.message && <p role={ed.message.kind === "error" ? "alert" : "status"} className={ed.message.kind === "error" ? "text-bad-text" : "text-ok-text"}>{ed.message.text}</p>}
              {ed.conflict && <button type="button" className="btn-secondary min-h-[40px] text-sm" data-testid="le-keep-reload" onClick={ed.keepAndReload}>{t("content.le.keepAndReload")}</button>}
            </div>
          )}
          {/* redesign 13.12: the post text (caption + hashtags) is always under the preview, in «Просмотр» and «Правка» alike */}
          <PostText inEdit={editing} caption={readOnly ? p.caption : cap?.caption ?? p.caption} tags={readOnly ? tagsText(p.hashtags) : cap?.tags ?? tagsText(p.hashtags)}
            onChange={(next) => { setCapState("idle"); setCap(next); }} onBlur={() => { if (capDirty && !dirty.length) void saveCaption(); }}
            disabled={locked || readOnly || running} saving={busy} dirty={capDirty} state={capState} locked={locked}
            onSave={() => void saveCaption()} />
          {designing && (
            <div role="status" aria-live="polite" data-testid="design-busy" style={{ width: stageWidth }}>
              <div className="flex items-center gap-2 text-sm font-semibold text-primary"><span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-hidden />{t("content.design.busy")}</div>
              {slow && <p className="mt-1 text-xs text-muted">{t("content.design.busyLong")}</p>}
            </div>
          )}
        </section>

        {/* side panel */}
        <aside className="card order-3 space-y-4 p-4 xl:sticky xl:top-24 xl:order-none xl:max-h-[calc(100vh-190px)] xl:overflow-auto" aria-label={t("content.cw.panel")}>
          {!editing ? (
            <>
              {!readOnly && d.design?.mode === "unique" && <StyleBlock postId={postId} business={p.business} version={p.currentVersion} coverUrl={null} canRestyle={!busy && !running && !locked && !dirty.length} onApply={applyVariant} />}
              <div className="flex gap-1 border-b border-line" role="tablist" aria-label={t("content.cw.reviewTabs")}>
                {(["slide", "about"] as const).map((k) => <button key={k} type="button" role="tab" aria-selected={reviewTab === k} onClick={() => setReviewTab(k)} className={clsx("min-h-[44px] border-b-[3px] px-3 text-sm font-semibold", reviewTab === k ? "border-primary text-ink" : "border-transparent text-muted")}>{k === "slide" ? t("content.cw.tabThis") : t("content.cw.tabAbout")}</button>)}
              </div>
              {reviewTab === "slide" ? (
                <section className="space-y-4" role="tabpanel">
                  {d.notes[index] && <p className="rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn-text">{d.notes[index]}</p>}
                  {!readOnly && (
                    <div className="space-y-2" data-testid="cw-rating">
                      <div><h3 className="text-sm font-bold">{t("content.cw.rateTitle")}</h3><p className="text-xs text-muted">{t("content.cw.rateHelp")}</p></div>
                      <div className="flex gap-2">
                        {(["good", "bad"] as const).map((sv) => <button key={sv} type="button" aria-pressed={rate.sentiment === sv} disabled={busy} onClick={() => { setRate({ sentiment: sv, reasons: [] }); if (sv === "good") void act({ action: "rate", slide: index + 1, version: p.currentVersion, sentiment: "good", reasons: [] }, t("content.cw.rated")); }}
                          className={clsx("chip min-h-[40px] border px-3", rate.sentiment === sv ? "border-primary bg-primary/10 text-primary" : "border-line bg-white")}>{sv === "good" ? "👍" : "👎"} {sv === "good" ? t("content.cw.rate.good") : t("content.cw.rate.bad")}</button>)}
                      </div>
                      {rate.sentiment === "bad" && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap gap-1.5">{REASONS.map((r) => <button key={r} type="button" aria-pressed={rate.reasons.includes(r)} onClick={() => setRate((x) => ({ ...x, reasons: x.reasons.includes(r) ? x.reasons.filter((y) => y !== r) : [...x.reasons, r] }))} className={clsx("chip border px-2 py-1 text-xs", rate.reasons.includes(r) ? "border-primary bg-primary/10 text-primary" : "border-line bg-white")}>{reasonLabel(r)}</button>)}</div>
                          <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={busy} onClick={() => void act({ action: "rate", slide: index + 1, version: p.currentVersion, sentiment: "bad", reasons: rate.reasons }, t("content.cw.rated"))}>{t("content.cw.rateSend")}</button>
                        </div>
                      )}
                    </div>
                  )}
                  {(slide?.claimsToReview?.length ?? 0) > 0 ? (
                    <div className="space-y-2"><h3 className="text-sm font-bold">{t("content.cw.claimsTitle")}</h3>
                      {slide!.claimsToReview!.map((c, k) => <div key={k} className="rounded-xl border border-line bg-stone-2 p-3 text-sm"><span>{c.text}</span><small className="block text-muted">{provenanceLabel(c.provenance.kind)}{c.provenance.sourceUrl && <> · <a href={c.provenance.sourceUrl} target="_blank" rel="noopener noreferrer" className="font-bold text-primary">{t("content.cv.productSource")}</a></>}</small></div>)}
                    </div>
                  ) : <p className="text-sm text-muted">{t("content.cw.noClaims")}</p>}
                  {q && [...q.blocks, ...q.warns].some((i) => i.slide === index + 1) && (
                    <ul className="space-y-1 text-sm">{[...q.blocks.map((i) => ({ ...i, stop: true })), ...q.warns.map((i) => ({ ...i, stop: false }))].filter((i) => i.slide === index + 1).map((i, k) => <li key={k} className={i.stop ? "text-bad-text" : "text-ink-2"}>{i.stop ? <b>{t("content.cw.stop")} </b> : "• "}{i.label}{elementName(i.detail, i.slide) ? ` — ${elementName(i.detail, i.slide)}` : ""}</li>)}</ul>
                  )}
                </section>
              ) : (
                <section className="space-y-4" role="tabpanel">
                  <details className="text-sm"><summary className="cursor-pointer font-bold">{t("content.cw.request")}</summary><p className="mt-1 whitespace-pre-wrap text-ink-2">{p.brief || "—"}</p></details>
                  <div className="text-sm"><b>{t("content.design.title")}:</b> {designName} {!readOnly && !locked && <button type="button" className="ml-1 font-bold text-primary" onClick={() => setGalleryOpen(true)}>{t("content.cw.changeDesign")}</button>}</div>
                  {q && (q.blocks.length > 0 || q.warns.length > 0) && (
                    <div><h3 className="text-sm font-bold">{t("content.cw.checks")}</h3>
                      <ul className="mt-1 space-y-1 text-sm" data-testid="checks">
                        {q.blocks.map((i, n) => <li key={`b${n}`} className="text-bad-text"><b>{t("content.cw.stop")}</b> {i.label}{i.slide ? ` (${t("content.cw.slideN", { n: i.slide })})` : ""}{elementName(i.detail, i.slide) ? ` — ${elementName(i.detail, i.slide)}` : ""}</li>)}
                        {q.warns.map((i, n) => <li key={`w${n}`} className="text-ink-2">• {i.label}{i.slide ? ` (${t("content.cw.slideN", { n: i.slide })})` : ""}</li>)}
                      </ul>
                    </div>
                  )}
                  <details className="text-xs text-ink-2"><summary className="cursor-pointer font-bold">{t("content.cw.alts")}</summary><ol className="mt-1 list-decimal pl-5">{d.alts.map((a, i) => <li key={i}>{a}</li>)}</ol></details>
                  <p className="text-xs text-muted" data-testid="cost">{t("content.cw.spent", { eur: eur(d.spent.cents), runs: d.spent.runs })}</p>
                  <div>
                    <h3 className="text-sm font-bold">{t("content.cw.versions")}</h3>
                    <ul className="divide-y divide-line text-sm" data-testid="versions">
                      {d.versions.map((v) => (
                        <li key={v.version} className="flex flex-wrap items-center gap-2 py-2">
                          <b>v{v.version}</b><span className="chip border border-line px-2 py-0.5 text-xs">{versionSourceLabel(v.source)}</span>
                          <span className="min-w-0 flex-1 truncate text-ink-2">{v.instruction ? versionNoteLabel(v.instruction) : v.headline}</span>
                          {v.version === p.currentVersion ? <span className="text-xs font-bold text-ok-text">{t("content.cw.current")}</span> : (
                            <>
                              <button className="text-xs font-bold text-primary" onClick={() => setCmp([v.version, p.currentVersion])}>{t("content.cw.compare")}</button>
                              <button className="text-xs font-bold text-primary" disabled={busy || locked} onClick={() => void act({ action: "restore", version: v.version }, t("content.cw.restored", { v: v.version }))}>{t("content.cw.restore")}</button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                    {d.compare && cmp && (
                      <div className="mt-2 rounded-lg bg-stone-2 p-3 text-xs" data-testid="compare">
                        <b>v{cmp[0]} → v{cmp[1]}</b>{d.compare.captionChanged && ` · ${t("content.cw.captionChanged")}`}
                        <ul className="mt-1 space-y-1">{d.compare.slides.filter((s) => s.changed).map((s) => <li key={s.slide}>{t("content.cw.slideN", { n: s.slide })}: «{s.a?.headline ?? "—"}» → «{s.b?.headline ?? "—"}»</li>)}{!d.compare.slides.some((s) => s.changed) && <li>{t("content.cw.sameTexts")}</li>}</ul>
                        <button className="mt-1 font-bold text-primary" onClick={() => setCmp(null)}>{t("content.cw.hide")}</button>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-muted" data-testid="carousel-music-hint">{t("content.cw.musicHint")}</p>
                </section>
              )}
            </>
          ) : (
            <>
              <div className="flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label={t("content.cw.editTabs")}>
                {(["text", "look", "bg", "ai"] as const).map((k) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx("min-h-[44px] flex-auto shrink-0 whitespace-nowrap border-b-[3px] px-2 py-1 text-center text-sm font-semibold leading-tight [hyphens:none]", tab === k ? "border-primary text-ink" : "border-transparent text-muted")} data-testid={`cw-tab-${k}`}>{tabLabel(k)}</button>)}
              </div>
              {tab === "text" && canvasMode && <TextPane ed={ed} />}
              {tab === "text" && !canvasMode && (
                <section className="space-y-3" role="tabpanel">
                  <div><label className="label" htmlFor="sl-h">{t("content.cw.headline")}</label><input id="sl-h" className="input" value={draftOf(index).headline} maxLength={120} onChange={(e) => setDraft(index, { ...draftOf(index), headline: e.target.value })} /></div>
                  <div><label className="label" htmlFor="sl-b">{t("content.cw.body")}</label><textarea id="sl-b" className="input resize-y" rows={4} value={draftOf(index).body} maxLength={400} onChange={(e) => setDraft(index, { ...draftOf(index), body: e.target.value })} /></div>
                  <p className="text-xs text-muted">{t("content.cw.textFree")}</p>
                </section>
              )}
              {tab === "look" && canvasMode && <LookPane ed={ed} />}
              {tab === "look" && (
                <section className={clsx("space-y-3 text-sm", canvasMode && "border-t border-line pt-3")} role="tabpanel">
                  <p><b>{t("content.design.title")}:</b> {designName}</p>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn-primary" disabled={busy || dirty.length > 0} onClick={() => setGalleryOpen(true)} data-testid="cw-open-gallery">{t("content.cw.changeDesign")}</button>
                    <button type="button" className="btn-ghost" disabled={busy || dirty.length > 0} onClick={() => void act({ action: "design", choice: "reroll" }, t("content.design.changed"))}>{t("content.design.reroll")}</button>
                    {canSetDesign && <button type="button" className="btn-ghost" disabled={busy || dirty.length > 0} title={t("content.design.pinHint")} onClick={() => void act({ action: "design", choice: "current", pin: true }, t("content.design.pinned"))}>{t("content.design.pin")}</button>}
                  </div>
                  <p className="text-xs text-muted">{dirty.length > 0 ? t("content.le.saveFirst") : t("content.cw.lookFree")}</p>
                  {editor && <Link href={`/content/posts/${postId}/editor`} className="btn-ghost inline-flex min-h-[44px] items-center" data-testid="open-editor-look">{t("content.cw.openLayers")}</Link>}
                </section>
              )}
              {tab === "bg" && canvasMode && <BackgroundPane ed={ed} />}
              {tab === "bg" && (
                <section className={clsx("space-y-2 text-sm", canvasMode && "border-t border-line pt-3")} role="tabpanel" data-testid="slide-source">
                  <div className="flex flex-wrap items-center gap-2 text-xs"><b>{t("content.slideSource.title")}:</b>{d.sources?.[index] && <span className="chip border border-line px-2 py-0.5">{slideSourceLabel(d.sources[index]!)}</span>}</div>
                  <div className="flex flex-wrap gap-2">
                    {d.sources?.[index] !== "design" && <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy || dirty.length > 0} onClick={() => void act({ action: "source", slide: index + 1, source: "design" }, t("content.slideSource.changed"))}>{t("content.slideSource.toDesign")}</button>}
                    {d.sources?.[index] !== "ai" && <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy || dirty.length > 0} onClick={() => void act({ action: "source", slide: index + 1, source: "ai" }, t("content.slideSource.changed"))}>{t("content.slideSource.toAi")}</button>}
                    <button className="btn-ghost px-3 py-1.5 text-xs" disabled={busy || dirty.length > 0} onClick={() => setPhotoOpen(true)} data-testid="slide-photo-open">{t("content.slideSource.toPhoto")}</button>
                  </div>
                  <p className="text-xs text-muted">{t("content.slideSource.hint")}</p>
                </section>
              )}
              {tab === "ai" && (
                <section className="space-y-3" role="tabpanel">
                  <p className="rounded-xl bg-primary/10 px-3 py-2 text-sm">{t("content.cw.aiNote")}</p>
                  {dirty.length > 0 && <p className="text-xs text-warn-text">{t("content.cw.aiDirty")}</p>}
                  <div role="radiogroup" aria-label={t("content.cw.aiScope")} className="flex flex-wrap gap-1.5">
                    {(["slide", "all"] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={aiScope === k} onClick={() => setAiScope(k)} className={clsx("chip border px-2.5 py-1.5 text-xs", aiScope === k ? "border-primary bg-primary text-white" : "border-line bg-white")}>{k === "slide" ? t("content.cw.aiThis", { n: index + 1 }) : t("content.cw.aiAll")}</button>)}
                  </div>
                  <label className="label" htmlFor="sl-i">{t("content.cw.aiLabel")}</label>
                  <textarea id="sl-i" className="input min-h-[112px] resize-y" value={instr} onChange={(e) => setInstr(e.target.value)} placeholder={t("content.cw.aiPlaceholder", { n: index + 1 })} disabled={dirty.length > 0} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void askAi(); } }} />
                </section>
              )}
            </>
          )}
        </aside>
      </div>

      {/* bottom action bar: state, undo/redo, ZIP, «Попросить изменить», one main action */}
      <div ref={barRef} className="sticky bottom-3 z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-line bg-white px-3 py-2.5 shadow-pop" role="region" aria-label={t("content.cw.actions")} data-testid="cw-actionbar">
        <div className="min-w-0 flex-1 truncate text-sm" aria-live="polite"><b>{stateLine}</b></div>
        {editing && dirty.length > 0 && <>
          <button type="button" className="btn-ghost min-h-[44px] min-w-[44px]" aria-label={t("content.cw.undo")} disabled={!canUndo} onClick={undo} data-testid="cw-undo">↶</button>
          <button type="button" className="btn-ghost min-h-[44px] min-w-[44px]" aria-label={t("content.cw.redo")} disabled={!canRedo} onClick={redo} data-testid="cw-redo">↷</button>
          {dirty.includes(index) && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => (canvasMode ? ed.resetSlide() : setDraft(index, { headline: slides[index]!.copy.headline, body: slides[index]!.copy.body }))}>{t("content.cw.reset")}</button>}
        </>}
        {!readOnly && !editing && !dirty.length && !locked && !running && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => { setMode("edit"); setTab("ai"); }} data-testid="cw-request">{t("content.cw.requestChanges")}</button>}
        <button type="button" className="btn-primary min-h-[44px]" disabled={primary.disabled} aria-busy={busy || undefined} onClick={primary.onClick} data-testid={primary.testid}>{primary.label}</button>
      </div>
      {!readOnly && blocked && !locked && !planned && <p className="text-xs text-bad-text" role="status">{t("content.cw.blocked")}</p>}

      <CarouselViewer open={viewer} onClose={() => setViewer(false)} files={urls} slides={slides} start={index} title={title} status={statusText} caption={p.caption} format={format} language={p.language} />
      {photoOpen && <SlidePhotoPicker postId={postId} slideIndex={index} aspect={aspect} busy={busy}
        onPreview={(src) => { setPhotoPreview(src); if (canvasMode) ed.setPreviewBg(src); }}
        onClose={() => setPhotoOpen(false)}
        onApply={async (assetId) => { if (await act({ action: "background", slide: index + 1, assetId }, t("content.slidePhoto.done"))) { setPhotoPreview(null); if (canvasMode) ed.setPreviewBg(null); setPhotoOpen(false); } }} />}
      <DesignGallery open={galleryOpen} onClose={() => setGalleryOpen(false)} business={p.business} postId={postId} value={currentKey} apply busy={busy}
        onPick={(key) => { setGalleryOpen(false); void act({ action: "design", choice: key }, t("content.design.changed")); }} />
      <PublishDialog open={publishOpen} onClose={() => setPublishOpen(false)} postId={postId} busy={busy} blocked={blocked} planned={planned} scheduledAt={p.scheduledAt} slotAt={slotAt}
        seriesId={p.seriesId ?? null} sticker={p.storySticker ?? null} slideFormat={format}
        onPlan={async (plan, channels, fmt) => {
          // stage 2: «Несколько дат» / «Повторять» — this post is the first of a series, each date its own post, approved once here
          const spec = planSpec(plan);
          const sticker = fmt === "story" ? stickerOf(plan.sticker) : null;
          if (spec) {
            setBusy(true); setErr(null); setMsg(null);
            try {
              const r = await api<{ created: number; seriesId: string }>(`/api/posts/${postId}/series`, { method: "POST", body: { action: "create", spec, approve: true, channels, format: fmt, storySticker: sticker } });
              const first = planCheck(plan).first?.toISOString() ?? null;
              setMsg(t("series.done", { n: r.created })); await load(); router.refresh();
              writeMoment(postId, p.currentVersion, { kind: "approved", when: first }); setMoment({ kind: "approved", when: first }); setPublishOpen(false);
            } catch (e) { setErr(errorMessage(e)); }
            setBusy(false);
            return;
          }
          const when = plan.when!;
          if (planned && !(await postCall("POST", { action: "unschedule" }, t("content.editor.snyatoSRaspisaniya")))) return;
          if (JSON.stringify(sticker) !== JSON.stringify(p.storySticker ?? null)) {
            try { await api(`/api/posts/${postId}`, { method: "PATCH", body: { storySticker: sticker } }); } catch (e) { setErr(errorMessage(e)); return; }
          }
          if (await postCall("POST", { action: "approve", when, channels, format: fmt }, t("content.carouselPanel.zaplanirovano"))) {
            writeMoment(postId, p.currentVersion, { kind: "approved", when }); setMoment({ kind: "approved", when }); setPublishOpen(false);
          }
        }} />
      <ConfirmDialog open={nowOpen} onClose={() => setNowOpen(false)} title={t("content.editor.opublikovatSeychas2")} description={t("content.editor.postUydetVInstagramSrazu")} confirmLabel={t("content.editor.opublikovat")} busy={busy}
        onConfirm={async () => { if (await postCall("POST", { action: "approve", when: "now" }, t("content.editor.publikuyu"))) setNowOpen(false); }} />
      <ConfirmDialog open={redoOpen} onClose={() => setRedoOpen(false)} title={t("content.carouselPanel.sdelatKaruselZanovo")} description={t("content.carouselPanel.slaydyPerezapishutsyaStaryeV")} confirmLabel={t("content.carouselPanel.sdelatZanovo")} busy={busy}
        onConfirm={async () => { await act({ action: "regenerate", manual: !aiReady || undefined }, t("content.carouselPanel.menyayuPodozhdite")); setRedoOpen(false); }} />
      <ConfirmDialog open={delOpen} onClose={() => setDelOpen(false)} danger title={t("content.editor.udalitPost2")} description={t("content.editor.postIEgoIstoriya")} confirmLabel={t("content.common.udalit")} busy={busy}
        onConfirm={async () => { if (await postCall("DELETE", undefined, t("content.carouselPanel.udaleno"))) router.push("/content/plan?view=calendar"); else setDelOpen(false); }} />
    </article>
  );
}

/**
 * «Текст поста (подпись в Instagram)»: the caption and hashtags the post goes out with — not the text on the slides (that is «Правка»).
 * Controlled by the panel: the draft is part of the unsaved changes, saves itself after a pause or on leaving the field.
 */
function PostText({ caption, tags, onChange, onBlur, onSave, disabled, saving, dirty, state, locked, inEdit = false }: {
  caption: string; tags: string; onChange: (v: { caption: string; tags: string }) => void; onBlur: () => void; onSave: () => void;
  disabled: boolean; saving: boolean; dirty: boolean; state: "idle" | "saving" | "saved"; locked: boolean; inEdit?: boolean;
}) {
  const leave = (e: React.FocusEvent<HTMLElement>) => { if (!e.currentTarget.parentElement?.contains(e.relatedTarget as Node | null)) onBlur(); };
  // round 4: the hint knows where the person is — in «Правка» it points at the slide itself, not at «Правка»
  const note = locked ? t("content.cw.postTextLocked") : state === "saving" ? t("content.cw.saving") : dirty ? t("content.cw.postTextDirty") : state === "saved" ? t("content.cw.captionSaved") : inEdit ? t("content.cw.postTextHintEdit") : t("content.cw.postTextHint");
  return (
    <section className="card w-full space-y-2 p-3" data-testid="cw-post-text" aria-labelledby="cw-post-text-h">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="cw-post-text-h" className="text-sm font-bold">{t("content.cw.postText")}</h3>
        <span className={clsx("num text-xs", caption.length >= 2100 ? "font-bold text-bad-text" : "text-muted")}>{caption.length} / 2200</span>
      </div>
      <textarea id="cap" aria-label={t("content.cw.caption")} className="input w-full resize-y" rows={5} value={caption} maxLength={2200} onChange={(e) => onChange({ caption: e.target.value, tags })} onBlur={leave} disabled={disabled} data-testid="cw-caption" />
      <input aria-label={t("content.editor.heshtegi")} placeholder={t("content.editor.heshtegi")} className="input w-full" value={tags} onChange={(e) => onChange({ caption, tags: e.target.value })} onBlur={leave} disabled={disabled} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 flex-1 text-xs text-muted" role="status">{note}</span>
        <button type="button" className="btn-ghost min-h-[40px] shrink-0 px-3 text-sm" disabled={disabled || saving || !dirty} onClick={onSave} data-testid="cw-post-text-save">{t("content.common.sohranit")}</button>
      </div>
    </section>
  );
}

type Target = { network: "instagram" | "facebook" | "threads"; channel: string; auto: boolean; handle: string | null; note: string | null; checked: boolean };
/**
 * «Опубликовать» (SA carousel-publish-action): the brand's accounts with checkboxes (automatic through the connected account, or a manual
 * package and why), feed or stories (a Stories 9:16 carousel: only stories), date and time. «Запланировать» approves the version and
 * queues one delivery per ticked account (panel: deliveries and «Решения»). Nothing goes out before the chosen time.
 */
function PublishDialog({ open, onClose, postId, busy, blocked, planned, scheduledAt, slotAt, seriesId, sticker, slideFormat, onPlan }: {
  open: boolean; onClose: () => void; postId: string; busy: boolean; blocked: boolean; planned: boolean; scheduledAt: string | null; slotAt: string | null;
  seriesId: string | null; sticker: { link?: string; note?: string } | null;
  /** The slide shape («4:5», «1:1», «9:16»): a 4:5 / 1:1 carousel sent as a story gets a warning about the margins. */
  slideFormat?: string;
  onPlan: (plan: WhenPlan, channels: string[], format: "feed" | "story") => Promise<void>;
}) {
  // «Когда выйдет»: Один раз · Несколько дат · Повторять (stage 2); a post that already is one of a series is planned once
  // the default moment: the post's own planned time, else the brand's nearest free time (round 2: never an empty field)
  const [plan, setPlan] = useState<WhenPlan>(() => initialPlan(scheduledAt, sticker, slotAt));
  const check = planCheck(plan);
  const [format, setFormat] = useState<"feed" | "story">("feed");
  const [data, setData] = useState<{ format: "feed" | "story"; storyOnly: boolean; accounts: Target[] } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setErr(null);
    api<{ format: "feed" | "story"; storyOnly: boolean; accounts: Target[] }>(`/api/content/carousel/${postId}/targets?format=${format}`)
      .then((r) => { setData(r); if (r.format !== format) setFormat(r.format); setPicked(new Set(r.accounts.filter((a) => a.checked).map((a) => a.channel))); })
      .catch((e) => setErr(errorMessage(e)));
  }, [open, postId, format]);
  const name = (n: string) => (n === "facebook" ? "Facebook" : n === "threads" ? "Threads" : "Instagram");
  return (
    // round 6: the body scrolls, «Отмена» / «Одобрить…» are the Dialog footer — always on screen (a ~780 px laptop included)
    <Dialog open={open} onClose={onClose} title={t("content.cw.publishTitle")} description={data?.storyOnly ? t("content.cfmt.storyNote") : undefined}
      footer={
        // round 3: «Отмена» and the main button always share one row (a long «… на пт 18 дек, 18:00» wraps inside its button)
        <div className="flex w-full items-stretch justify-end gap-2" data-testid="publish-footer">
          <button type="button" className="btn-ghost shrink-0" disabled={busy} onClick={onClose} data-testid="cw-plan-cancel">{t("series.cancel")}</button>
          <button type="button" className="btn-primary h-auto min-w-0 whitespace-normal text-balance" disabled={busy || !check.n || !!check.problem || blocked || !picked.size} onClick={() => void onPlan(plan, [...picked], format)} data-testid="cw-plan">{confirmLabel(check.n, check.first)}</button>
        </div>
      }>
      <div className="space-y-4" data-testid="publish-time">
        {planned && scheduledAt && <p className="text-sm font-bold">{t("content.editor.vyydet", { when: fmtWhen(scheduledAt) })}</p>}
        <div>
          <span className="label">{t("content.pub.where")}</span>
          {!data && !err && <p className="text-sm text-muted" role="status">{t("content.pub.loading")}</p>}
          {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
          {data && (
            <ul className="space-y-1.5" data-testid="pub-accounts">
              {data.accounts.map((a) => (
                <li key={a.channel}>
                  <label className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-xl border border-line px-3 py-2">
                    <input type="checkbox" className="mt-1 h-5 w-5" checked={picked.has(a.channel)} onChange={(e) => setPicked((x) => { const n = new Set(x); if (e.target.checked) n.add(a.channel); else n.delete(a.channel); return n; })} />
                    <span className="min-w-0 flex-1 text-sm">
                      <b>{name(a.network)}</b>{a.handle ? <span className="text-muted"> · {a.handle}</span> : null}
                      <span className={clsx("block text-xs", a.auto ? "text-ok-text" : "text-warn-text")}>{a.auto ? t("content.pub.auto") : t("content.pub.manual", { why: a.note ?? "" })}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <span className="label" id="pub-fmt">{t("content.pub.format")}</span>
          <div className="inline-flex rounded-xl border border-line bg-stone-2 p-1" role="radiogroup" aria-labelledby="pub-fmt">
            {(["feed", "story"] as const).map((f) => (
              <button key={f} type="button" role="radio" aria-checked={format === f} disabled={f === "feed" && data?.storyOnly} onClick={() => setFormat(f)}
                className={clsx("min-h-[40px] rounded-lg px-4 text-sm font-semibold disabled:opacity-40", format === f ? "bg-white text-ink shadow-sm" : "text-muted")}>{f === "feed" ? t("content.pub.feed") : t("content.pub.story")}</button>
            ))}
          </div>
          {storyMargins(format, slideFormat) && <p className="mt-2 text-sm text-warn-text" role="note" data-testid="story-margins">{t("content.pub.storyMargins", { ratio: slideFormat ?? "4:5" })}</p>}
        </div>
        {/* round 6: the sticker block is there only for a story (the footer is fixed, so «Лента → Сторис» moves no button) */}
        <WhenPicker plan={plan} setPlan={setPlan} allowSeries={!seriesId} story={format === "story"} disabled={busy} slotAt={slotAt} />
        {data && <p className="min-h-[2.5rem] text-sm text-ink-2" data-testid="when-channels">{channelsNote(data.accounts.filter((a) => picked.has(a.channel)).map((a) => (a.auto ? a.network : `manual:${a.network}`)), { sticker: format === "story" && plan.sticker.on })} {t("content.cw.publishNote")}</p>}
      </div>
    </Dialog>
  );
}

/**
 * Width (px) of the slide stage so the slide, its ‹ › row and the gaps fit between the stage's top and the sticky action bar
 * (SA `.ws-stage-card` width from `100dvh − chrome`, measured here instead of guessed). Null until measured (CSS fallback).
 */
function useStageFit(stage: React.RefObject<HTMLDivElement | null>, bar: React.RefObject<HTMLDivElement | null>, ratio: number, key: string): number | null {
  const [px, setPx] = useState<number | null>(null);
  useEffect(() => {
    const calc = () => {
      const el = stage.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      const barH = bar.current?.offsetHeight ?? 64;
      // bar offset (bottom-3) + gap above it + the ‹ › row (44 px) with its gap
      setPx(stageWidthFor(window.innerHeight, top, barH, ratio));
    };
    calc();
    window.addEventListener("resize", calc);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(calc);
    if (bar.current) ro?.observe(bar.current);
    return () => { window.removeEventListener("resize", calc); ro?.disconnect(); };
  }, [stage, bar, ratio, key]);
  return px;
}

/** Pure part of `useStageFit`: the slide height that fits above the bar, as a width; never below 200 px. */
export function stageWidthFor(viewportH: number, stageTop: number, barH: number, ratio: number): number {
  const height = viewportH - stageTop - barH - 12 - 16 - 44 - 12;
  return Math.max(200, Math.floor(height * ratio));
}
