"use client";
/**
 * The idea window of «План» (round 8: the plan is ONE calendar view; this window opens over it from `?idea=<id>`, the calendar's side panel,
 * its «⋯» and a row of «Предложения ИИ»). An accepted idea: «Сделать пост» is the primary button. A proposal of an open plan: «Взять в план»
 * is the primary button and «Убрать» the quiet one — it is not in the calendar until it is taken.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { realiseHref } from "@/lib/content/d/realise-pure";
import { threadsHref } from "@/lib/content/threads-href";
import { ThreadsFromIdeaButton } from "@/components/content/ie/threads-from-idea-button";
import { FORMAT_LABEL, IDEA_STATUS_LABEL, type Biz } from "@/lib/content/d/pure";
import type { IdeaView } from "@/lib/content/d/ideas";
import { t } from "@/i18n";
import { IdeaInsight } from "@/components/content/ie/idea-insight";
import { enumLabel } from "@/lib/content/ie/labels";
import { ideaMenuKeys, ideaMenuLabel, ideaMakeLabel, makeFormatsFor, IDEA_MAKE_FORMATS } from "@/lib/content/idea-menu";
import { RepeatDialog } from "@/components/content/cal/repeat-dialog";
import { errorMessage } from "@/lib/api-client";
import { labelYmd } from "@/lib/content/d/pure";

export const BIZ_NAME: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

export /** What the plan card says about the linked post: the post's real state, not always "draft". */
function postLabel(st: string | null | undefined, t: (k: string) => string): string {
  switch (st) {
    case "needs_montage": return t("content.reelState.title");
    case "needs_fix": return t("content.planBoard.postNeedsFix");
    case "ready": case "pending_approval": return t("content.planBoard.postZhdyotOdobreniya");
    case "approved": case "scheduled": return t("content.planBoard.postZaplanirovan");
    case "publishing": return t("content.planBoard.postPublikuetsya");
    case "published": return t("content.planBoard.postOpublikovan");
    case "failed": return t("content.planBoard.postOshibka");
    case "generating": return t("content.planBoard.postSobiraetsya");
    case "rejected": return t("content.planBoard.postOtklonyon");
    default: return t("content.planBoard.chernovik");
  }
}

/** Round 8: the idea is a proposal of an open plan — «Взять в план» / «Убрать» instead of «Сделать пост». */
export type ProposalActions = { canDecide: boolean; onTake: () => void; onDrop: () => void; decisionsHref: string };

