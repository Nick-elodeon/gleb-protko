"use client";
/**
 * Round 8 (owner 14.12): «План» is ONE view — the calendar. The calendar shows only what is accepted (ideas in the plan, posts); the AI's
 * proposals for the week on screen wait in «Предложения ИИ» right under it. Below them two short closed lists: «Идеи без даты» and
 * «Убранные идеи». The idea window opens over the calendar (`?idea=<id>`, the calendar's side panel and «⋯», a proposal row).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm";
import { CalendarPage, type CalendarPeriod } from "@/components/content/cal/calendar-page";
import type { IdeaView } from "@/lib/content/d/ideas";
import { labelYmd, addDaysYmd, FORMAT_LABEL, type Biz } from "@/lib/content/d/pure";
import { runsOf } from "@/lib/content/plan-proposals-view";
import { t } from "@/i18n";
import { IdeaDialog, BIZ_NAME } from "./idea-dialog";
import { ProposalsBlock, type ProposalsData, type Readiness } from "./proposals-block";
import { planRejectText } from "./plan-waiting";

type Brand = { slug: string; name: string };
type Side = { undated: IdeaView[]; dropped: IdeaView[] };
type Closed = null | "approved" | "rejected";
type Accepted = { accepted: number; closed: Record<string, Closed>; moved?: { id: string; date: string; time: string }[] };

export function PlanScreen({ brands, canCreate, canWrite, canApprove, today, nowTime, initial, initialSide, readiness }: {
  brands: Brand[]; canCreate: boolean; canWrite: boolean; canApprove: boolean; today: string;
  /** Round 9: the business's clock when the page was made («14:05», Riga): today's proposals at an earlier hour say «время прошло». */
  nowTime?: string;
  initial: ProposalsData; initialSide: Side; readiness?: Readiness;
}) {
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [data, setData] = useState<ProposalsData>(initial);
  const [side, setSide] = useState<Side>(initialSide);
  const [busy, setBusy] = useState<string | null>(null);
  const [edit, setEdit] = useState<IdeaView | null>(null);
  const [askReject, setAskReject] = useState<IdeaView[] | null>(null);
  const calendarReload = useRef<() => void>(() => {});
  const goTo = useRef<(day: string) => void>(() => {});
  const slugs = brands.map((b) => b.slug);
  const businesses = slugs as Biz[];
  const canDecide = canApprove;

  const reload = useCallback(async () => {
    const [p, s] = await Promise.all([
      api<ProposalsData>("/api/content/plan?proposals=1").catch(() => null),
      api<Side>("/api/content/plan?side=1").catch(() => null),
    ]);
    if (p) setData(p);
    if (s) setSide(s);
    calendarReload.current();
    return p;
  }, []);

  // a plan being built: the block follows it (every 2.5 s) and shows its proposals when they are ready — the week never turns by itself
  const building = !!data.open && (data.open.run.status === "queued" || data.open.run.status === "running");
  useEffect(() => {
    if (!building) return;
    const h = setTimeout(() => { void reload(); }, 2500);
    return () => clearTimeout(h);
  }, [building, data, reload]);

  // `?idea=<id>` (the calendar's panel and «⋯», the studio, trends) opens that idea's window over the calendar, once per address
  const wanted = searchParams.get("idea");
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!wanted || opened.current === wanted) return;
    opened.current = wanted;
    const local = data.ideas.find((x) => x.id === wanted) ?? side.undated.find((x) => x.id === wanted);
    if (local) { setEdit(local); return; }
    api<{ idea: IdeaView }>(`/api/content/plan?id=${encodeURIComponent(wanted)}`).then((r) => setEdit(r.idea)).catch((e) => toast.error(e));
  }, [wanted, data.ideas, side.undated, toast]);
  const closeIdea = () => {
    setEdit(null);
    opened.current = null;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("idea") || url.searchParams.has("more")) {
        url.searchParams.delete("idea"); url.searchParams.delete("more"); url.searchParams.delete("make");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
      }
    } catch { /* the address bar only */ }
  };
  const isProposal = (it: IdeaView) => data.ideas.some((x) => x.id === it.id);

  async function post<T>(key: string, body: Record<string, unknown>): Promise<T | null> {
    setBusy(key);
    try { return await api<T>("/api/content/plan", { method: "POST", body }); }
    catch (e) { toast.error(e); return null; }
    finally { setBusy(null); }
  }
  const closedNote = (closed: Record<string, Closed> | Closed | undefined) => {
    const list = closed && typeof closed === "object" ? Object.values(closed) : [closed];
    if (list.includes("approved")) toast.ok(t("content.proposals.closedApproved"));
  };

  async function take(it: IdeaView) {
    const r = await post<Accepted>("take", { action: "acceptIdeas", ids: [it.id] });
    if (!r) return;
    // round 9: a proposal whose time had passed was put on the nearest free time by the server — the toast names the new time
    const moved = r.moved?.find((m) => m.id === it.id);
    toast.ok(moved ? t("content.proposals.takenMoved", { when: `${labelYmd(moved.date)}, ${moved.time}` }) : t("content.proposals.taken", { when: `${it.date ? labelYmd(it.date) : ""}${it.time ? `, ${it.time}` : ""}` }));
    closedNote(r.closed);
    if (edit?.id === it.id) closeIdea();
    await reload();
  }
  async function takeAll(list: IdeaView[]) {
    const r = await post<Accepted>("takeAll", { action: "acceptIdeas", ids: list.map((x) => x.id) });
    if (!r) return;
    toast.ok(t("content.proposals.takenAll", { n: r.accepted }));
    for (const m of r.moved ?? []) toast.ok(t("content.proposals.takenMoved", { when: `${labelYmd(m.date)}, ${m.time}` }));
    closedNote(r.closed);
    await reload();
  }
  async function drop(it: IdeaView) {
    const r = await post<{ closed: Closed; runId: string }>("drop", { action: "drop", id: it.id });
    if (!r) return;
    if (edit?.id === it.id) closeIdea();
    // «Отменить»: the proposal comes back (the last one closed the plan → the whole plan comes back, the same as «Вернуть план»)
    toast.undo(r.closed === "rejected" ? t("content.proposals.droppedLast") : t("content.proposals.dropped"), async () => {
      if (r.closed === "rejected") await api("/api/content/plan", { method: "POST", body: { action: "restoreRun", runId: r.runId } });
      else await api("/api/content/plan", { method: "POST", body: { action: "restore", id: it.id } });
      await reload();
    }, 10_000);
    await reload();
  }
  async function rejectAll(list: IdeaView[]) {
    const runIds = runsOf(list);
    setBusy("reject");
    try {
      for (const runId of runIds) await api("/api/content/plan", { method: "POST", body: { action: "rejectRun", runId } });
      // incident 14.12: the «Нет» is undone from the toast for 10 s; later «Вернуть план» in the block does the same
      toast.undo(t("content.planBoard.planOtklonen"), async () => {
        for (const runId of runIds) await api("/api/content/plan", { method: "POST", body: { action: "restoreRun", runId } });
        await reload();
      }, 10_000);
    } catch (e) { toast.error(e); } finally { setBusy(null); setAskReject(null); }
    await reload();
  }
  async function restoreRun(runId: string) {
    const r = await post("restore", { action: "restoreRun", runId });
    if (r) { toast.ok(t("content.planBoard.planRestored")); await reload(); }
  }

  const rejectText = (() => {
    if (!askReject) return null;
    const runIds = runsOf(askReject);
    const runs = data.runs.filter((r) => runIds.includes(r.runId));
    const from = runs.map((r) => r.from).filter(Boolean).sort()[0] ?? askReject[0]?.date ?? today;
    const to = runs.map((r) => addDaysYmd(r.from, Math.max(1, r.days) - 1)).sort().at(-1) ?? addDaysYmd(from, 6);
    // the whole plan goes (its other weeks too): the confirmation counts every proposal of these plans, not only the week on screen
    const n = data.ideas.filter((i) => i.planRunId && runIds.includes(i.planRunId)).length;
    return planRejectText({ from: labelYmd(from), to: labelYmd(to), n });
  })();

  const below = (p: CalendarPeriod) => {
    calendarReload.current = p.reload;
    goTo.current = p.goTo;
    return (
      <div className="space-y-4" data-testid="plan-below">
        <ProposalsBlock data={data} period={{ from: p.from, to: p.to, brand: p.brand, month: p.view === "month" }} brands={slugs} today={today} nowTime={nowTime} held={p.held}
          canWrite={canWrite} canDecide={canDecide} busy={busy} readiness={readiness}
          onOpen={setEdit} onTake={(it) => void take(it)} onDrop={(it) => void drop(it)} onTakeAll={(l) => void takeAll(l)}
          onAskReject={setAskReject} onRestore={(id) => void restoreRun(id)} onShowWeek={(monday) => p.goTo(monday)} />
        <SideLists side={side} canWrite={canWrite} busy={busy} onOpen={setEdit}
          rejected={data.rejected && !data.rejected.newer ? data.rejected : null} onRestoreRun={(id) => void restoreRun(id)}
          onRestore={async (it) => { const r = await post("restoreIdea", { action: "restore", id: it.id }); if (r) { toast.ok(t("content.planBoard.ideyaVernulas")); await reload(); } }} />
      </div>
    );
  };

  return (
    <>
      <CalendarPage brands={brands} canCreate={canCreate} plan below={below} />
      {edit && (
        <IdeaDialog it={edit} businesses={businesses} canWrite={canWrite} busy={busy} onClose={closeIdea} onReload={() => void reload()}
          onAnalyse={async () => { const r = await post<{ queued: string[] }>("analyse", { action: "analyse", ids: [edit.id] }); if (r && !r.queued.length) toast.show({ text: t("content.ieAnalyse.skipped"), tone: "neutral" }); await reload(); }}
          proposal={isProposal(edit) ? { canDecide, onTake: () => void take(edit), onDrop: () => void drop(edit), decisionsHref: "/decisions?kind=content.plan" } : null}
          onAct={async (body, ok) => {
            if (body.action === "drop" && isProposal(edit)) { await drop(edit); return null; }
            if (body.action === "update") {
              // an in-place edit: the window stays open, the idea is refreshed from the answer, the error goes to the field (it throws)
              const r = await api<{ idea?: IdeaView }>("/api/content/plan", { method: "POST", body: { ...body, id: edit.id } });
              if (r.idea) setEdit(r.idea);
              void reload();
              return r;
            }
            const r = await post<{ postId?: string; idea?: IdeaView }>(String(body.action), { ...body, id: edit.id });
            if (r) { if (ok) toast.ok(ok); closeIdea(); await reload(); if (r.postId && body.action === "draft") router.push(`/content/posts/${r.postId}`); }
            return r;
          }} />
      )}
      <ConfirmDialog open={!!askReject && !!rejectText} danger focusCancel title={rejectText?.title ?? ""} description={rejectText?.description}
        confirmLabel={t("content.common.otklonit")} cancelLabel={t("content.common.otmena")} busy={busy === "reject"}
        onClose={() => setAskReject(null)} onConfirm={async () => { if (askReject) await rejectAll(askReject); }} />
    </>
  );
}

