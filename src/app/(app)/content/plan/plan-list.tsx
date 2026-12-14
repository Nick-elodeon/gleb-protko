"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { realiseHref } from "@/lib/content/d/realise-pure";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { IdeaScoreMini } from "@/components/content/ie/idea-score-bars";
import { useLocale } from "@/i18n/provider";
import { t } from "@/i18n";
import { audienceLabel } from "@/components/content/audience";
import { FORMAT_LABEL, IDEA_STATUS_LABEL } from "@/lib/content/d/pure";
import type { IdeaView } from "@/lib/content/d/ideas";
import { applyPlanList, audienceOf, AUDIENCES, ideasAsText, isFiltered, listable, pillarName, stageOf, summarize, DEFAULT_PLAN_LIST, type PlanListParams, type PlanSort, type PlanUsed } from "@/lib/content/plan-list";

const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const TONE: Record<string, StatusTone> = { new: "waiting", planned: "progress", in_work: "progress", done: "done", dropped: "muted" };
const brandName = (b: string | null) => (b ? BIZ[b] ?? b : "");

/** The «Список» view of the plan: an agenda of ideas with sort, stage / used filters, search, summary, copy and download (the same text as the rows on screen). */
/** Round 6: «Открыть в Ленте Threads» — the week of the idea's day (lib/content/threads-href.ts, shared with the idea window and the calendar). */
export { threadsHref } from "@/lib/content/threads-href";
import { threadsHref } from "@/lib/content/threads-href";