export function IdeaDialog({ it, businesses, canWrite, busy, onClose, onReload, onAct, onAnalyse, proposal }: { it: IdeaView; businesses: Biz[]; canWrite: boolean; busy: string | null; onClose: () => void; onReload: () => void; onAct: (body: Record<string, unknown>, ok?: string) => Promise<unknown>; onAnalyse: () => void; proposal?: ProposalActions | null }) {
  const [request, setRequest] = useState("");
  // A Threads post is edited in the Threads week: here it is read-only.
  const used = it.status === "in_work" || it.status === "done" || !!it.threads;
  // owner rule: a simple edit happens IN PLACE — click the text, it becomes an input, Enter/blur saves (see InlineField); no «Сохранить»
  const editable = canWrite && !used;
  const save = async (patch: Record<string, unknown>) => { const r = await onAct({ action: "update", ...patch }); if (!r) throw new Error(); };
  const [moveTick, setMoveTick] = useState(0);
  // «⋯» opens one of these below the idea (they need a field: the language of the Threads post, the new idea's request)
  // the calendar's «⋯» lands here with `more=threads|replace` (the same items, done in this window)
  const [more, setMore] = useState<"threads" | "replace" | null>(() => { try { const q = new URLSearchParams(window.location.search); const m = q.get("more") ?? (q.get("make") === "threads" ? "threads" : null); return m === "threads" || m === "replace" ? m : null; } catch { return null; } });
  const [repeatOpen, setRepeatOpen] = useState(false);
  // «Сделать пост Threads» is offered only for an idea that is meant for Threads too (its channels), never for every idea
  const threadsOn = !!it.ie?.channels.some((c) => c.network === "threads");
  return (
    <Dialog open onClose={onClose} focusTitle title={`${it.threads ? "Threads" : FORMAT_LABEL[it.format]} · ${proposal ? t("content.proposals.word") : IDEA_STATUS_LABEL[it.status]}`} size="lg"
      footer={canWrite ? <>
        <button className="btn-quiet min-h-[44px]" onClick={onClose}>{t("content.planBoard.zakryt")}</button>
      </> : <button className="btn-quiet min-h-[44px]" onClick={onClose}>{t("content.planBoard.zakryt")}</button>}>
      <div className="space-y-3 text-sm">
        <InlineField kind="line" label={t("content.planBoard.tema")} value={it.title} editable={editable} maxLength={200} required onSave={(v) => save({ title: v })} testid="idea-title" />
        <InlineField kind="area" label={t("content.planBoard.pervayaFraza")} value={it.hook} editable={editable} maxLength={400} onSave={(v) => save({ hook: v })} testid="idea-hook" />
        {businesses.length > 1 && <BizSwitch label={t("content.planBoard.biznes")} value={it.business ?? ""} businesses={businesses} editable={editable} onPick={(b) => save({ business: b })} />}
        <InlineField kind="date" label={t("content.planBoard.den")} value={it.date ?? ""} editable={editable} onSave={(v) => save({ date: v || null })} testid="idea-date" openTick={moveTick} />
        {it.reason && <p className="text-xs text-muted">{t("content.planBoard.pochemu", { reason: it.reason })}</p>}
        {!it.threads && <IdeaAnalysisBlock it={it} canWrite={canWrite && !!it.business && it.status !== "dropped"} busy={busy} onAnalyse={onAnalyse} />}
        {it.threads && <ThreadsBlock th={it.threads} date={it.date} />}
        {proposal && <ProposalBlock p={proposal} busy={!!busy} />}
        {!proposal && !it.threads && it.business && <RealiseBlock it={it} canWrite={canWrite} />}
        {canWrite && !it.threads && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            {/* round 4: the SAME list as the calendar's «⋯» (idea-menu.ts): Перенести · Повторить · Сделать как… · Разобрать заново · Заменить ·
                Проверить идею · ── · Убрать из плана («Открыть в плане» only outside the plan) */}
            <IdeaMore label={t("content.planBoard.ideaMore")} items={[
              ...ideaMenuKeys({ analysed: !!it.ie, threads: threadsOn, used, business: !!it.business, where: "plan", canMove: it.status !== "dropped", canRepeat: !!it.date && it.status !== "dropped" })
                // round 8: a proposal is taken or dropped by the two buttons above; «⋯» keeps only what does not decide the plan
                .filter((key) => !proposal || key === "analyse" || key === "replace" || key === "move").flatMap((key): IdeaMoreItem[] => {
                const label = ideaMenuLabel(key, { analysed: !!it.ie, inLab: !!it.labItemId });
                switch (key) {
                  case "move": return [{ key, label, onClick: () => setMoveTick((n) => n + 1) }];
                  case "repeat": return [{ key, label, onClick: () => setRepeatOpen(true) }];
                  case "make": return makeFormatsFor(IDEA_MAKE_FORMATS, it.format).map((f, n) => f === "threads"
                    ? { key: `make-${f}`, label: ideaMakeLabel(f), onClick: () => setMore("threads"), group: n === 0 ? label : undefined }
                    : { key: `make-${f}`, label: ideaMakeLabel(f), href: realiseHref(it.id, f), group: n === 0 ? label : undefined });
                  case "analyse": return [{ key, label, onClick: onAnalyse, disabled: !!busy || !!it.ieQueued }];
                  case "threads": return [{ key, label, onClick: () => setMore("threads") }];
                  case "replace": return [{ key, label, onClick: () => setMore("replace") }];
                  case "lab": return [{ key, label, onClick: () => void onAct({ action: "lab" }, it.labItemId ? t("content.planBoard.uzheVChtoPoprobovat") : t("content.planBoard.ideyaPeredanaVChto")), disabled: !!busy }];
                  case "openPlan": return [];
                  case "drop": return it.status === "dropped" ? [] : [{ key, label, onClick: () => void onAct({ action: "drop" }, t("content.planBoard.ideyaUbrana")), danger: true }];
                }
              }),
              ...(it.status === "dropped" ? [{ key: "restore", label: t("content.planBoard.vernut"), onClick: () => void onAct({ action: "restore" }, t("content.planBoard.ideyaVernulas")) }] : []),
            ]} />
            {repeatOpen && it.date && <RepeatDialog target={{ ideaId: it.id }} title={it.title} start={{ day: it.date, time: it.time ?? "09:00" }} onClose={() => setRepeatOpen(false)} onDone={() => { setRepeatOpen(false); onReload(); }} />}
          </div>
        )}
        {canWrite && !it.threads && it.business && more === "threads" && <ThreadsFromIdeaButton ideaId={it.id} ideaLanguage={it.language} />}
        {canWrite && !it.threads && !used && more === "replace" && (
          <div className="space-y-1" data-testid="idea-replace">
            <span className="block font-semibold">{t("content.planBoard.replaceTitle")}</span>
            <div className="flex gap-2">
              <input className="input" placeholder={t("content.planBoard.chtoHotiteVmestoEtogo")} maxLength={300} value={request} onChange={(e) => setRequest(e.target.value)} autoFocus />
              <button className="btn-ghost shrink-0 px-3" disabled={!!busy || !request.trim()} onClick={() => onAct({ action: "replace", request }, t("content.planBoard.ideyaZamenena"))}>{t("content.planBoard.zamenit")}</button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

/**
 * Owner rule: a simple edit is IN PLACE. The value is plain text; a click (or Enter on it) turns it into an input; Enter or leaving the
 * field saves — only when the value changed; Escape puts the old value back. A tiny «Сохранено» appears next to the label after a save,
 * the server's own error text if it failed (the input stays open so nothing typed is lost).
 */
function InlineField({ kind, label, value, editable, maxLength, required, onSave, testid, openTick }: { kind: "line" | "area" | "date"; label: string; value: string; editable: boolean; maxLength?: number; required?: boolean; onSave: (v: string) => Promise<void>; testid: string; openTick?: number }) {
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(value), [state, setState] = useState<"idle" | "saving" | "saved">("idle"), [err, setErr] = useState("");
  const el = useRef<HTMLInputElement & HTMLTextAreaElement>(null), skip = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const lastTick = useRef(openTick ?? 0);
  useEffect(() => { if (openTick && openTick !== lastTick.current && editable) { lastTick.current = openTick; setDraft(value); setEditing(true); } }, [openTick, editable, value]);
  useLayoutEffect(() => {
    if (!editing || !el.current) return;
    el.current.focus();
    if (kind === "date") { try { el.current.showPicker?.(); } catch { /* not every browser */ } }
    else if (kind === "area") { el.current.style.height = "auto"; el.current.style.height = `${el.current.scrollHeight}px`; }
  }, [editing, kind]);
  const start = () => { if (!editable) return; setDraft(value); setErr(""); setState("idle"); skip.current = false; setEditing(true); };
  const commit = async () => {
    if (skip.current) return;
    skip.current = true;
    const v = kind === "date" ? draft : draft.trim();
    if (v === value || (required && !v)) { setEditing(false); setDraft(value); return; }
    setState("saving"); setErr("");
    try { await onSave(v); setEditing(false); setState("saved"); clearTimeout(timer.current); timer.current = setTimeout(() => setState("idle"), 2500); }
    catch (e) { setState("idle"); setErr(errorMessage(e)); skip.current = false; }
  };
  const cancel = () => { skip.current = true; setEditing(false); setDraft(value); setErr(""); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); cancel(); }
    else if (e.key === "Enter" && !(kind === "area" && e.shiftKey)) { e.preventDefault(); void commit(); }
  };
  const shown = kind === "date" ? (value ? labelYmd(value) : "") : value;
  return (
    <div className="block" data-testid={testid}>
      <div className="mb-1 flex items-baseline gap-2"><span className="font-semibold">{label}</span>
        {state === "saved" && <span role="status" className="text-micro text-muted" data-testid={`${testid}-saved`}>{t("content.common.sohraneno")}</span>}
        {state === "saving" && <span role="status" className="text-micro text-muted">…</span>}
      </div>
      {editing ? (kind === "area"
        ? <textarea ref={el} className="input min-h-20 resize-none" aria-label={label} value={draft} maxLength={maxLength} aria-invalid={!!err || undefined} onChange={(e) => { setDraft(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; }} onKeyDown={onKey} onBlur={() => void commit()} />
        : <input ref={el} type={kind === "date" ? "date" : "text"} className="input min-h-[44px]" aria-label={label} value={draft} maxLength={maxLength} aria-invalid={!!err || undefined} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} onBlur={() => void commit()} />)
        : editable
          ? <button type="button" onClick={start} className={clsx("block min-h-[44px] w-full whitespace-pre-line rounded-xl px-3 py-2 text-left hover:bg-stone-2", FOCUS, !shown && "text-muted")} data-testid={`${testid}-edit`} title={t("content.planBoard.editHint")}>{shown || t("content.planBoard.notSet")}</button>
          : <p className={clsx("min-h-[44px] whitespace-pre-line px-3 py-2", !shown && "text-muted")}>{shown || t("content.planBoard.notSet")}</p>}
      {err && <p role="alert" className="mt-1 text-micro text-bad-text" data-testid={`${testid}-error`}>{err}</p>}
    </div>
  );
}

/** «Бизнес»: a segmented control — a pick saves at once. */
function BizSwitch({ label, value, businesses, editable, onPick }: { label: string; value: Biz | ""; businesses: Biz[]; editable: boolean; onPick: (b: Biz) => Promise<void> }) {
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const pick = async (b: Biz) => { if (b === value || busy) return; setBusy(true); setErr(""); try { await onPick(b); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); } };
  return (
    <div data-testid="idea-business">
      <span className="mb-1 block font-semibold" id="idea-biz-label">{label}</span>
      <div role="radiogroup" aria-labelledby="idea-biz-label" className="inline-flex rounded-xl border border-line p-0.5">
        {businesses.map((b) => (
          <button key={b} type="button" role="radio" aria-checked={b === value} disabled={!editable || busy} onClick={() => void pick(b)}
            className={clsx("min-h-[44px] rounded-[10px] px-4 text-sm disabled:opacity-60", FOCUS, b === value ? "bg-stone-2 font-semibold" : "hover:bg-stone-2")}>{BIZ_NAME[b]}</button>
        ))}
      </div>
      {err && <p role="alert" className="mt-1 text-micro text-bad-text">{err}</p>}
    </div>
  );
}