/**
 * «Идеи без даты» and «Убранные идеи»: closed, short, under the proposals. Round 9: the count is said here only (the calendar no longer
 * repeats «Без даты: N»); a rejected plan is brought back from «Убранные идеи» («Вернуть весь прежний план»), not from a plate next to
 * the new proposals of the same week.
 */
function SideLists({ side, canWrite, busy, onOpen, onRestore, rejected, onRestoreRun }: {
  side: Side; canWrite: boolean; busy: string | null; onOpen: (it: IdeaView) => void; onRestore: (it: IdeaView) => void;
  rejected?: { runId: string; from: string; to: string } | null; onRestoreRun?: (runId: string) => void;
}) {
  return (
    <>
      {side.undated.length > 0 && (
        <details id="plan-undated" className="card scroll-mt-20 p-3" data-testid="plan-undated">
          <summary className="cursor-pointer text-sm font-semibold">{t("content.planBoard.ideiBezDaty")} ({side.undated.length})</summary>
          <p className="mt-2 text-xs text-muted">{t("content.proposals.undatedHint")}</p>
          <ul className="mt-2 space-y-1">
            {side.undated.map((it) => (
              <li key={it.id}><button type="button" className="w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-stone-2" onClick={() => onOpen(it)}>
                <span className="text-xs text-muted">{FORMAT_LABEL[it.format]}{it.business ? ` · ${BIZ_NAME[it.business]}` : ""}</span>
                <span className="block font-semibold">{it.title}</span>
              </button></li>
            ))}
          </ul>
        </details>
      )}
      {(side.dropped.length > 0 || (rejected && canWrite)) && (
        <details className="card p-3" data-testid="plan-dropped">
          <summary className="cursor-pointer text-sm font-semibold">{t("content.planBoard.ubrannyeIdei", { length: side.dropped.length })}</summary>
          {rejected && canWrite && onRestoreRun && (
            <button type="button" className="btn-ghost mt-2 px-3" disabled={!!busy} onClick={() => onRestoreRun(rejected.runId)} data-testid="plan-restore-whole">
              {t("content.planBoard.restoreWholePlan", { from: labelYmd(rejected.from), to: labelYmd(rejected.to) })}
            </button>
          )}
          <ul className="mt-2 space-y-1">
            {side.dropped.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-sm"><span className="truncate text-muted">{d.title}</span>
                {canWrite && <button type="button" className="btn-quiet shrink-0" disabled={!!busy} onClick={() => onRestore(d)}>{t("content.planBoard.vernut")}</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
