"use client";
import { MontageBoard } from "@/components/content/ie/montage-board";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PlanList } from "./plan-list";
import { readPlanList, writePlanList, type PlanListParams } from "@/lib/content/plan-list";
import { runIdeaCounts } from "@/lib/content/plan-ideas";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm";
import { realiseHref } from "@/lib/content/d/realise-pure";
import { threadsHref } from "@/lib/content/threads-href";
import { ThreadsFromIdeaButton } from "@/components/content/ie/threads-from-idea-button";
import { FORMAT_LABEL, IDEA_STATUS_LABEL, addDaysYmd, mondayOf, labelYmd, type Biz } from "@/lib/content/d/pure";
import type { IdeaView } from "@/lib/content/d/ideas";
import { t } from "@/i18n";
import { FilterChips } from "@/components/ui/filter-chips";
import { IdeaInsight } from "@/components/content/ie/idea-insight";
import { IdeaScoreMini } from "@/components/content/ie/idea-score-bars";
import { IdeaBoard } from "@/components/content/ie/idea-board";
import { PlanAutopilot } from "@/components/content/ie/plan-autopilot";
import { enumLabel, IE_TEXT } from "@/lib/content/ie/labels";
import type { IdeaNetwork } from "@/lib/content/ie/taxonomy";
import { DragGhost, dropClass, useCalendarDrag } from "@/components/content/calendar-drag";
import { dragRule, planMove, type CalItem, type DropTarget } from "@/lib/content/d/calendar-move";
import { toRigaLocalInput } from "@/components/ui/datetime";
import { lockText } from "./lock-text";
import { weekOffsetOf } from "@/lib/content/wp4/plan-view";
import type { PlanLang } from "@/lib/content/wp4/plan-lang";
import { planPrimary } from "@/lib/content/ui/primary";
import { ideaMenuKeys, ideaMenuLabel, ideaMakeLabel, makeFormatsFor, IDEA_MAKE_FORMATS } from "@/lib/content/idea-menu";
import { RepeatDialog } from "@/components/content/cal/repeat-dialog";
import { PlanBannerPlaceholder, PlanRejectedBanner, nbsp, rejectedOnWeek, PlanWaitingCard, planRejectText } from "./plan-waiting";
import type { RejectedPlan } from "@/lib/content/d/plan";

/** Round 6: the empty «Идеи без даты» — with a plan / ideas on the week it is the reserve; an empty week is offered the plan. No jargon. */
export const undatedEmptyText = (weekPlanned: boolean): string => (weekPlanned ? t("content.planBoard.undatedEmptyPlanned") : t("content.planBoard.undatedEmptyWeek"));

/** Monday of the week of an idea of the list (YYYY-MM-DD), or null: `?idea=<id>` opens the board on that week. */
const ideaWeekOf = (list: readonly IdeaView[], id: string | null): string | null => { const d = id ? list.find((x) => x.id === id)?.date : null; return d ? mondayOf(d) : null; };
const asItem = (it: IdeaView): CalItem => ({ kind: "idea", id: it.id, status: it.status, date: it.date, time: it.time, postId: it.postId, threads: !!it.threads });
type Bind = Record<string, unknown>;

export type Run = {
  run: { id: string; status: string; businesses: Biz[]; params: { from: string; days: number; weeks: number; trial: boolean; remainingWeeks: number; ie?: { networks: string[] } }; result: { perBusiness?: Record<string, { mode: string; ideaIds: string[]; note?: string }> } | null; error: string | null };
  ideas: IdeaView[]; approvalId: string | null; approvalStatus: string | null;
};
export type Readiness = { ready: boolean; missing: { key: string; label: string; hint: string }[] } | { score?: number; items?: unknown[] } & Record<string, unknown>;