/** Round 8: a proposal of an open plan in its window — one primary «Взять в план», a quiet «Убрать»; not in the calendar until taken. */
function ProposalBlock({ p, busy }: { p: ProposalActions; busy: boolean }) {
  return (
    <div className="space-y-2 border-t border-line pt-3" data-testid="idea-proposal">
      <p className="text-sm text-muted">{t("content.proposals.dialogNote")}</p>
      {p.canDecide ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-primary min-h-[44px] px-4" disabled={busy} onClick={p.onTake} data-testid="idea-take">{t("content.proposals.take")}</button>
          <button type="button" className="btn-quiet min-h-[44px] px-3" disabled={busy} onClick={p.onDrop} data-testid="idea-drop">{t("content.proposals.drop")}</button>
        </div>
      ) : <Link href={p.decisionsHref} className="btn-ghost inline-flex min-h-[44px] px-4">{t("content.planBoard.otkrytVResheniyah")}</Link>}
    </div>
  );
}

/**
 * «Реализовать» in the idea's window (owner 12.12): ONE primary button to the realise screen (format, text, business, language set there);
 * once something is made, its state and «Открыть» instead — never a second draft from the same idea.
 */
function RealiseBlock({ it, canWrite }: { it: IdeaView; canWrite: boolean }) {
  const st = it.realise;
  const status = st?.status ?? (it.postId ? "ready" : "idle");
  return (
    <div className="space-y-2 border-t border-line pt-3" data-testid="idea-realise">
      {status === "working" && <p role="status" className="flex items-center gap-2 text-sm"><span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />{t("content.realise.status.working")}</p>}
      {status === "failed" && <p role="alert" className="text-sm text-bad-text">{t("content.realise.status.failed")}{st?.message ? ` — ${st.message}` : ""}</p>}
      {(status === "ready" || status === "published") && <p className="text-sm font-semibold">{status === "published" ? t("content.realise.status.published") : t("content.realise.status.ready")}</p>}
      <div className="flex flex-wrap gap-2">
        {(status === "ready" || status === "published") && (st?.openHref ?? it.postId) && <Link className="btn-ghost min-h-[44px] px-4" href={st?.openHref ?? `/content/posts/${it.postId}`} data-testid="idea-open-draft">{t("content.realise.openDraft")}</Link>}
        {status === "working" && <Link className="btn-ghost min-h-[44px] px-4" href={realiseHref(it.id)}>{t("content.realise.showProgress")}</Link>}
        {canWrite && (status === "idle" || status === "failed") && <Link className="btn-primary min-h-[44px] px-4" href={realiseHref(it.id)} data-testid="idea-realise-btn">{status === "failed" ? t("content.realise.makeAgain") : t("content.realise.cta")}</Link>}
      </div>
      {canWrite && status === "idle" && <p className="text-xs text-muted">{t("content.realise.ctaHint")}</p>}
    </div>
  );
}