export function PlanList({ ideas, setIdeas, params, onParams, canWrite, today, postLabel, onOpen, reload }: {
  ideas: IdeaView[]; setIdeas: (f: (l: IdeaView[]) => IdeaView[]) => void; params: PlanListParams; onParams: (p: PlanListParams) => void; canWrite: boolean; today: string;
  postLabel: (st: string | null | undefined) => string; onOpen: (it: IdeaView) => void; reload: () => Promise<void>;
}) {
  const toast = useToast();
  const locale = useLocale();
  const search = useRef<HTMLInputElement>(null);
  const base = useMemo(() => listable(ideas), [ideas]);
  const shown = useMemo(() => applyPlanList(base, params, { brand: brandName }), [base, params]);
  const sum = summarize(shown);
  const usedTotal = base.filter((i) => i.used).length;
  // round 4: «Для кого» in plain words (новые · сравнивают · готовы купить), not the funnel terms
  const stageOptions = [{ value: "all", label: t("content.planList.allStages") }, ...AUDIENCES.map((a) => ({ value: a, label: audienceLabel(a) }))];
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRoot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moreOpen) return;
    const down = (e: PointerEvent) => { if (e.target instanceof Node && !moreRoot.current?.contains(e.target)) setMoreOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setMoreOpen(false); moreRoot.current?.querySelector("button")?.focus(); } };
    document.addEventListener("pointerdown", down); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key, true); };
  }, [moreOpen]);
  const fmtDate = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }), [locale]);
  const dateLabel = (d: string) => fmtDate.format(new Date(`${d}T12:00:00`));
  const set = (p: Partial<PlanListParams>) => onParams({ ...params, ...p });

  // "/" focuses the search, Escape clears it (the SA list keys)
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) { e.preventDefault(); search.current?.focus(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const text = () => ideasAsText(shown.map((i) => ({ title: i.title, hook: i.hook || undefined, brand: brandName(i.business) || undefined, date: i.date ? dateLabel(i.date) : undefined })));
  async function copy() {
    try { await navigator.clipboard.writeText(text()); toast.ok(t("content.planList.copied")); }
    catch { toast.show({ text: t("content.planList.copyFail"), tone: "bad" }); }
  }
  function download() {
    try {
      const url = URL.createObjectURL(new Blob([text()], { type: "text/plain;charset=utf-8" }));
      const a = document.createElement("a"); a.href = url; a.download = "content-plan.txt"; document.body.append(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { toast.show({ text: t("content.planList.downloadFail"), tone: "bad" }); }
  }

  async function mark(it: IdeaView, used: boolean, undo = false) {
    setIdeas((l) => l.map((x) => (x.id === it.id ? { ...x, used } : x)));
    try {
      await api("/api/content/plan", { method: "POST", body: { action: "used", id: it.id, used } });
      if (!undo) toast.undo(used ? t("content.planList.markedUsed") : t("content.planList.markedOpen"), () => mark(it, !used, true));
    } catch (e) {
      setIdeas((l) => l.map((x) => (x.id === it.id ? { ...x, used: !used } : x)));
      if (undo) throw e;
      toast.error(e);
    }
  }
  async function move(it: IdeaView, date: string, undo = false) {
    const was = { date: it.date, time: it.time };
    setIdeas((l) => l.map((x) => (x.id === it.id ? { ...x, date } : x)));
    try {
      await api("/api/content/plan", { method: "POST", body: { action: "move", id: it.id, date, ...(it.time ? { time: it.time } : {}) } });
      await reload();
      if (!undo) toast.undo(t("content.planList.moved", { when: dateLabel(date) }), async () => {
        if (was.date) await move({ ...it, date }, was.date, true);
        else { await api("/api/content/plan", { method: "POST", body: { action: "move", id: it.id, date: null } }); await reload(); }
      });
    } catch (e) {
      setIdeas((l) => l.map((x) => (x.id === it.id ? { ...x, ...was } : x)));
      if (undo) throw e;
      toast.error(e);
    }
  }

  const sorts: { value: PlanSort; label: string }[] = [{ value: "date", label: t("content.planList.sortDate") }, { value: "stage", label: t("content.planList.sortStage") }, { value: "brand", label: t("content.planList.sortBrand") }];
  const usedOptions: { value: PlanUsed; label: string; count?: number }[] = [
    { value: "all", label: t("content.planList.usedAll") }, { value: "open", label: t("content.planList.usedOpen") }, { value: "done", label: t("content.planList.usedDone"), ...(usedTotal > 0 ? { count: usedTotal } : {}) },
  ];

  return (
    <section className="space-y-3" aria-label={t("content.planList.title")} data-testid="plan-list">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={search} className="input max-w-xs" type="search" name="plan-search" autoComplete="off" value={params.q} placeholder={t("content.planList.searchPlaceholder")} aria-label={t("content.planList.search")}
          onChange={(e) => set({ q: e.target.value })} onKeyDown={(e) => { if (e.key === "Escape" && params.q) { e.preventDefault(); set({ q: "" }); } }} />
        <label className="flex items-center gap-2 text-sm"><span className="text-muted">{t("content.planList.sort")}</span>
          <select className="input w-auto" name="plan-sort" value={params.sort} aria-label={t("content.planList.sort")} onChange={(e) => set({ sort: e.target.value as PlanSort })}>
            {sorts.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select></label>
        <div className="ml-auto flex flex-wrap gap-2">
          <button type="button" className="btn-ghost px-3" disabled={!shown.length} onClick={() => void copy()}>{t("content.planList.copy")}</button>
          {/* round 4: the rare «Скачать .txt» lives in «⋯» */}
          <div className="relative" ref={moreRoot}>
            <button type="button" className="btn-ghost min-w-[44px] px-3" aria-haspopup="menu" aria-expanded={moreOpen} aria-label={t("content.planList.more")} title={t("content.planList.more")} disabled={!shown.length} onClick={() => setMoreOpen((v) => !v)} data-testid="plan-list-more">⋯</button>
            {moreOpen && (
              <div role="menu" className="absolute right-0 top-[calc(100%+6px)] z-30 w-max min-w-[200px] rounded-2xl border border-line bg-white p-2 shadow-pop">
                <button type="button" role="menuitem" autoFocus className="flex min-h-[44px] w-full items-center whitespace-nowrap rounded-xl px-3 text-left text-sm hover:bg-stone-2" onClick={() => { setMoreOpen(false); download(); }} data-testid="plan-list-download">{t("content.planList.download")}</button>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <FilterChips label={t("content.planList.stageFilter")} value={params.stage} onChange={(v) => set({ stage: v })} options={stageOptions} />
        <FilterChips label={t("content.planList.usedFilter")} value={params.used} onChange={(v) => set({ used: v as PlanUsed })} options={usedOptions} />
        {isFiltered(params) && <button type="button" className="btn-quiet" onClick={() => onParams({ ...DEFAULT_PLAN_LIST })}>{t("content.planList.reset")}</button>}
      </div>
      {base.length > 0 && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted" role="status" data-testid="plan-summary">
          <span><strong className="num text-ink">{sum.total}</strong> {t("content.planList.sumIdeas", { n: sum.total })}</span>
          {/* round 6: «1 готовы купить» did not agree — the audience is the label, the number follows it */}
          <span>{t("content.planList.sumDecisionLabel")}: <strong className="num text-ink">{sum.decision}</strong></span>
          <span><strong className="num text-ink">{sum.categories}</strong> {t("content.planList.sumCategories", { n: sum.categories })}</span>
          {sum.used > 0 && <span><strong className="num text-ink">{sum.used}</strong> {t("content.planList.sumUsed")}</span>}
        </p>
      )}
      {shown.length ? (
        <ul className="space-y-2">
          {shown.map((it) => {
            const stage = stageOf(it);
            const movable = canWrite && !it.postId && it.status !== "in_work" && it.status !== "done";
            const d = it.date ? new Date(`${it.date}T12:00:00`) : null;
            return (
              <li key={it.id} id={`idea-${it.id}`} data-used={it.used ? "true" : "false"} className={clsx("card flex gap-3 p-3", it.used && "opacity-70")}>
                <div className="w-14 shrink-0 text-center" aria-hidden={!d}>
                  {d ? (
                    <time dateTime={it.date!} aria-label={new Intl.DateTimeFormat(locale, { dateStyle: "full" }).format(d)} className="block rounded-lg border border-line px-1 py-1.5 leading-tight">
                      <small className="block text-micro text-muted">{new Intl.DateTimeFormat(locale, { weekday: "short" }).format(d)}</small>
                      <span className="num block text-lg font-bold">{d.getDate()}</span>
                      <small className="block text-micro text-muted">{new Intl.DateTimeFormat(locale, { month: "short" }).format(d)}</small>
                    </time>
                  ) : <span className="block rounded-lg border border-dashed border-line px-1 py-3 text-micro text-muted">{t("content.planList.noDate")}</span>}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                    {it.business && <span className="font-semibold text-ink-2">{brandName(it.business)}</span>}
                    <span>{it.threads ? "Threads" : FORMAT_LABEL[it.format]}</span>
                    {it.time && <span className="num">{it.time}</span>}
                    {audienceOf(stage) && <span className="chip border border-line px-2" data-testid="plan-list-audience">{t("content.audience.line", { who: audienceLabel(audienceOf(stage)!) })}</span>}
                    {it.pillar && <span className="chip border border-line px-2" data-testid="plan-list-rubric">{pillarName(it.pillar)}</span>}
                    <StatusPill tone={TONE[it.status] ?? "neutral"}>{IDEA_STATUS_LABEL[it.status]}</StatusPill>
                  </div>
                  <button type="button" className="block text-left font-semibold leading-snug text-ink hover:underline" onClick={() => onOpen(it)}>{it.title}</button>
                  {it.hook && <p className="text-sm text-muted">{it.hook}</p>}
                  {it.ie && <IdeaScoreMini ie={it.ie} labeled />}
                  {it.realise?.status === "working" ? (
                    <p className="flex flex-wrap items-center gap-2 text-sm" data-idea-progress>
                      <span role="status" className="flex items-center gap-1.5"><span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />{t("content.realise.status.working")}</span>
                      <Link className="btn-quiet" href={realiseHref(it.id)}>{t("content.realise.showProgress")}</Link>
                    </p>
                  ) : it.postId && (
                    <p className="flex flex-wrap items-center gap-2 text-sm" data-idea-progress>
                      <span role="status">{it.realise?.status === "failed" ? t("content.realise.status.failedShort") : postLabel(it.postStatus)}</span>
                      <Link className="btn-quiet" href={it.realise?.openHref ?? `/content/posts/${it.postId}`}>{t("content.planList.open")}</Link>
                    </p>
                  )}
                  {canWrite && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {(!it.postId || it.realise?.status === "failed") && it.status !== "done" && it.business && !it.threads && (
                        <Link className="btn-ghost px-3" aria-label={`${t("content.realise.cta")}: ${it.title}`} href={realiseHref(it.id)}>{t("content.realise.cta")}</Link>
                      )}
                      {/* round 6: a Threads text is made in «Лента Threads» — the list says where, instead of no action at all */}
                      {it.threads && <Link className="btn-ghost px-3" aria-label={`${t("content.planList.openThreads")}: ${it.title}`} href={threadsHref(it.date)} data-testid="plan-list-threads">{t("content.planList.openThreads")}</Link>}
                      {movable && (
                        <label className="flex items-center gap-1.5 text-sm"><span className="text-muted">{t("content.planList.move")}</span>
                          <input type="date" className="input w-auto" name="idea-date" min={today} value={it.date ?? ""} aria-label={`${t("content.planList.moveTo")}: ${it.title}`}
                            onChange={(e) => { const v = e.target.value; if (v && v !== it.date) void move(it, v); }} /></label>
                      )}
                      <button type="button" className="btn-ghost px-3" aria-pressed={!!it.used} disabled={it.status === "in_work" || it.status === "done" || it.status === "dropped"} title={t("content.planList.usedHint")} onClick={() => void mark(it, !it.used)}>
                        {it.used ? t("content.planList.isUsed") : t("content.planList.markUsed")}
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState bare type={base.length ? "filtered" : "first"} title={base.length ? t("content.planList.emptyFiltered") : t("content.planList.emptyNone")} text={base.length ? t("content.planList.emptyFilteredHint") : t("content.planList.emptyNoneHint")}
          {...(base.length ? { action: <button type="button" className="btn-ghost px-3" onClick={() => onParams({ ...DEFAULT_PLAN_LIST })}>{t("content.planList.reset")}</button> } : {})} />
      )}
    </section>
  );
}
