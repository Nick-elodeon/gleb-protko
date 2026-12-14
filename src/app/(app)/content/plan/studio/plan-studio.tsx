"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { t } from "@/i18n";
import { addDaysYmd, labelYmd } from "@/lib/content/d/pure";
import { useLocale } from "@/i18n/provider";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm";
import { LanguagePicker } from "@/components/content/language-picker";
import { defaultLangFor, isPlanLang, readLastLang, saveLastLang, type PlanLang } from "@/lib/content/wp4/plan-lang";
import { ideaStarters } from "@/lib/content/ie/starters";
import { enumLabel } from "@/lib/content/ie/labels";
import type { IdeaNetwork } from "@/lib/content/ie/taxonomy";
import type { IdeaView } from "@/lib/content/d/ideas";
import type { Biz } from "@/lib/content/d/pure";
import { ideasAsText } from "@/lib/content/plan-list";
import { parseDraft, stageIndex, stagePercent, stepIdeas, type StudioDraft, type StudioHandoff, GOAL_MAX, audienceLimit } from "./studio-state";

type RunView = {
  run: { id: string; status: string; businesses: Biz[]; params: { weeks: number; trial: boolean; ie?: { networks: string[] } }; result: { perBusiness?: Record<string, { mode: string; ideaIds: string[]; note?: string }> } | null; error: string | null };
  ideas: IdeaView[]; approvalId: string | null; approvalStatus: string | null;
};
const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const NETWORKS = ["instagram", "facebook", "threads"] as const;

