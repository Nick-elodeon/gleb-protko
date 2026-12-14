"use client";
/**
 * Round 8 (owner 14.12): «Предложения ИИ на неделю …» — the block under the calendar of «План». The calendar shows only what is accepted;
 * here wait the ideas the AI proposed for the week on screen. Each row: day and time, format, business, title, the idea in one line,
 * «Взять в план» (it moves into the calendar at its time) and «Убрать» (restorable). The header: the counts, ONE primary button
 * («Взять все» when there are proposals, «Предложить идеи на неделю» when there are none) and, far from it, a quiet «Отклонить все…»
 * that asks first. The plan that is being built, the failure, the rejected plan («Вернуть план») and the other weeks with proposals
 * («Есть предложения на … → Показать») are lines of this block — nothing above the calendar.
 * Round 9 (tester 5/10): the way out in three steps («1. Взять в план → 2. Сделать пост → 3. Одобрить — только тогда выйдет»), «Взять все»
 * is «Поставить все в календарь» (nothing is published), the trial week in words, a row on a taken or past time says so, and the rejected
 * plan's plate is not shown next to live proposals of the same week (it is brought back from «Убранные идеи»).
 */
import Link from "next/link";
import clsx from "clsx";
import { t } from "@/i18n";
import type { IdeaView } from "@/lib/content/d/ideas";
import type { RejectedPlan } from "@/lib/content/d/plan";
import type { ProposalRunInfo } from "@/lib/content/d/plan-proposals";
import { FORMAT_LABEL, labelYmd } from "@/lib/content/d/pure";
import { enumLabel } from "@/lib/content/ie/labels";
import { otherProposalWeeks, proposalCounts, proposalFlags, proposalsInPeriod, proposalsPrimary, proposeHref, type HeldSlot, type ProposalFlag } from "@/lib/content/plan-proposals-view";
import { PlanRejectedBanner, nbsp, rejectedOnWeek } from "./plan-waiting";
import { BIZ_NAME } from "./idea-dialog";

export type OpenRun = { run: { id: string; status: string; businesses: string[]; error: string | null; params: { ie?: { networks: string[] } } } } | null;
export type ProposalsData = { runs: ProposalRunInfo[]; ideas: IdeaView[]; open: OpenRun; rejected: RejectedPlan | null };
export type Readiness = Record<string, { missing?: { label: string }[] } & Record<string, unknown>>;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const flagText = (f: ProposalFlag): string => (f === "past" ? t("content.proposals.timePast") : f === "busy" ? t("content.proposals.slotBusy") : t("content.proposals.slotTwice"));