/** What the plan card says about the linked post: the post's real state, not always "draft". */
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
const TONE: Record<string, StatusTone> = { new: "waiting", planned: "progress", in_work: "progress", done: "done", dropped: "muted" };
const BIZ_NAME: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const MODE_WORD: Record<string, string> = { get ai() { return t("content.planBoard.sobranoIi"); }, get rotation() { return t("content.planBoard.poRotaciiBezIi"); }, get manual() { return t("content.planBoard.vruchnuyu"); } };
function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
}
const WEEKDAY = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export function PlanBoard({ initialIdeas, businesses, scope = "all", today, aiReady, canWrite, canApprove, initialRun, initialRejected = null, initialReadiness }: {
  brandLang?: Readonly<Record<string, PlanLang>>; initialIdeas: IdeaView[]; businesses: Biz[]; scope?: Biz | "all"; today: string; aiReady: boolean; canWrite: boolean; canApprove: boolean;
  /** Incident 14.12: the open run read with the page (null = none), so its banner is in the first paint; undefined = unknown, a placeholder keeps its place. */
  initialRun?: Run | null; initialRejected?: RejectedPlan | null; initialReadiness?: Record<string, Readiness>;
}) {
  const toast = useToast();
  const router = useRouter();
  const [ideas, setIdeas] = useState(initialIdeas);
  // Бизнес берём из общего переключателя в шапке (cookie), своего второго переключателя на странице нет.
  const biz: Biz | "all" = businesses.length === 1 ? businesses[0] : scope;
  const [showAllUndated, setShowAllUndated] = useState(false);
  const [undatedQ, setUndatedQ] = useState("");
  // the shown week and the grouping live in the address (`wk=<monday>`, `g=net`): a reload, «Назад» and a link keep them (P1-14)
  const searchParams = useSearchParams();
  // round 2: `?idea=<id>` without `wk` opens the week of that idea (the calendar's «Открыть в Плане» used to land on another week)
  const [offset, setOffsetState] = useState(() => weekOffsetOf(searchParams.get("wk") ?? ideaWeekOf(initialIdeas, searchParams.get("idea")), mondayOf(today)));
  const writeQuery = useCallback((patch: Record<string, string | null>) => {
    try {
      const url = new URL(window.location.href);
      for (const [k, v] of Object.entries(patch)) { if (v === null) url.searchParams.delete(k); else url.searchParams.set(k, v); }
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    } catch { /* only the address bar */ }
  }, []);
  const setOffset = useCallback((next: number | ((o: number) => number)) => {
    setOffsetState((cur) => {
      const n = typeof next === "function" ? next(cur) : next;
      writeQuery({ wk: n === 0 ? null : addDaysYmd(mondayOf(today), n * 7) });
      return n;
    });
  }, [today, writeQuery]);
  const [run, setRun] = useState<Run | null>(initialRun ?? null);
  const [runKnown, setRunKnown] = useState(initialRun !== undefined);
  const [rejected, setRejected] = useState<RejectedPlan | null>(initialRejected);
  const [askReject, setAskReject] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [edit, setEdit] = useState<IdeaView | null>(null);
  const [confirmDel, setConfirmDel] = useState<IdeaView | null>(null);
  const [readiness, setReadiness] = useState<Record<string, Readiness>>(initialReadiness ?? {});
  // «По дням» — the week grid as before; «По сетям» — the same week grouped by network (unified plan). The month is the calendar's view, not a second one here.
  const [view, setViewState] = useState<"days" | "networks">(() => (searchParams.get("g") === "net" ? "networks" : "days"));
  const setView = (v: "days" | "networks") => { setViewState(v); writeQuery({ g: v === "networks" ? "net" : null }); };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // «Список»: the view and its filters live in the URL (pl, pq, ps, pst, pu), so a link or a reload shows the same list.
  const pl = useMemo(() => readPlanList(new URLSearchParams(searchParams.toString())), [searchParams]);
  const setPl = useCallback((on: boolean, p: PlanListParams) => {
    const qs = writePlanList(window.location.search, on, p);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  }, []);

  // Drag-and-drop (mouse and finger): a day keeps the idea's time, «Идеи без даты» takes the date away. Optimistic, with «Отменить».
  async function shift(it: IdeaView, date: string | null, time: string | null, undo = false) {
    setIdeas((l) => l.map((x) => (x.id === it.id ? { ...x, date, time } : x)));
    try {
      await api("/api/content/plan", { method: "POST", body: { action: "move", id: it.id, date, ...(date && time ? { time } : {}) } });
      await reload();
      if (!undo) toast.undo(date ? t("content.planCal.moved", { when: `${labelYmd(date)}${time ? `, ${time}` : ""}` }) : t("content.planCal.undated"), () => shift({ ...it, date, time }, it.date, it.time, true));
    } catch (e) {
      setIdeas((l) => l.map((x) => (x.id === it.id ? { ...x, date: it.date, time: it.time } : x)));
      if (undo) throw e;
      toast.error(e);
    }
  }
  const dnd = useCalendarDrag({
    onDrop: (id, to: DropTarget) => {
      const it = ideas.find((x) => x.id === id);
      if (!it) return;
      const rule = dragRule(asItem(it), { canWrite, canApprove: false });
      if (!rule.draggable) { toast.show({ text: lockText(rule.reason), tone: "neutral" }); return; }
      const plan = planMove(asItem(it), to, toRigaLocalInput(new Date()));
      if (!plan.ok) { if (plan.problem === "past") toast.show({ text: t("content.planCal.past"), tone: "bad" }); return; }
      void shift(it, plan.date, plan.time);
    },
    isAllowed: (id, to) => { const it = ideas.find((x) => x.id === id); return !!it && planMove(asItem(it), to, toRigaLocalInput(new Date())).ok; },
  });
  const bindIdea = (it: IdeaView): Bind => dnd.bind({ key: it.id, label: it.title }, dragRule(asItem(it), { canWrite, canApprove: false }).draggable);

  const monday = addDaysYmd(mondayOf(today), offset * 7);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysYmd(monday, i)), [monday]);
  const visible = useMemo(() => ideas.filter((i) => (biz === "all" || i.business === biz || i.business === null) && i.status !== "dropped"), [ideas, biz]);
  const undated = visible.filter((i) => !i.date && i.status !== "done");
  const dropped = ideas.filter((i) => i.status === "dropped" && (biz === "all" || i.business === biz)).slice(0, 12);

  const reload = useCallback(async () => {
    const r = await api<{ ideas: IdeaView[] }>("/api/content/plan");
    setIdeas(r.ideas);
  }, []);
  const poll = useCallback(async () => {
    try {
      const r = await api<{ run: Run | null; rejected?: RejectedPlan | null }>("/api/content/plan?run=open");
      setRun(r.run); setRunKnown(true); setRejected(r.rejected ?? null);
      if (r.run && (r.run.run.status === "queued" || r.run.run.status === "running")) timer.current = setTimeout(poll, 2500);
      else if (r.run) await reload();
    } catch { setRunKnown(true); /* the banner just stays as it was */ }
  }, [reload]);
  useEffect(() => { void poll(); return () => { if (timer.current) clearTimeout(timer.current); }; }, [poll]);

  // A6: «Разобрать идею» / «Оценить неделю» run in the worker; while any idea is being analysed the board refreshes itself.
  const [batch, setBatch] = useState<{ ids: string[] } | null>(null);
  // «Реализовать» running on the server (a montage, a carousel being written): the cards follow it too
  const anyQueued = ideas.some((i) => i.ieQueued || i.realise?.status === "working");
  useEffect(() => {
    if (!anyQueued) return;
    const h = setTimeout(() => { void reload().catch(() => {}); }, 4000);
    return () => clearTimeout(h);
  }, [anyQueued, ideas, reload]);
  // `?idea=<id>` (a link from the calendar or the studio) opens that idea once; `make=threads` is the same card, where «Тексты для Threads» lives
  const wantedIdea = searchParams.get("idea");
  const openedIdea = useRef<string | null>(null);
  useEffect(() => {
    if (!wantedIdea || openedIdea.current === wantedIdea) return;
    const found = ideas.find((x) => x.id === wantedIdea);
    if (found) {
      openedIdea.current = wantedIdea; setEdit(found);
      // the window opens over ITS week (not the week that happened to be in the address)
      if (found.date) setOffset(weekOffsetOf(mondayOf(found.date), mondayOf(today)));
    }
  }, [wantedIdea, ideas, setOffset, today]);
  // the open idea follows the reloaded list (its scores appear in the open window)
  useEffect(() => { setEdit((e) => (e ? ideas.find((x) => x.id === e.id) ?? e : e)); }, [ideas]);
  async function analyse(ids: string[], week = false) {
    setBusy(week ? "analyseWeek" : "analyse");
    try {
      const r = await api<{ queued: string[]; skipped: number }>("/api/content/plan", { method: "POST", body: { action: "analyse", ids } });
      if (!r.queued.length) toast.show({ text: t("content.ieAnalyse.skipped"), tone: "neutral" });
      else if (week) { setBatch({ ids: r.queued }); toast.ok(t("content.ieAnalyse.weekStarted", { n: r.queued.length })); }
      await reload();
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  }
  useEffect(() => {
    if (!canWrite || initialReadiness) return; // review-5b: readiness is a write-side check (403 for a viewer); read with the page when it could be
    for (const b of businesses) api<{ readiness: Readiness }>("/api/content/plan", { method: "POST", body: { action: "readiness", business: b } }).then((r) => setReadiness((x) => ({ ...x, [b]: r.readiness }))).catch(() => {});
  }, [businesses, canWrite, initialReadiness]);

  async function act<T>(key: string, body: Record<string, unknown>, ok?: string): Promise<T | null> {
    setBusy(key);
    try { const r = await api<T>("/api/content/plan", { method: "POST", body }); if (ok) toast.ok(ok); await reload(); return r; }
    catch (e) { toast.error(e); return null; } finally { setBusy(null); }
  }
  async function decide(decision: "approve" | "reject") {
    if (!run?.approvalId) return;
    const runId = run.run.id;
    setBusy("decide");
    try {
      await api(`/api/approvals/${run.approvalId}/decide`, { method: "POST", body: { decision } });
      // incident 14.12: the «Нет» is undone from the toast for 10 s; later «Вернуть план» on the banner does the same
      if (decision === "reject") toast.undo(t("content.planBoard.planOtklonen"), () => restoreRun(runId, true), 10_000);
      else toast.ok(t("content.planBoard.planUtverzhdenIdeiV"));
      await reload(); await poll();
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  }
  /** «Вернуть план» / «Отменить» of the toast: the ideas the rejection took away come back and the plan waits for a decision again. */
  async function restoreRun(runId: string, fromUndo = false) {
    setBusy("restore");
    try {
      await api("/api/content/plan", { method: "POST", body: { action: "restoreRun", runId } });
      if (!fromUndo) toast.ok(t("content.planBoard.planRestored"));
      setRejected(null);
      await reload(); await poll();
    } catch (e) { if (fromUndo) throw e; toast.error(e); } finally { setBusy(null); }
  }

  // redesign 13.12: the screen never turns the week by itself after the ideas are ready (it moved under the person's eyes);
  // when the proposal is on another week, the waiting card offers «Показать неделю …» instead.
  const building = run && (run.run.status === "queued" || run.run.status === "running");
  const waiting = run && run.run.status === "done" && run.approvalStatus === "pending";
  const runMonday = (() => {
    const dates = (run?.ideas ?? []).map((i) => i.date).filter((d): d is string => !!d).sort();
    return dates.length ? mondayOf(dates[0]!) : null;
  })();
  const runOffset = runMonday ? Math.round((Date.parse(runMonday) - Date.parse(mondayOf(today))) / (7 * 86400000)) : null;
  const weekHasIdeas = visible.some((x) => x.date && x.date >= monday && x.date <= addDaysYmd(monday, 6));
  const businessesInRun = run?.run.businesses ?? [];
  const waitingElsewhere = !!waiting && runOffset !== null && runOffset !== offset;
  // round 7: a past week gets no «Предложить идеи на неделю» (it proposed a plan for days that passed): «Неделя прошла» + the current week
  const pastWeek = addDaysYmd(monday, 6) < today;
  const primary = planPrimary({ runKnown, waiting: !!waiting, building: !!building, weekHasIdeas, canApprove, waitingElsewhere, pastWeek });
  // «Предложить идеи на неделю» proposes for the week on screen (a past week: from this week on)
  const proposeHref = offset > 0 ? `/content/plan/studio?from=${monday}` : "/content/plan/studio";

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {!pl.on && <>
          <button className="btn-ghost px-3" onClick={() => setOffset((o) => o - 1)} aria-label={t("content.planBoard.proshlayaNedelya")}>←</button>
          <span className="text-sm font-bold">{labelYmd(monday)} — {labelYmd(addDaysYmd(monday, 6))}</span>
          <button className="btn-ghost px-3" onClick={() => setOffset((o) => o + 1)} aria-label={t("content.planBoard.sleduyuschayaNedelya")}>→</button>
          {offset !== 0 && <button className="btn-quiet" onClick={() => setOffset(0)}>{t("content.planBoard.segodnya")}</button>}
          </>}
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost px-3" onClick={() => setAddOpen(true)}>{t("content.planBoard.dobavitIdeyu")}</button>
            {/* one primary per state: «Предложить идеи на неделю» only while the week is empty and nothing waits for approval */}
            {pastWeek
              ? <span className="inline-flex items-center gap-2 text-sm text-muted" data-testid="plan-week-past">{t("content.planBoard.weekPast")}<button type="button" className="btn-ghost px-3" onClick={() => setOffset(0)}>{t("content.planBoard.toThisWeek")}</button></span>
              : <Link href={proposeHref} className={clsx(primary === "propose" ? "btn-primary" : "btn-ghost", "px-3")} data-primary={primary === "propose" ? "" : undefined} aria-disabled={!!building} data-testid="plan-propose">{t("content.planBoard.sobratNedelyu")}</Link>}
          </div>
        )}
      </header>

      {Object.entries(readiness).some(([b, r]) => (biz === "all" || biz === b) && (r as { missing?: unknown[] }).missing?.length) && (
        <div className="card flex flex-wrap items-start gap-3 border-warn/40 bg-warn/5 p-3 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{t("content.planBoard.brendZapolnenNePolnostyu")}</p>
            {Object.entries(readiness).filter(([b]) => biz === "all" || biz === b).map(([b, r]) => {
              const miss = (r as { missing?: { label: string }[] }).missing ?? [];
              return miss.length ? <p key={b} className="text-muted">{BIZ_NAME[b]}: {miss.map((m) => m.label).join(", ")}</p> : null;
            })}
          </div>
          <Link href="/content/knowledge" className="btn-ghost px-3">{t("content.planBoard.zapolnitBrend")}</Link>
        </div>
      )}

      {building && (
        <div className="card flex items-center gap-3 p-3 text-sm" role="status">
          <span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />
          <span className="min-w-0">
            {t("content.planBoard.sobiraemNedelyuMozhnoUyti", { b: businessesInRun.map((b) => BIZ_NAME[b]).join(", ") })}
            {run?.run.params.ie && <span className="block text-micro text-muted">Единый план: идеи, разбор и три оценки, тексты для {run.run.params.ie.networks.map((n) => enumLabel("network", n)).join(", ")}. Обычно до трёх минут.</span>}
          </span>
        </div>
      )}
      {run?.run.status === "failed" && <div className="card border-bad/40 p-3 text-sm text-bad-text" role="alert">{run.run.error ?? t("content.planBoard.neUdalosSobratPlan")} <Link className="btn-quiet" href="/content/plan/studio">{t("content.planBoard.povtorit")}</Link></div>}
      {waiting && run && waitingElsewhere && runMonday && (
        // round 4: the plan of another week is a light banner — the empty week on screen keeps «Предложить идеи на неделю» as its main button
        <div className="card flex flex-wrap items-center gap-3 p-3 text-sm" role="status" data-testid="plan-waiting-elsewhere">
          <span className="min-w-0 flex-1">{t("content.planBoard.waitingOther", { from: labelYmd(runMonday), to: labelYmd(addDaysYmd(runMonday, 6)) })}</span>
          <button type="button" className="btn-ghost px-3" onClick={() => setOffset(runOffset!)} data-testid="plan-show-run-week">{t("content.planBoard.showIt")}</button>
        </div>
      )}
      {!runKnown && <PlanBannerPlaceholder />}
      {waiting && run && !waitingElsewhere && (
        <PlanWaitingCard title={`${t("content.planBoard.planGotovKUtverzhdeniyu")}${run.run.params.trial ? t("content.planBoard.probnayaNedelya") : ""}`}
          canApprove={canApprove} approvePrimary={primary === "approve"} busy={busy === "decide"} decisionsHref="/decisions?kind=content.plan"
          onApprove={() => void decide("approve")} onAskReject={() => setAskReject(true)}
          note={<>
            <p>{t("content.planBoard.posleUtverditIdeiStanut", { monday: nbsp(labelYmd(runMonday ?? monday)), monday2: nbsp(labelYmd(addDaysYmd(runMonday ?? monday, 6))) })}</p>
            {run.run.params.trial && run.run.params.remainingWeeks > 0 && <p>{t("content.planBoard.esliProbnayaNedelyaPodoydet", { remainingWeeks: run.run.params.remainingWeeks })}</p>}
          </>}>
          <ul className="space-y-1 text-sm text-muted">
            {Object.entries(run.run.result?.perBusiness ?? {}).map(([b, v]) => {
              // round 4: the same count as the week, the list and the calendar — the run's Threads texts included and named
              const c = runIdeaCounts(ideas, run.run.id, b);
              const total = c.total || v.ideaIds.length;
              const modeword = MODE_WORD[v.mode] ?? v.mode;
              return <li key={b} data-testid="plan-run-count">{c.threads ? t("content.planBoard.runIdeasSplit", { bizname: BIZ_NAME[b], n: total, feed: c.feed, threads: c.threads, modeword }) : t("content.planBoard.runIdeas", { bizname: BIZ_NAME[b], n: total, modeword })}{v.note ? ` — ${v.note}` : ""}</li>;
            })}
          </ul>
        </PlanWaitingCard>
      )}
      {/* round 6: a light plate of its own, only on the rejected plan's week; with a newer plan of that week — no «Вернуть план» */}
      {!waiting && !building && rejected && rejectedOnWeek(rejected, monday, addDaysYmd(monday, 6)) && (
        <PlanRejectedBanner from={labelYmd(rejected.from)} to={labelYmd(rejected.to)} n={rejected.ideas} newer={!!rejected.newer} canRestore={canWrite} busy={busy === "restore"} onRestore={() => void restoreRun(rejected.runId)} />
      )}
      {(() => {
        if (!askReject || !run) return null;
        const week = { from: labelYmd(runMonday ?? monday), to: labelYmd(addDaysYmd(runMonday ?? monday, 6)) };
        const n = Object.keys(run.run.result?.perBusiness ?? {}).reduce((sum, b) => sum + (runIdeaCounts(ideas, run.run.id, b).total || (run.run.result?.perBusiness?.[b]?.ideaIds.length ?? 0)), 0);
        const text = planRejectText({ ...week, n });
        return <ConfirmDialog open danger focusCancel title={text.title} description={text.description} confirmLabel={t("content.common.otklonit")} cancelLabel={t("content.common.otmena")} busy={busy === "decide"}
          onClose={() => setAskReject(false)} onConfirm={async () => { await decide("reject"); setAskReject(false); }} />;
      })()}

      {!pl.on && (
      <FilterChips label={t("content.wp4.view.group")} value={view} onChange={(v) => setView(v === "networks" ? "networks" : "days")}
        options={[{ value: "days", label: t("content.wp4.view.byDay") }, { value: "networks", label: t("content.wp4.view.byNetwork") }]} />
      )}

      {canWrite && (() => {
        const week = visible.filter((x) => !x.threads && x.business && x.date && x.date >= monday && x.date <= addDaysYmd(monday, 6));
        const todo = week.filter((x) => (!x.ie || x.ieStale) && !x.ieQueued);
        const queued = week.filter((x) => x.ieQueued);
        const mine = batch ? batch.ids.filter((id) => ideas.some((x) => x.id === id)) : [];
        const left = mine.filter((id) => ideas.find((x) => x.id === id)?.ieQueued).length;
        const total = mine.length || queued.length;
        const doneN = mine.length ? mine.length - left : 0;
        if (!todo.length && !queued.length) return null;
        return (
          <div className="card sticky top-2 z-10 flex flex-wrap items-center gap-3 p-3 text-sm" data-testid="plan-analyse-week">
            {queued.length ? (
              <div className="min-w-0 flex-1 space-y-1" role="status">
                <p className="flex items-center gap-2"><span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />{mine.length ? t("content.ieAnalyse.progress", { done: doneN, total }) : t("content.ieAnalyse.progressN", { n: queued.length })}</p>
                {mine.length > 0 && <div className="h-1.5 overflow-hidden rounded-full bg-stone-2"><div className="h-full bg-ink transition-all" style={{ width: `${Math.round((doneN / Math.max(1, total)) * 100)}%` }} /></div>}
                <p className="text-micro text-muted">{t("content.ieAnalyse.progressHint")}</p>
              </div>
            ) : (
              <p className="min-w-0 flex-1">{t("content.ieAnalyse.weekTodo", { n: todo.length })}<span className="block text-micro text-muted">{t("content.ieAnalyse.weekHint")}</span></p>
            )}
            {todo.length > 0 && <button type="button" className="btn-ghost px-3" disabled={!!busy} onClick={() => analyse(todo.map((x) => x.id), true)}>{busy === "analyseWeek" ? "…" : t("content.ieAnalyse.week", { n: todo.length })}</button>}
          </div>
        );
      })()}

      {pl.on ? (
        <PlanList ideas={visible} setIdeas={setIdeas} params={pl.params} onParams={(p) => setPl(true, p)} canWrite={canWrite} today={today} postLabel={(st) => postLabel(st, t)} onOpen={setEdit} reload={reload} />
      ) : (<>
      {view === "networks" ? <NetworkColumns ideas={visible.filter((x) => x.date && x.date >= monday && x.date <= addDaysYmd(monday, 6))} today={today} onOpen={setEdit} /> : (
      <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7">
        {days.map((d, i) => {
          const items = visible.filter((x) => x.date === d).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
          return (
            <div key={d} data-drop-day={d} className={clsx("card min-h-32 p-2.5 transition-colors", d === today && "border-primary", dropClass(dnd.drag, d, dnd.allowed))}>
              <div className="mb-2 flex items-baseline justify-between px-1">
                <span className="text-xs font-bold text-muted">{WEEKDAY[i]}</span>
                <span className={clsx("num text-sm", d === today && "text-primary")}>{Number(d.slice(8))}</span>
              </div>
              <div className="space-y-1.5">
                {items.map((it) => <IdeaCard key={it.id} it={it} today={today} onOpen={() => setEdit(it)} bind={bindIdea(it)} dragging={dnd.drag?.payload.key === it.id} />)}
                {!items.length && <p className="px-1 text-xs text-muted/70">—</p>}
              </div>
            </div>
          );
        })}
      </div>
      )}

      <section data-drop-day="" className={clsx("space-y-2 rounded-xl transition-colors", dropClass(dnd.drag, null, dnd.allowed))}>
        <h2 className="h2">{t("content.planBoard.ideiBezDaty")}</h2>
        {dnd.drag && <p className="text-xs text-muted">{t("content.planCal.dropUndated")}</p>}
        {undated.length ? (
          <>
            {undated.length > 6 && (
              <input className="input max-w-sm" type="search" placeholder={t("content.planBoard.naytiIdeyu")} aria-label={t("content.planBoard.naytiIdeyuBezDaty")} value={undatedQ} onChange={(e) => setUndatedQ(e.target.value)} />
            )}
            {(() => {
              const q = undatedQ.trim().toLowerCase();
              const found = q ? undated.filter((i) => i.title.toLowerCase().includes(q)) : undated;
              const list = showAllUndated || q ? found : found.slice(0, 6);
              return (
                <>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{list.map((it) => <IdeaCard key={it.id} it={it} today={today} onOpen={() => setEdit(it)} bind={bindIdea(it)} dragging={dnd.drag?.payload.key === it.id} wide />)}</div>
                  {!q && found.length > 6 && <button type="button" className="btn-ghost px-3" onClick={() => setShowAllUndated((v) => !v)}>{showAllUndated ? t("content.planBoard.svernut") : t("content.planBoard.pokazatVse", { length: found.length })}</button>}
                  {q && !found.length && <p className="text-sm text-muted">{t("content.planBoard.nichegoNeNashlos")}</p>}
                </>
              );
            })()}
          </>
        ) : <EmptyState bare type="first" title={t("content.planBoard.ideyBezDatyNet")} text={canWrite ? undatedEmptyText(weekHasIdeas || !!run) : undefined} />}
      </section>

      </>)}
      {/* redesign 13.12: leaders, montage analysis and plan drafts are analytics, not the main path — one closed section at the bottom */}
      <details className="card p-3" data-testid="plan-analytics">
        <summary className="cursor-pointer text-sm font-semibold">{t("content.planBoard.analytics")} <span className="font-normal text-muted">· {t("content.planBoard.analyticsHint")}</span></summary>
        <div className="mt-3 space-y-5">
      {canWrite && <PlanAutopilot ideas={visible.filter((x) => !x.date || (x.date >= monday && x.date <= addDaysYmd(monday, 6)) || x.planRunId === run?.run.id)} busy={busy === "draft"}
        onMake={async (idea, language) => { const r = await act<{ postId?: string }>("draft", { action: "draft", id: idea.id, ...(language ? { language } : {}) }, t("content.planBoard.chernovikSozdan")); if (r?.postId) router.push(`/content/posts/${r.postId}`); }} />}
      {(biz === "all" ? businesses : [biz]).map((b) => <IdeaBoard key={b} business={b} />)}
      {(biz === "all" ? businesses : [biz]).map((b) => <MontageBoard key={`m-${b}`} business={b} />)}
        </div>
      </details>

      {dropped.length > 0 && (
        <details className="card p-3">
          <summary className="cursor-pointer text-sm font-semibold">{t("content.planBoard.ubrannyeIdei", { length: dropped.length })}</summary>
          <ul className="mt-2 space-y-1">
            {dropped.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-sm"><span className="truncate text-muted">{d.title}</span>
                {canWrite && <span className="flex shrink-0 gap-1"><button className="btn-quiet" onClick={() => act("restore", { action: "restore", id: d.id }, t("content.planBoard.ideyaVernulas"))}>{t("content.planBoard.vernut")}</button>{!d.postId && <button className="btn-quiet text-bad-text" onClick={() => setConfirmDel(d)}>{t("content.common.udalit")}</button>}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {addOpen && <AddDialog businesses={businesses} defaultBiz={biz === "all" ? businesses[0] : biz} onClose={() => setAddOpen(false)} onSave={async (b) => { const r = await act("create", { action: "create", ...b }, t("content.planBoard.ideyaDobavlena")); if (r) setAddOpen(false); }} />}
      {edit && <IdeaDialog it={edit} businesses={businesses} canWrite={canWrite} busy={busy} onClose={() => setEdit(null)} onReload={() => void reload()} onAnalyse={() => analyse([edit.id])}
        onAct={async (body, ok) => { const r = await act<{ postId?: string; labItemId?: string; idea?: IdeaView; note?: string }>(String(body.action), { ...body, id: edit.id }, ok); if (r) setEdit(null); if (r?.postId && body.action === "draft") router.push(`/content/posts/${r.postId}`); return r; }} />}
      <DragGhost drag={dnd.drag} allowed={dnd.allowed} where={dnd.drag?.target ? (dnd.allowed ? (dnd.drag.target.day ? labelYmd(dnd.drag.target.day) : t("content.planBoard.ideiBezDaty")) : t("content.planCal.notHere")) : undefined} />
      <ConfirmDialog open={!!confirmDel} onClose={() => setConfirmDel(null)} danger title={t("content.planBoard.udalitIdeyuNasovsem")} description={confirmDel?.title} confirmLabel={t("content.common.udalit")} busy={busy === "delete"}
        onConfirm={async () => { if (confirmDel) { await act("delete", { action: "delete", id: confirmDel.id }, t("content.planBoard.udaleno")); setConfirmDel(null); } }} />
    </div>
  );
}

function IdeaCard({ it, today, onOpen, bind, dragging, wide }: { it: IdeaView; today: string; onOpen: () => void; bind?: Bind; dragging?: boolean; wide?: boolean }) {
  // Дата уже прошла, а пост не отмечен как готовый: не пишем «В плане», а честно «Не вышел».
  const missed = !!it.date && it.date < today && (it.status === "planned" || it.status === "new");
  return (
    <button type="button" {...bind} onClick={onOpen}
      className={clsx("w-full select-none rounded-lg border px-2 py-1.5 text-left text-xs hover:border-primary", it.status === "new" ? "border-dashed border-line bg-stone-2/60" : "border-line bg-white", wide && "text-sm", bind?.["data-drag"] === "on" && "cursor-grab", dragging && "opacity-40 ring-2 ring-primary")}>
      <span className="flex flex-wrap items-center gap-x-1.5 text-muted"><span className="num font-bold">{it.time ?? ""}</span><span>{it.threads ? `Threads · ${enumLabel("kind", it.threads.kind)}` : FORMAT_LABEL[it.format]}</span>{it.business && <span className="ml-auto">{BIZ_NAME[it.business]}</span>}</span>
      <span className="mt-0.5 block font-semibold leading-snug text-ink">{it.title}</span>
      {it.ie && !it.threads && <IdeaScoreMini ie={it.ie} />}
      {it.ieQueued && <span className="mt-1 flex items-center gap-1 text-micro text-muted"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-2" />{t("content.ieAnalyse.cardWorking")}</span>}
      {it.ie?.lineage && !it.threads && <span className="mt-1 block text-micro text-warn-text">{it.ie.lineage === "leader-rework" ? IE_TEXT.lineageRework : IE_TEXT.lineageSimilar}</span>}
      {it.ie?.planLeader && !it.threads && <span className="mt-1 block text-micro font-semibold text-ink">{IE_TEXT.planLeader}</span>}
      <span className="mt-1 flex flex-wrap items-center gap-1">{missed && !it.postId ? <StatusPill tone="waiting">{t("content.planBoard.neVyshel")}</StatusPill> : <StatusPill tone={TONE[it.status] ?? "neutral"}>{IDEA_STATUS_LABEL[it.status]}</StatusPill>}<RealiseNote it={it} /></span>
    </button>
  );
}

/** The card's word about what was made from the idea: «делается» while the server works, the failure, else the post's own state. */
function RealiseNote({ it }: { it: IdeaView }) {
  const st = it.realise?.status;
  if (st === "working") return <span className="flex items-center gap-1 text-ink-2" data-testid="idea-card-working"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-2" />{t("content.realise.status.working")}</span>;
  if (st === "failed") return <span className="text-bad-text">{t("content.realise.status.failedShort")}</span>;
  return it.postId ? <span className="text-ink-2">{postLabel(it.postStatus, t)}</span> : null;
}

function AddDialog({ businesses, defaultBiz, onClose, onSave }: { businesses: Biz[]; defaultBiz: Biz; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<void> }) {
  const [title, setTitle] = useState(""), [business, setBusiness] = useState<Biz>(defaultBiz), [format, setFormat] = useState("carousel"), [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onClose={onClose} title={t("content.planBoard.novayaIdeya")} footer={<><button className="btn-quiet min-h-[44px]" onClick={onClose}>{t("content.common.otmena")}</button>
      <button className="btn-primary min-h-[44px]" disabled={busy || !title.trim()} onClick={async () => { setBusy(true); await onSave({ title, business, format, date: date || null }); setBusy(false); }}>{t("content.common.dobavit")}</button></>}>
      <div className="space-y-3 text-sm">
        <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.temaOdnoyStrokoy")}</span><input className="input" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        {businesses.length > 1 && <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.biznes")}</span><select className="input" value={business} onChange={(e) => setBusiness(e.target.value as Biz)}>{businesses.map((b) => <option key={b} value={b}>{BIZ_NAME[b]}</option>)}</select></label>}
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.format")}</span><select className="input" value={format} onChange={(e) => setFormat(e.target.value)}>{Object.entries(FORMAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.den")}</span><input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
      </div>
    </Dialog>
  );
}

