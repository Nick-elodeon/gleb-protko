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
  const [title, setTitle] = useState(it.title), [hook, setHook] = useState(it.hook), [date, setDate] = useState(it.date ?? ""), [request, setRequest] = useState("");
  const [biz, setBiz] = useState<Biz | "">(it.business ?? "");
  // A Threads post is edited in the Threads week: here it is read-only.
  const used = it.status === "in_work" || it.status === "done" || !!it.threads;
  const dirty = title !== it.title || hook !== it.hook || date !== (it.date ?? "") || biz !== (it.business ?? "");
  // «⋯» opens one of these below the idea (they need a field: the language of the Threads post, the new idea's request)
  // the calendar's «⋯» lands here with `more=threads|replace` (the same items, done in this window)
  const [more, setMore] = useState<"threads" | "replace" | null>(() => { try { const q = new URLSearchParams(window.location.search); const m = q.get("more") ?? (q.get("make") === "threads" ? "threads" : null); return m === "threads" || m === "replace" ? m : null; } catch { return null; } });
  const [repeatOpen, setRepeatOpen] = useState(false);
  const dateInput = useRef<HTMLInputElement>(null);
  // «Сделать пост Threads» is offered only for an idea that is meant for Threads too (its channels), never for every idea
  const threadsOn = !!it.ie?.channels.some((c) => c.network === "threads");
  return (
    <Dialog open onClose={onClose} focusTitle title={`${it.threads ? "Threads" : FORMAT_LABEL[it.format]} · ${proposal ? t("content.proposals.word") : IDEA_STATUS_LABEL[it.status]}`} size="lg"
      footer={canWrite ? <>
        <button className="btn-quiet min-h-[44px]" onClick={onClose}>{t("content.planBoard.zakryt")}</button>
        {dirty && <button className="btn-primary min-h-[44px]" disabled={!!busy} onClick={() => onAct({ action: "update", title, hook, date: date || null, ...(biz && biz !== it.business ? { business: biz } : {}) }, t("content.common.sohraneno"))}>{t("content.common.sohranit")}</button>}
      </> : <button className="btn-quiet min-h-[44px]" onClick={onClose}>{t("content.planBoard.zakryt")}</button>}>
      <div className="space-y-3 text-sm">
        <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.tema")}</span><input className="input" value={title} maxLength={200} disabled={!canWrite || used} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.pervayaFraza")}</span><textarea className="input min-h-20" value={hook} maxLength={400} disabled={!canWrite || used} onChange={(e) => setHook(e.target.value)} /></label>
        {businesses.length > 1 && <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.biznes")}</span>
          <select className="input" value={biz} disabled={!canWrite || used} onChange={(e) => setBiz(e.target.value as Biz | "")}>
            {!it.business && <option value="">{t("content.planBoard.vyberiteBiznes")}</option>}
            {businesses.map((b) => <option key={b} value={b}>{BIZ_NAME[b]}</option>)}
          </select></label>}
        <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.den")}</span><input ref={dateInput} type="date" className="input" value={date} disabled={!canWrite || used} onChange={(e) => setDate(e.target.value)} /></label>
        {it.reason && <p className="text-xs text-muted">{t("content.planBoard.pochemu", { reason: it.reason })}</p>}
        {!it.threads && <IdeaAnalysisBlock it={it} canWrite={canWrite && !!it.business && it.status !== "dropped"} dirty={dirty} busy={busy} onAnalyse={onAnalyse} />}
        {it.threads && <ThreadsBlock th={it.threads} date={it.date} />}
        {proposal && <ProposalBlock p={proposal} dirty={dirty} busy={!!busy} />}
        {!proposal && !it.threads && it.business && <RealiseBlock it={it} canWrite={canWrite} dirty={dirty} />}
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
                  case "move": return [{ key, label, onClick: () => { dateInput.current?.focus(); try { dateInput.current?.showPicker?.(); } catch { /* not every browser */ } } }];
                  case "repeat": return [{ key, label, onClick: () => setRepeatOpen(true), disabled: dirty }];
                  case "make": return makeFormatsFor(IDEA_MAKE_FORMATS, it.format).map((f, n) => f === "threads"
                    ? { key: `make-${f}`, label: ideaMakeLabel(f), onClick: () => setMore("threads"), group: n === 0 ? label : undefined }
                    : { key: `make-${f}`, label: ideaMakeLabel(f), href: realiseHref(it.id, f), group: n === 0 ? label : undefined });
                  case "analyse": return [{ key, label, onClick: onAnalyse, disabled: !!busy || dirty || !!it.ieQueued }];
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