export function ProposalsBlock({ data, period, brands, today, nowTime = "00:00", held = [], canWrite, canDecide, busy, readiness, onOpen, onTake, onDrop, onTakeAll, onAskReject, onRestore, onShowWeek }: {
  data: ProposalsData; period: { from: string; to: string; brand: string; month?: boolean }; brands: readonly string[]; today: string;
  /** Round 9: the business's clock now («14:05», Riga) — a proposal of today at an earlier hour is «время прошло». */
  nowTime?: string;
  /** Round 9: the times the calendar already holds — a proposal on one says «на это время уже есть пост». */
  held?: readonly HeldSlot[];
  canWrite: boolean; canDecide: boolean; busy: string | null; readiness?: Readiness;
  onOpen: (it: IdeaView) => void; onTake: (it: IdeaView) => void; onDrop: (it: IdeaView) => void; onTakeAll: (list: IdeaView[]) => void;
  onAskReject: (list: IdeaView[]) => void; onRestore: (runId: string) => void; onShowWeek: (monday: string) => void;
}) {
  const scope = { from: period.from, to: period.to, brand: period.brand, brands };
  const shown = proposalsInPeriod(data.ideas, scope);
  const others = otherProposalWeeks(data.ideas, scope);
  const c = proposalCounts(shown);
  const building = !!data.open && (data.open.run.status === "queued" || data.open.run.status === "running");
  const failed = data.open?.run.status === "failed" ? data.open : null;
  const past = period.to < today;
  const primary = proposalsPrimary({ shown: shown.length, canDecide, canWrite, building, past });
  const runs = data.runs.filter((r) => shown.some((i) => i.planRunId === r.runId));
  const trial = runs.find((r) => r.trial);
  const notes = runs.flatMap((r) => r.perBusiness.filter((b) => b.note && (period.brand === "all" || b.business === period.brand)).map((b) => `${BIZ_NAME[b.business] ?? b.business}: ${b.note}`));
  const missing = Object.entries(readiness ?? {}).filter(([b, r]) => brands.includes(b) && (period.brand === "all" || period.brand === b) && r.missing?.length);
  // round 9: next to live proposals of the same week the old «отклонён · Вернуть план» confused — it waits in «Убранные идеи» then
  const rejected = !shown.length && data.rejected && rejectedOnWeek(data.rejected, period.from, period.to) ? data.rejected : null;
  const flags = proposalFlags(shown, held, { today, time: nowTime });
  // a period that is over and has nothing waiting: no block at all (the calendar says «Неделя прошла» with its way back)
  if (past && !shown.length && !others.length && !rejected && !building && !failed) return null;
  const title = period.month ? t("content.proposals.titlePeriod", { from: nbsp(labelYmd(period.from)), to: nbsp(labelYmd(period.to)) }) : t("content.proposals.title", { from: nbsp(labelYmd(period.from)), to: nbsp(labelYmd(period.to)) });
  return (
    <section id="plan-proposals" className="card scroll-mt-20 space-y-3 p-4" aria-labelledby="plan-proposals-title" data-testid="plan-proposals">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="plan-proposals-title" className="h2">{title}</h2>
          {shown.length > 0 && (
            <p className="text-sm text-muted" data-testid="plan-proposals-count">
              {c.threads ? t("content.proposals.countSplit", { n: c.total, feed: c.feed, threads: c.threads }) : t("content.proposals.count", { n: c.total })}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* round 9: the label says what it does («Поставить все в календарь»; the number is the header's, not repeated), the hint that nothing is published */}
          {primary === "takeAll" && <button type="button" className="btn-primary px-4" data-primary="" disabled={!!busy} onClick={() => onTakeAll(shown)} data-testid="plan-take-all"
            title={t("content.proposals.takeAllTip")} aria-describedby="plan-take-all-tip">{busy === "takeAll" ? "…" : t("content.proposals.takeAll")}</button>}
          {primary === "propose" && <Link href={proposeHref(period.from, today)} className="btn-primary px-4" data-primary="" data-testid="plan-propose">{t("content.planBoard.sobratNedelyu")}</Link>}
          {shown.length > 0 && !canDecide && <Link href="/decisions?kind=content.plan" className="btn-ghost px-3">{t("content.planBoard.otkrytVResheniyah")}</Link>}
        </div>
      </div>

      {building && (
        <p className="flex items-center gap-2 text-sm" role="status" data-testid="plan-building">
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-ink-2" />
          {t("content.planBoard.sobiraemNedelyuMozhnoUyti", { b: (data.open?.run.businesses ?? []).map((b) => BIZ_NAME[b] ?? b).join(", ") })}
        </p>
      )}
      {failed && <p className="text-sm text-bad-text" role="alert">{failed.run.error ?? t("content.planBoard.neUdalosSobratPlan")} <Link className="btn-quiet" href="/content/plan/studio">{t("content.planBoard.povtorit")}</Link></p>}

      {shown.length > 0 ? (
        <>
          {/* round 9: the way to publishing in three steps — nothing goes out before the third */}
          <p className="text-sm font-medium text-ink-2" data-testid="plan-steps">{t("content.proposals.note")}</p>
          {primary === "takeAll" && <p id="plan-take-all-tip" className="sr-only">{t("content.proposals.takeAllTip")}</p>}
          {trial && <p className="text-xs text-muted" data-testid="plan-trial">{t("content.proposals.trialNote")}</p>}
          <ul className="divide-y divide-line rounded-xl border border-line" data-testid="plan-proposals-list">
            {shown.map((it) => (
              <li key={it.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5" data-testid="plan-proposal">
                <button type="button" className="min-w-0 flex-1 basis-64 text-left" onClick={() => onOpen(it)} data-testid="plan-proposal-open">
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    <span className="num font-semibold text-ink-2">{it.date ? nbsp(labelYmd(it.date)) : ""}{it.time ? `, ${it.time}` : ""}</span>
                    <span>{it.threads ? `Threads · ${enumLabel("kind", it.threads.kind)}` : FORMAT_LABEL[it.format]}</span>
                    {it.business && <span>{BIZ_NAME[it.business]}</span>}
                  </span>
                  <span className="mt-0.5 block font-semibold leading-snug text-ink">{it.title}</span>
                  {(() => { const line = oneLine(it.hook || it.reason || ""); return line && line !== oneLine(it.title) ? <span className="block truncate text-xs text-muted">{line}</span> : null; })()}
                  {flags.get(it.id) && <span className={clsx("mt-0.5 block text-xs font-medium", flags.get(it.id) === "past" ? "text-bad-text" : "text-warn-text")} data-testid="plan-proposal-flag" data-flag={flags.get(it.id)}>{flagText(flags.get(it.id)!)}</span>}
                </button>
                {canDecide && (
                  <span className="flex shrink-0 items-center gap-1">
                    {/* round 9: a past time is never put in the plan as it is — the server moves it to the nearest free time (the hint says so) */}
                    <button type="button" className="btn-ghost min-h-[40px] px-3" disabled={!!busy} onClick={() => onTake(it)} data-testid="plan-proposal-take"
                      title={flags.get(it.id) === "past" ? t("content.proposals.takePastTip") : undefined}>{t("content.proposals.take")}</button>
                    <button type="button" className="btn-quiet min-h-[40px] px-2 text-muted" disabled={!!busy} onClick={() => onDrop(it)} data-testid="plan-proposal-drop">{t("content.proposals.drop")}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {notes.map((n) => <p key={n} className="text-xs text-muted">{n}</p>)}
          {canDecide && (
            // «Отклонить все…» is far from «Взять все»: bottom-left, quiet, and it asks first (incident 14.12)
            <div className="border-t border-line pt-2">
              <button type="button" className="btn-quiet -ml-2 text-xs text-muted hover:text-bad-text" disabled={!!busy} onClick={() => onAskReject(shown)} data-testid="plan-reject">{t("content.proposals.rejectAll")}</button>
            </div>
          )}
        </>
      ) : !building && !past && <p className="text-sm text-muted" data-testid="plan-proposals-empty">{t("content.proposals.empty")}</p>}

      {!shown.length && canWrite && missing.length > 0 && (
        <div className="flex flex-wrap items-start gap-3 rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{t("content.planBoard.brendZapolnenNePolnostyu")}</p>
            {missing.map(([b, r]) => <p key={b} className="text-muted">{BIZ_NAME[b]}: {(r.missing ?? []).map((m) => m.label).join(", ")}</p>)}
          </div>
          <Link href="/content/knowledge" className="btn-ghost px-3">{t("content.planBoard.zapolnitBrend")}</Link>
        </div>
      )}

      {rejected && (
        <PlanRejectedBanner from={labelYmd(rejected.from)} to={labelYmd(rejected.to)} n={rejected.ideas} newer={!!rejected.newer} canRestore={canWrite} busy={busy === "restore"} onRestore={() => onRestore(rejected.runId)} />
      )}

      {others.length > 0 && (
        <ul className={clsx("space-y-1 text-sm", shown.length > 0 && "border-t border-line pt-2")} data-testid="plan-proposals-other">
          {others.slice(0, 3).map((w) => (
            <li key={w.from} className="flex flex-wrap items-center gap-2">
              <span className="text-ink-2">{t("content.proposals.other", { from: nbsp(labelYmd(w.from)), to: nbsp(labelYmd(w.to)), n: w.n })}</span>
              <button type="button" className="btn-quiet px-2 font-semibold" onClick={() => onShowWeek(w.from)} data-testid="plan-proposals-show">{t("content.proposals.show")}</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