export function PlanStudio({ businesses, scope, aiReady, brandLang = {}, canWrite, userId, handoff = null, from = null }: { businesses: Biz[]; scope: Biz | "all"; aiReady: boolean; brandLang?: Readonly<Record<string, PlanLang>>; canWrite: boolean; userId: string; handoff?: StudioHandoff | null; /** Round 4: the week the plan is for (Monday), from «Предложить идеи на неделю» of that week. */ from?: string | null }) {
  const locale = useLocale();
  const toast = useToast();
  const draftKey = `gp-plan-studio:${userId}`;
  const initialSel: Biz[] = businesses.length === 1 ? businesses : scope === "all" ? businesses : [scope];
  // P1-15: the plan language follows the business of the header (its brand language), or the last language picked for it — never a fixed LV
  const [draft, setDraft] = useState<StudioDraft>({ businesses: initialSel, weeks: 2, trial: true, goal: "", networks: ["instagram", "facebook", "threads"], language: defaultLangFor(initialSel, brandLang), audience: "", ideaCount: null, at: 0 });
  const [storageError, setStorageError] = useState(false);
  const [restored, setRestored] = useState(false);
  const [run, setRun] = useState<RunView | null>(null);
  const [starting, setStarting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");
  const [waited, setWaited] = useState(0);
  const [leave, setLeave] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveOk = useRef(false);
  const goalRef = useRef<HTMLTextAreaElement>(null);

  // the draft lives in the tab for 24 hours; a blocked storage is said out loud and guards the exit
  useEffect(() => {
    let base: StudioDraft | null = null;
    try {
      const d = parseDraft(window.sessionStorage.getItem(draftKey), Date.now());
      if (d) base = { ...d, businesses: d.businesses.filter((b) => businesses.includes(b)).length ? d.businesses.filter((b) => businesses.includes(b)) : initialSel };
    } catch { setStorageError(true); }
    // the home composer hands over goal, business and language in the address: that beats the tab draft, and nothing starts until a click
    if (handoff) {
      const next: StudioDraft = { ...(base ?? draft), businesses: [handoff.business], language: handoff.language ?? defaultLangFor([handoff.business], brandLang, readLastLang([handoff.business])), goal: handoff.goal, at: Date.now() };
      setDraft(next);
      try { window.sessionStorage.setItem(draftKey, JSON.stringify(next)); } catch { setStorageError(true); }
      try { const url = new URL(window.location.href); for (const k of ["build", "goal", "biz", "lang"]) url.searchParams.delete(k); window.history.replaceState(window.history.state, "", url.toString()); } catch { /* optional */ }
      requestAnimationFrame(() => goalRef.current?.focus());
    } else if (base) setDraft(base);
    else { const remembered = readLastLang(initialSel); if (isPlanLang(remembered)) setDraft((d) => ({ ...d, language: remembered })); }
    setRestored(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const update = (patch: Partial<StudioDraft>) => {
    const next = { ...draft, ...patch, at: Date.now() };
    // a picked language is remembered for these businesses; another set of businesses brings its own language (shown before «Собрать»)
    if (patch.language) saveLastLang(next.businesses, patch.language);
    else if (patch.businesses && patch.businesses.length) next.language = defaultLangFor(patch.businesses, brandLang, readLastLang(patch.businesses));
    setDraft(next);
    try { window.sessionStorage.setItem(draftKey, JSON.stringify(next)); setStorageError(false); } catch { setStorageError(true); }
  };

  const building = !!run && (run.run.status === "queued" || run.run.status === "running");
  const poll = useCallback(async (manual = false) => {
    if (manual) setChecking(true);
    try {
      const r = await api<{ run: RunView | null }>("/api/content/plan?run=open");
      setRun(r.run); setError(""); setChecked(true);
      if (r.run && (r.run.run.status === "queued" || r.run.run.status === "running")) timer.current = setTimeout(() => void poll(), 2500);
    } catch { if (manual) setError(t("content.planStudio.checkFail")); }
    finally { if (manual) setChecking(false); }
  }, []);
  // recovery: an unfinished request of this account is found by itself and followed
  useEffect(() => { void poll(); return () => { if (timer.current) clearTimeout(timer.current); }; }, [poll]);
  // elapsed seconds drive the stages (estimates that only move forward)
  const startedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!building) { startedAt.current = null; setWaited(0); return; }
    startedAt.current = startedAt.current ?? Date.now();
    const h = window.setInterval(() => setWaited(Math.floor((Date.now() - (startedAt.current ?? Date.now())) / 1000)), 1000);
    return () => window.clearInterval(h);
  }, [building]);

  // leave protection: a running request or an unsaved draft asks first (reload/close and in-page links)
  const dirty = building || storageError || starting;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    const link = (e: MouseEvent) => {
      if (leaveOk.current) { leaveOk.current = false; return; }
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!a || a.target === "_blank") return;
      e.preventDefault(); e.stopPropagation();
      setLeave(a.getAttribute("href"));
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", link, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", link, true); };
  }, [dirty]);

  const goal = draft.goal.trim();
  const short = goal.length > 0 && goal.length < 10;
  const sel = draft.businesses;
  const canStart = canWrite && !starting && !building && !short && sel.length > 0;
  async function start() {
    if (!canStart) return;
    setStarting(true); setError("");
    try {
      const r = await api<{ run: RunView }>("/api/content/plan", { method: "POST", body: { action: "build", businesses: sel, weeks: draft.weeks, ...(from ? { from } : {}), trial: draft.trial && draft.weeks > 1, goal: goal || undefined, networks: draft.networks, language: draft.language, ...(draft.audience.trim() ? { audienceNotes: draft.audience.trim() } : {}), ...(draft.ideaCount ? { ideaCount: draft.ideaCount } : {}) } });
      setRun(r.run); setChecked(true);
      timer.current = setTimeout(() => void poll(), 1500);
    } catch (e) { setError(e instanceof Error && e.message ? e.message : t("content.planStudio.uncertain")); toast.error(e); }
    finally { setStarting(false); }
  }
  // Ctrl/Cmd+Enter in the goal field starts the plan
  const onKey = (e: React.KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void start(); } };

  const stage = stageIndex(waited);
  const percent = stagePercent(waited, run?.run.status === "done");
  const done = run?.run.status === "done";
  const failed = run?.run.status === "failed";
  const ideas = useMemo(() => run?.ideas ?? [], [run]);
  const text = () => ideasAsText(ideas.map((i) => ({ title: i.title, hook: i.hook || undefined, brand: i.business ? BIZ[i.business] : undefined, date: i.date ?? undefined })));
  async function copy() { try { await navigator.clipboard.writeText(text()); toast.ok(t("content.planList.copied")); } catch { toast.show({ text: t("content.planList.copyFail"), tone: "bad" }); } }
  function download() {
    try { const url = URL.createObjectURL(new Blob([text()], { type: "text/plain;charset=utf-8" })); const a = document.createElement("a"); a.href = url; a.download = "content-plan.txt"; document.body.append(a); a.click(); a.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); } catch { toast.show({ text: t("content.planList.downloadFail"), tone: "bad" }); }
  }
  const starters = useMemo(() => ideaStarters(sel), [sel]);
  const addGoal = (g: string) => { if (!draft.goal.includes(g)) update({ goal: `${draft.goal.trim() ? `${draft.goal.trim()} ` : ""}${g}`.slice(0, GOAL_MAX) }); goalRef.current?.focus(); };

  return (
    <div className="space-y-5" lang={locale}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/content/plan" className="btn-quiet">{t("content.planStudio.back")}</Link>
        <span className="text-sm text-muted" data-testid="studio-week">{t("content.planStudio.title")}{from ? ` · ${labelYmd(from)} — ${labelYmd(addDaysYmd(from, 6))}` : ""}</span>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        <form className="card space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void start(); }} noValidate>
          <fieldset disabled={!restored || starting || building} className="space-y-4">
            <div>
              <h1 className="h2">{t("content.planStudio.create")}</h1>
              <p className="text-sm text-muted">{aiReady ? t("content.planStudio.hintAi") : t("content.planStudio.hintNoAi")}</p>
            </div>
            {!canWrite && <p className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm" role="status">{t("content.planStudio.readOnly")}</p>}
            {businesses.length > 1 && (
              <fieldset className="flex flex-wrap gap-3"><legend className="mb-1 font-semibold">{t("content.planStudio.forWhom")}</legend>
                {businesses.map((b) => <label key={b} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={sel.includes(b)} onChange={(e) => update({ businesses: e.target.checked ? [...sel, b] : sel.filter((x) => x !== b) })} />{BIZ[b]}</label>)}
              </fieldset>
            )}
            <label className="block"><span className="mb-1 block font-semibold">{t("content.planStudio.goal")}</span>
              <textarea ref={goalRef} id="plan-goal" name="planGoal" className="input min-h-[84px]" rows={3} maxLength={GOAL_MAX} value={draft.goal} onChange={(e) => update({ goal: e.target.value })} onKeyDown={onKey}
                aria-invalid={short} aria-describedby="plan-goal-hint" placeholder={t("content.planStudio.goalPlaceholder")} />
              <span id="plan-goal-hint" className={clsx("mt-1 block text-micro", short ? "text-bad-text" : "text-muted")} role={short ? "alert" : undefined}>{short ? t("content.planStudio.goalShort") : t("content.planStudio.goalOptional")}</span>
            </label>
            <div role="group" aria-label={t("content.planStudio.quickGoals")} className="flex flex-wrap gap-1.5">
              {starters.map((st) => <button key={st.label} type="button" className="chip-btn rounded-full border border-field-line bg-white px-3 py-1 text-small hover:bg-stone" onClick={() => addGoal(st.goal)}>{st.label}</button>)}
            </div>
            <details className="rounded-lg border border-line p-2" open={!!draft.audience}>
              <summary className="cursor-pointer text-sm font-semibold">{t("content.planStudio.addAudience")}</summary>
              <label className="mt-2 block"><span className="sr-only">{t("content.planStudio.audience")}</span>
                <textarea name="planAudience" className="input min-h-[72px]" rows={3} maxLength={audienceLimit} value={draft.audience} onChange={(e) => update({ audience: e.target.value })} placeholder={t("content.planStudio.audiencePlaceholder")} />
              </label>
              <p className="mt-1 text-micro text-muted">{t("content.planStudio.audienceHint")}</p>
              {draft.audience.length > audienceLimit * 0.8 && <span className="num text-micro text-muted">{`${draft.audience.length} / ${audienceLimit}`}</span>}
            </details>
            <div className="grid gap-4 sm:grid-cols-2">
              <div role="group" aria-label={t("content.planStudio.ideas")}>
                <span className="mb-1 block font-semibold">{t("content.planStudio.ideas")}</span>
                <div className="flex items-center gap-2">
                  <button type="button" className="btn-ghost min-h-[44px] min-w-[44px] px-3" aria-label={t("content.planStudio.ideasLess")} disabled={draft.ideaCount === null} onClick={() => update({ ideaCount: stepIdeas(draft.ideaCount, -1) })}>−</button>
                  <output className="num min-w-16 text-center font-semibold" aria-live="polite">{draft.ideaCount ?? t("content.planStudio.ideasAll")}</output>
                  <button type="button" className="btn-ghost min-h-[44px] min-w-[44px] px-3" aria-label={t("content.planStudio.ideasMore")} disabled={draft.ideaCount === 16} onClick={() => update({ ideaCount: stepIdeas(draft.ideaCount, 1) })}>+</button>
                </div>
                <p className="mt-1 text-micro text-muted">{t("content.planStudio.ideasHint")}</p>
              </div>
              <label className="block"><span className="mb-1 block font-semibold">{t("content.planStudio.length")}</span>
                <select className="input" name="weeks" value={draft.weeks} onChange={(e) => update({ weeks: Number(e.target.value) })}>
                  {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{t("content.planStudio.weeks", { n })}</option>)}
                </select></label>
              <LanguagePicker label={t("content.planBoard.yazykPlana")} hint={t("content.planBoard.yazykPlanaPodskazka")} value={draft.language} onChange={(l) => update({ language: l })} />
            </div>
            {draft.weeks > 1 && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={draft.trial} onChange={(e) => update({ trial: e.target.checked })} /><span>{t("content.planBoard.snachalaProbnayaNedelyaOstalnye")}</span></label>}
            <fieldset>
              <legend className="mb-1 font-semibold">{t("content.planStudio.networks")}</legend>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("content.planStudio.networks")}>
                {NETWORKS.map((n) => {
                  const on = draft.networks.includes(n), fixed = n === "instagram";
                  return <button key={n} type="button" aria-pressed={on} disabled={fixed} title={fixed ? t("content.planStudio.instagramFixed") : undefined}
                    onClick={() => update({ networks: on ? draft.networks.filter((x) => x !== n) : [...draft.networks, n as IdeaNetwork] })} className={clsx("chip-btn rounded-full border px-3 py-1 text-small", on ? "border-ink bg-ink text-white" : "border-field-line bg-white")}>{enumLabel("network", n)}</button>;
                })}
              </div>
              <p className="mt-1 text-micro text-muted">{t("content.planStudio.networksHint")}</p>
            </fieldset>
          </fieldset>
          {storageError && <p className="text-micro text-warn-text" role="alert">{t("content.planStudio.storageFail")}</p>}
          {restored && draft.at > 0 && !storageError && <p className="text-micro text-muted">{t("content.planStudio.draftNote")}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn-primary px-4" disabled={!canStart || !restored}>{starting || building ? t("content.planStudio.creating") : short ? t("content.planStudio.goalShortBtn") : t("content.planStudio.generate")}</button>
            <span className="text-micro text-muted">{t("content.planStudio.kbd")}</span>
          </div>
          {error && <p className="text-sm text-bad-text" role="alert">{error}</p>}
        </form>

        <section className="card space-y-3 p-4" aria-label={t("content.planStudio.result")} aria-live="polite">
          <h2 className="h2">{t("content.planStudio.ideasTitle")}</h2>
          {building && (
            <div className="space-y-3" role="status" data-testid="plan-studio-stages">
              <div className="h-2 overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t("content.planStudio.stagesLabel")}><div className="h-full bg-ink transition-all" style={{ width: `${percent}%` }} /></div>
              <ol aria-label={t("content.planStudio.stagesLabel")} className="space-y-1 text-sm">
                {[t("content.planStudio.stage1"), t("content.planStudio.stage2"), t("content.planStudio.stage3")].map((label, i) => <li key={i} aria-current={i === stage ? "step" : undefined} className={clsx(i < stage ? "text-muted line-through" : i === stage ? "font-semibold text-ink" : "text-muted")}>{label}{i === stage ? ` · ${percent}%` : ""}</li>)}
              </ol>
              <p className="text-micro text-muted">{t("content.planStudio.canClose")}</p>
            </div>
          )}
          {!building && !done && !failed && checked && !run && <p className="text-sm text-muted">{t("content.planStudio.empty")}</p>}
          {!building && !done && !failed && !checked && <p className="text-sm text-muted" role="status">{t("content.planStudio.finding")}</p>}
          {failed && <div className="space-y-2" role="alert"><p className="text-sm text-bad-text">{run?.run.error ?? t("content.planBoard.neUdalosSobratPlan")}</p><p className="text-micro text-muted">{t("content.planStudio.retryHint")}</p></div>}
          {building && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-ghost px-3" disabled={checking} onClick={() => void poll(true)}>{checking ? t("content.planStudio.checking") : t("content.planStudio.checkStatus")}</button>
            </div>
          )}
          {done && run && (
            <div className="space-y-3">
              <p className="text-sm text-muted">{run.approvalStatus === "pending" ? t("content.planStudio.doneApprove") : t("content.planStudio.doneSaved")}</p>
              {ideas.length > 0 ? (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {ideas.map((i) => (
                    <li key={i.id} className="space-y-0.5 p-2.5 text-sm">
                      <p className="flex flex-wrap items-baseline gap-x-2"><span className="font-semibold">{i.title}</span><span className="text-xs text-muted">{[i.business ? BIZ[i.business] : null, i.date].filter(Boolean).join(" · ")}</span></p>
                      {i.hook && <p className="text-muted">{i.hook}</p>}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted">{t("content.planStudio.noIdeas")}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-ghost px-3" disabled={!ideas.length} onClick={() => void copy()}>{t("content.planList.copy")}</button>
                <button type="button" className="btn-ghost px-3" disabled={!ideas.length} onClick={download}>{t("content.planList.download")}</button>
                <Link href={`/content/plan?run=${run.run.id}`} className="btn-primary px-3">{t("content.planStudio.openPlan")}</Link>
              </div>
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog open={leave !== null} onClose={() => setLeave(null)} title={building || starting ? t("content.planStudio.leaveRunning") : t("content.planStudio.leaveDraft")}
        confirmLabel={t("content.planStudio.leaveYes")} cancelLabel={t("content.planStudio.leaveStay")}
        onConfirm={() => { const href = leave; setLeave(null); leaveOk.current = true; if (href) window.location.assign(href); }} />
    </div>
  );
}