/** Round 8: a proposal of an open plan in its window — one primary «Взять в план», a quiet «Убрать»; not in the calendar until taken. */
function ProposalBlock({ p, dirty, busy }: { p: ProposalActions; dirty: boolean; busy: boolean }) {
  return (
    <div className="space-y-2 border-t border-line pt-3" data-testid="idea-proposal">
      <p className="text-sm text-muted">{t("content.proposals.dialogNote")}</p>
      {p.canDecide ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={clsx(dirty ? "btn-ghost" : "btn-primary", "min-h-[44px] px-4")} disabled={busy || dirty} title={dirty ? t("content.ieAnalyse.saveFirst") : undefined} onClick={p.onTake} data-testid="idea-take">{t("content.proposals.take")}</button>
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
function RealiseBlock({ it, canWrite, dirty }: { it: IdeaView; canWrite: boolean; dirty: boolean }) {
  const st = it.realise;
  const status = st?.status ?? (it.postId ? "ready" : "idle");
  return (
    <div className="space-y-2 border-t border-line pt-3" data-testid="idea-realise">
      {status === "working" && <p role="status" className="flex items-center gap-2 text-sm"><span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />{t("content.realise.status.working")}</p>}
      {status === "failed" && <p role="alert" className="text-sm text-bad-text">{t("content.realise.status.failed")}{st?.message ? ` — ${st.message}` : ""}</p>}
      {(status === "ready" || status === "published") && <p className="text-sm font-semibold">{status === "published" ? t("content.realise.status.published") : t("content.realise.status.ready")}</p>}
      <div className="flex flex-wrap gap-2">
        {(status === "ready" || status === "published") && (st?.openHref ?? it.postId) && <Link className="btn-primary min-h-[44px] px-4" href={st?.openHref ?? `/content/posts/${it.postId}`} data-testid="idea-open-draft">{t("content.realise.openDraft")}</Link>}
        {status === "working" && <Link className="btn-ghost min-h-[44px] px-4" href={realiseHref(it.id)}>{t("content.realise.showProgress")}</Link>}
        {canWrite && (status === "idle" || status === "failed") && (dirty
          ? <button type="button" className="btn-ghost min-h-[44px] px-4" disabled title={t("content.ieAnalyse.saveFirst")}>{t("content.realise.cta")}</button>
          : <Link className="btn-primary min-h-[44px] px-4" href={realiseHref(it.id)} data-testid="idea-realise-btn">{status === "failed" ? t("content.realise.makeAgain") : t("content.realise.cta")}</Link>)}
      </div>
      {canWrite && status === "idle" && <p className="text-xs text-muted">{t("content.realise.ctaHint")}</p>}
    </div>
  );
}

/** A6: the analysis of the idea in its window — the scores with «?», or the button that makes them (and the state while it runs). */
function IdeaAnalysisBlock({ it, canWrite, dirty, busy, onAnalyse }: { it: IdeaView; canWrite: boolean; dirty: boolean; busy: string | null; onAnalyse: () => void }) {
  const button = () => (
    <button type="button" className="btn-quiet px-3" disabled={!!busy || dirty} title={dirty ? t("content.ieAnalyse.saveFirst") : undefined} onClick={onAnalyse}>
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