function IdeaDialog({ it, businesses, canWrite, busy, onClose, onReload, onAct, onAnalyse }: { it: IdeaView; businesses: Biz[]; canWrite: boolean; busy: string | null; onClose: () => void; onReload: () => void; onAct: (body: Record<string, unknown>, ok?: string) => Promise<unknown>; onAnalyse: () => void }) {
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
    <Dialog open onClose={onClose} focusTitle title={`${it.threads ? "Threads" : FORMAT_LABEL[it.format]} · ${IDEA_STATUS_LABEL[it.status]}`} size="lg"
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
        {!it.threads && it.business && <RealiseBlock it={it} canWrite={canWrite} dirty={dirty} />}
        {canWrite && !it.threads && (
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            {/* round 4: the SAME list as the calendar's «⋯» (idea-menu.ts): Перенести · Повторить · Сделать как… · Разобрать заново · Заменить ·
                Проверить идею · ── · Убрать из плана («Открыть в плане» only outside the plan) */}
            <IdeaMore label={t("content.planBoard.ideaMore")} items={[
              ...ideaMenuKeys({ analysed: !!it.ie, threads: threadsOn, used, business: !!it.business, where: "plan", canMove: it.status !== "dropped", canRepeat: !!it.date && it.status !== "dropped" }).flatMap((key): IdeaMoreItem[] => {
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
      <p className="text-micro font-semibold text-muted">Threads · {enumLabel("kind", th.kind)}{th.topicTag ? ` · тема: ${th.topicTag}` : ""}</p>
      <p className="whitespace-pre-line">{th.text}</p>
      {th.pollOptions?.length ? <p className="text-micro text-muted">Варианты опроса: {th.pollOptions.join(" · ")}</p> : null}
      {th.photoBrief && <p className="text-micro text-muted">Какое фото приложить: {th.photoBrief}</p>}
      {th.replyIdea && <p className="text-micro text-muted">Ответ под постом: {th.replyIdea}</p>}
      <p className="text-micro text-muted">Правится и одобряется в «Ленте Threads». Публикации отсюда нет.</p>
      {/* round 7: the same link as «Список идей» and the calendar panel — the week of this text in «Лента Threads» */}
      <Link className="btn-ghost mt-1 inline-flex min-h-[40px] px-3" href={threadsHref(date)} data-testid="idea-threads-open">{t("content.planList.openThreads")}</Link>
    </div>
  );
}

const NETWORK_COLS: { key: IdeaNetwork; label: string }[] = [{ key: "instagram", label: "Instagram" }, { key: "facebook", label: "Facebook" }, { key: "threads", label: "Threads" }];

/** «По сетям»: the week of the unified plan in three columns. Old ideas without analysis are Instagram posts. */
function NetworkColumns({ ideas, today, onOpen }: { ideas: IdeaView[]; today: string; onOpen: (it: IdeaView) => void }) {
  const on = (it: IdeaView, n: IdeaNetwork) => (it.threads ? n === "threads" : n === "instagram" ? true : !!it.ie?.channels.some((c) => c.network === n));
  const sorted = [...ideas].sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {NETWORK_COLS.map((c) => {
        const list = sorted.filter((it) => on(it, c.key));
        return (
          <section key={c.key} className="card space-y-1.5 p-2.5" aria-label={c.label}>
            <h3 className="flex items-baseline justify-between px-1 text-small font-bold">{c.label}<span className="num text-micro text-muted">{list.length}</span></h3>
            {list.map((it) => (
              <div key={it.id}>
                <p className="px-1 text-micro text-muted">{it.date ? labelYmd(it.date) : ""}</p>
                <IdeaCard it={it} today={today} onOpen={() => onOpen(it)} wide />
              </div>
            ))}
            {!list.length && <p className="px-1 text-xs text-muted/70">{c.key === "instagram" ? "На этой неделе идей нет" : "Нет идей для этой сети"}</p>}
          </section>
        );
      })}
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