/** A6: the analysis of the idea in its window — the scores with «?», or the button that makes them (and the state while it runs). */
function IdeaAnalysisBlock({ it, canWrite, busy, onAnalyse }: { it: IdeaView; canWrite: boolean; busy: string | null; onAnalyse: () => void }) {
  const button = () => (
    <button type="button" className="btn-ghost px-3" disabled={!!busy} onClick={onAnalyse}>
      {busy === "analyse" ? "…" : t("content.ieAnalyse.button")}
    </button>
  );
  return (
    <section className="space-y-2" aria-label={t("content.ieAnalyse.section")} data-testid="idea-analysis">
      {it.ieQueued && <p role="status" className="flex items-center gap-2 rounded-lg border border-line bg-stone/40 px-3 py-2 text-small"><span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />{t("content.ieAnalyse.wait")}</p>}
      {!it.ieQueued && it.ieError && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-small">{it.ieError}</p>}
      {it.ie ? (
        <>
          <IdeaInsight ie={it.ie} />
          {/* round 3: «Разобрать заново» is an item of «⋯» (as in the calendar); the stale note stays here */}
          {canWrite && !it.ieQueued && it.ieStale && <p className="text-micro text-warn-text">{t("content.ieAnalyse.stale")}</p>}
        </>
      ) : !it.ieQueued && (
        <div className="space-y-2 rounded-lg border border-dashed border-line p-3">
          <p className="font-semibold">{t("content.ieAnalyse.none")}</p>
          <p className="text-micro text-muted">{t("content.ieAnalyse.what")}</p>
          {canWrite && button()}
        </div>
      )}
    </section>
  );
}

/** A Threads post of a unified plan: the ready text and what to attach. It is edited and approved in the Threads week. */
function ThreadsBlock({ th, date }: { th: NonNullable<IdeaView["threads"]>; date?: string | null }) {
  return (
    <div className="space-y-1.5 rounded-lg border border-line bg-stone/40 p-3">
      <p className="text-micro font-semibold text-muted">Threads · {enumLabel("kind", th.kind)}{th.topicTag ? ` · ${t("content.ideaThreads.topic", { tag: th.topicTag })}` : ""}</p>
      <p className="whitespace-pre-line">{th.text}</p>
      {th.pollOptions?.length ? <p className="text-micro text-muted">{t("content.ideaThreads.poll", { list: th.pollOptions.join(" · ") })}</p> : null}
      {th.photoBrief && <p className="text-micro text-muted">{t("content.ideaThreads.photo", { text: th.photoBrief })}</p>}
      {th.replyIdea && <p className="text-micro text-muted">{t("content.ideaThreads.reply", { text: th.replyIdea })}</p>}
      <p className="text-micro text-muted">{t("content.ideaThreads.note")}</p>
      {/* round 7: the same link as «Список идей» and the calendar panel — the week of this text in «Лента Threads» */}
      <Link className="btn-ghost mt-1 inline-flex min-h-[40px] px-3" href={threadsHref(date)} data-testid="idea-threads-open">{t("content.planList.openThreads")}</Link>
    </div>
  );
}

type IdeaMoreItem = { key: string; label: string; onClick?: () => void; href?: string; disabled?: boolean; danger?: boolean; /** A label shown above this item (the «Сделать как…» group). */ group?: string };
/** «⋯» of the idea window: the actions that are not «Сделать пост»; closes on Escape, an outside click or a pick. */
function IdeaMore({ label, items }: { label: string; items: IdeaMoreItem[] }) {
  const [open, setOpen] = useState(false);
  // round 3: opens upwards when there is no room below (it went past the bottom edge of the window)
  const [up, setUp] = useState(false);
  const root = useRef<HTMLDivElement>(null), menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); root.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", down); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key, true); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open) { setUp(false); return; }
    const button = root.current?.getBoundingClientRect(), box = menu.current?.getBoundingClientRect();
    if (button && box) setUp(button.bottom + 6 + box.height > window.innerHeight - 8 && button.top - 6 - box.height >= 8);
    // the focus goes to the first neutral item — never to «Убрать из плана»
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([data-danger]):not(:disabled)')?.focus();
  }, [open]);
  if (!items.length) return null;
  const safe = items.filter((x) => !x.danger), danger = items.filter((x) => x.danger);
  const cls = (it: IdeaMoreItem) => clsx("flex min-h-[44px] w-full items-center whitespace-nowrap rounded-xl px-3 text-left text-sm disabled:opacity-40", it.danger ? "text-ink hover:bg-bad/5 hover:text-bad-text focus-visible:text-bad-text" : "hover:bg-stone-2");
  const item = (it: IdeaMoreItem) => (
    <div key={it.key} className="contents">
      {it.group && <p className="px-3 pb-1 pt-2 text-micro font-semibold text-muted" aria-hidden>{it.group}</p>}
      {it.href
        ? <Link role="menuitem" href={it.href} prefetch={false} onClick={() => setOpen(false)} data-testid={`idea-more-${it.key}`} className={cls(it)}>{it.label}</Link>
        : <button type="button" role="menuitem" disabled={it.disabled} onClick={() => { setOpen(false); it.onClick?.(); }} data-testid={`idea-more-${it.key}`} data-danger={it.danger ? "" : undefined} className={cls(it)}>{it.label}</button>}
    </div>
  );
  return (
    <div className="relative" ref={root}>
      <button type="button" className="btn-ghost min-h-[44px] min-w-[44px]" aria-label={label} title={label} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="idea-more">⋯</button>
      {open && (
        <div ref={menu} className={clsx("absolute left-0 z-30 max-h-[70vh] w-max min-w-[240px] overflow-y-auto rounded-2xl border border-line bg-white p-2 shadow-pop", up ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]")} role="menu" data-up={up ? "" : undefined}>
          {safe.map(item)}
          {danger.length > 0 && safe.length > 0 && <div className="mx-1 my-1.5 h-px bg-line" aria-hidden />}
          {danger.map(item)}
        </div>
      )}
    </div>
  );
}
