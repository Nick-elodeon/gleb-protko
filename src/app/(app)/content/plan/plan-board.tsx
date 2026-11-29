"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm";
import { FORMAT_LABEL, IDEA_STATUS_LABEL, addDaysYmd, mondayOf, labelYmd, type Biz } from "@/lib/content/d/pure";
import type { IdeaView } from "@/lib/content/d/ideas";
import { t } from "@/i18n";

type Run = {
  run: { id: string; status: string; businesses: Biz[]; params: { from: string; days: number; weeks: number; trial: boolean; remainingWeeks: number }; result: { perBusiness?: Record<string, { mode: string; ideaIds: string[]; note?: string }> } | null; error: string | null };
  ideas: IdeaView[]; approvalId: string | null; approvalStatus: string | null;
};
type Readiness = { ready: boolean; missing: { key: string; label: string; hint: string }[] } | { score?: number; items?: unknown[] } & Record<string, unknown>;

/** What the plan card says about the linked post: the post's real state, not always "draft". */
function postLabel(st: string | null | undefined, t: (k: string) => string): string {
  switch (st) {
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

export function PlanBoard({ initialIdeas, businesses, scope = "all", today, aiReady, canWrite, canApprove }: { initialIdeas: IdeaView[]; businesses: Biz[]; scope?: Biz | "all"; today: string; aiReady: boolean; canWrite: boolean; canApprove: boolean }) {
  const toast = useToast();
  const router = useRouter();
  const [ideas, setIdeas] = useState(initialIdeas);
  // Бизнес берём из общего переключателя в шапке (cookie), своего второго переключателя на странице нет.
  const biz: Biz | "all" = businesses.length === 1 ? businesses[0] : scope;
  const [showAllUndated, setShowAllUndated] = useState(false);
  const [undatedQ, setUndatedQ] = useState("");
  const shownRun = useRef<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [buildOpen, setBuildOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [edit, setEdit] = useState<IdeaView | null>(null);
  const [confirmDel, setConfirmDel] = useState<IdeaView | null>(null);
  const [readiness, setReadiness] = useState<Record<string, Readiness>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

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
      const r = await api<{ run: Run | null }>("/api/content/plan?run=open");
      setRun(r.run);
      if (r.run && (r.run.run.status === "queued" || r.run.run.status === "running")) timer.current = setTimeout(poll, 2500);
      else if (r.run) await reload();
    } catch { /* the banner just stays as it was */ }
  }, [reload]);
  useEffect(() => { void poll(); return () => { if (timer.current) clearTimeout(timer.current); }; }, [poll]);
  useEffect(() => {
    if (!canWrite) return; // review-5b: readiness is a write-side check (403 for a viewer)
    for (const b of businesses) api<{ readiness: Readiness }>("/api/content/plan", { method: "POST", body: { action: "readiness", business: b } }).then((r) => setReadiness((x) => ({ ...x, [b]: r.readiness }))).catch(() => {});
  }, [businesses, canWrite]);

  async function act<T>(key: string, body: Record<string, unknown>, ok?: string): Promise<T | null> {
    setBusy(key);
    try { const r = await api<T>("/api/content/plan", { method: "POST", body }); if (ok) toast.ok(ok); await reload(); return r; }
    catch (e) { toast.error(e); return null; } finally { setBusy(null); }
  }
  async function decide(decision: "approve" | "reject") {
    if (!run?.approvalId) return;
    setBusy("decide");
    try {
      await api(`/api/approvals/${run.approvalId}/decide`, { method: "POST", body: { decision } });
      toast.ok(decision === "approve" ? t("content.planBoard.planUtverzhdenIdeiV") : t("content.planBoard.planOtklonen"));
      await reload(); await poll();
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  }

  // После сборки показываем неделю, на которую собрано предложение (раньше экран оставался на текущей, и казалось, что ничего не собралось).
  useEffect(() => {
    if (!run || run.run.status !== "done" || run.approvalStatus !== "pending" || shownRun.current === run.run.id) return;
    const dates = run.ideas.map((i) => i.date).filter((d): d is string => !!d).sort();
    shownRun.current = run.run.id;
    if (dates.length) setOffset(Math.round((Date.parse(mondayOf(dates[0])) - Date.parse(mondayOf(today))) / (7 * 86400000)));
  }, [run, today]);
  const building = run && (run.run.status === "queued" || run.run.status === "running");
  const waiting = run && run.run.status === "done" && run.approvalStatus === "pending";
  const businessesInRun = run?.run.businesses ?? [];

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-ghost px-3" onClick={() => setOffset((o) => o - 1)} aria-label={t("content.planBoard.proshlayaNedelya")}>←</button>
          <span className="text-sm font-bold">{labelYmd(monday)} — {labelYmd(addDaysYmd(monday, 6))}</span>
          <button className="btn-ghost px-3" onClick={() => setOffset((o) => o + 1)} aria-label={t("content.planBoard.sleduyuschayaNedelya")}>→</button>
          {offset !== 0 && <button className="btn-quiet" onClick={() => setOffset(0)}>{t("content.planBoard.segodnya")}</button>}
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost px-3" onClick={() => setAddOpen(true)}>{t("content.planBoard.dobavitIdeyu")}</button>
            <button className="btn-primary px-3" onClick={() => setBuildOpen(true)} disabled={!!building}>{t("content.planBoard.sobratNedelyu")}</button>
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
          {t("content.planBoard.sobiraemNedelyuMozhnoUyti", { b: businessesInRun.map((b) => BIZ_NAME[b]).join(", ") })}
        </div>
      )}
      {run?.run.status === "failed" && <div className="card border-bad/40 p-3 text-sm text-bad-text" role="alert">{run.run.error ?? t("content.planBoard.neUdalosSobratPlan")} <button className="btn-quiet" onClick={() => setBuildOpen(true)}>{t("content.planBoard.povtorit")}</button></div>}
      {waiting && run && (
        <div className="card space-y-3 border-primary/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="h2">{t("content.planBoard.planGotovKUtverzhdeniyu")}{run.run.params.trial ? t("content.planBoard.probnayaNedelya") : ""}</p>
            <div className="flex flex-wrap gap-2">
              {canApprove ? <>
                <button className="btn-primary px-3" disabled={busy === "decide"} onClick={() => decide("approve")}>{t("content.planBoard.utverditPlan")}</button>
                <button className="btn-ghost px-3" disabled={busy === "decide"} onClick={() => decide("reject")}>{t("content.common.otklonit")}</button>
              </> : <Link href="/decisions?kind=content.plan" className="btn-ghost px-3">{t("content.planBoard.otkrytVResheniyah")}</Link>}
            </div>
          </div>
          <ul className="space-y-1 text-sm text-muted">
            {Object.entries(run.run.result?.perBusiness ?? {}).map(([b, v]) => <li key={b}>{t("content.planBoard.idey", { bizname: BIZ_NAME[b], length: v.ideaIds.length, modeword: MODE_WORD[v.mode] ?? v.mode })}{v.note ? ` — ${v.note}` : ""}</li>)}
          </ul>
          <p className="text-xs text-muted">{t("content.planBoard.posleUtverditIdeiStanut", { monday: labelYmd(monday), monday2: labelYmd(addDaysYmd(monday, 6)) })}</p>
          {run.run.params.trial && run.run.params.remainingWeeks > 0 && <p className="text-xs text-muted">{t("content.planBoard.esliProbnayaNedelyaPodoydet", { remainingWeeks: run.run.params.remainingWeeks })}</p>}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7">
        {days.map((d, i) => {
          const items = visible.filter((x) => x.date === d).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
          return (
            <div key={d} className={clsx("card min-h-32 p-2.5", d === today && "border-primary")}
              onDragOver={(e) => canWrite && e.preventDefault()}
              onDrop={(e) => { const id = e.dataTransfer.getData("text/idea"); if (id && canWrite) void act("move", { action: "move", id, date: d }, t("content.planBoard.pereneseno")); }}>
              <div className="mb-2 flex items-baseline justify-between px-1">
                <span className="text-xs font-bold text-muted">{WEEKDAY[i]}</span>
                <span className={clsx("num text-sm", d === today && "text-primary")}>{Number(d.slice(8))}</span>
              </div>
              <div className="space-y-1.5">
                {items.map((it) => <IdeaCard key={it.id} it={it} today={today} onOpen={() => setEdit(it)} draggable={canWrite} />)}
                {!items.length && <p className="px-1 text-xs text-muted/70">—</p>}
              </div>
            </div>
          );
        })}
      </div>

      <section className="space-y-2">
        <h2 className="h2">{t("content.planBoard.ideiBezDaty")}</h2>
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
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{list.map((it) => <IdeaCard key={it.id} it={it} today={today} onOpen={() => setEdit(it)} draggable={canWrite} wide />)}</div>
                  {!q && found.length > 6 && <button type="button" className="btn-ghost px-3" onClick={() => setShowAllUndated((v) => !v)}>{showAllUndated ? t("content.planBoard.svernut") : t("content.planBoard.pokazatVse", { length: found.length })}</button>}
                  {q && !found.length && <p className="text-sm text-muted">{t("content.planBoard.nichegoNeNashlos")}</p>}
                </>
              );
            })()}
          </>
        ) : <EmptyState bare type="first" title={t("content.planBoard.ideyBezDatyNet")} text={canWrite ? t("content.planBoard.nazhmiteSobratNedelyuIli") : undefined} />}
      </section>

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

      {buildOpen && <BuildDialog businesses={biz === "all" ? businesses : [biz]} all={businesses} aiReady={aiReady} onClose={() => setBuildOpen(false)} onStarted={(r) => { setRun(r); setBuildOpen(false); timer.current = setTimeout(poll, 1500); }} />}
      {addOpen && <AddDialog businesses={businesses} defaultBiz={biz === "all" ? businesses[0] : biz} onClose={() => setAddOpen(false)} onSave={async (b) => { const r = await act("create", { action: "create", ...b }, t("content.planBoard.ideyaDobavlena")); if (r) setAddOpen(false); }} />}
      {edit && <IdeaDialog it={edit} businesses={businesses} canWrite={canWrite} busy={busy} onClose={() => setEdit(null)}
        onAct={async (body, ok) => { const r = await act<{ postId?: string; labItemId?: string; idea?: IdeaView; note?: string }>(String(body.action), { ...body, id: edit.id }, ok); if (r) setEdit(null); if (r?.postId && body.action === "draft") router.push(`/content/posts/${r.postId}`); return r; }} />}
      <ConfirmDialog open={!!confirmDel} onClose={() => setConfirmDel(null)} danger title={t("content.planBoard.udalitIdeyuNasovsem")} description={confirmDel?.title} confirmLabel={t("content.common.udalit")} busy={busy === "delete"}
        onConfirm={async () => { if (confirmDel) { await act("delete", { action: "delete", id: confirmDel.id }, t("content.planBoard.udaleno")); setConfirmDel(null); } }} />
    </div>
  );
}

function IdeaCard({ it, today, onOpen, draggable, wide }: { it: IdeaView; today: string; onOpen: () => void; draggable?: boolean; wide?: boolean }) {
  // Дата уже прошла, а пост не отмечен как готовый: не пишем «В плане», а честно «Не вышел».
  const missed = !!it.date && it.date < today && (it.status === "planned" || it.status === "new");
  return (
    <button type="button" onClick={onOpen} draggable={draggable} onDragStart={(e) => e.dataTransfer.setData("text/idea", it.id)}
      className={clsx("w-full rounded-lg border px-2 py-1.5 text-left text-xs hover:border-primary", it.status === "new" ? "border-dashed border-line bg-stone-2/60" : "border-line bg-white", wide && "text-sm")}>
      <span className="flex flex-wrap items-center gap-x-1.5 text-muted"><span className="num font-bold">{it.time ?? ""}</span><span>{FORMAT_LABEL[it.format]}</span>{it.business && <span className="ml-auto">{BIZ_NAME[it.business]}</span>}</span>
      <span className="mt-0.5 block font-semibold leading-snug text-ink">{it.title}</span>
      <span className="mt-1 flex flex-wrap items-center gap-1">{missed ? <StatusPill tone="waiting">{t("content.planBoard.neVyshel")}</StatusPill> : <StatusPill tone={TONE[it.status] ?? "neutral"}>{IDEA_STATUS_LABEL[it.status]}</StatusPill>}{it.postId && <span className="text-ink-2">{postLabel(it.postStatus, t)}</span>}</span>
    </button>
  );
}

function BuildDialog({ businesses, all, aiReady, onClose, onStarted }: { businesses: Biz[]; all: Biz[]; aiReady: boolean; onClose: () => void; onStarted: (r: Run) => void }) {
  const toast = useToast();
  const [sel, setSel] = useState<Biz[]>(businesses);
  const [weeks, setWeeks] = useState(2);
  const [trial, setTrial] = useState(true);
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { const r = await api<{ run: Run }>("/api/content/plan", { method: "POST", body: { action: "build", businesses: sel, weeks, trial: trial && weeks > 1, goal: goal || undefined } }); onStarted(r.run); }
    catch (e) { toast.error(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title={t("content.planBoard.sobratNedelyu")} description={aiReady ? t("content.planBoard.iiPredlozhitTemyPo") : t("content.planBoard.klyuchaIiNetPlan")}
      footer={<><button className="btn-quiet min-h-[44px]" onClick={onClose}>{t("content.common.otmena")}</button><button className="btn-primary min-h-[44px]" disabled={busy || !sel.length} onClick={go}>{busy ? "…" : t("content.planBoard.sobrat")}</button></>}>
      <div className="space-y-4 text-sm">
        {all.length > 1 && (
          <fieldset className="flex gap-3"><legend className="mb-1 font-semibold">{t("content.planBoard.dlyaKogo")}</legend>
            {all.map((b) => <label key={b} className="flex items-center gap-1.5"><input type="checkbox" checked={sel.includes(b)} onChange={(e) => setSel((s) => e.target.checked ? [...s, b] : s.filter((x) => x !== b))} />{BIZ_NAME[b]}</label>)}
          </fieldset>
        )}
        <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.naSkolkoNedel")}</span>
          <select className="input" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        {weeks > 1 && <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={trial} onChange={(e) => setTrial(e.target.checked)} /><span>{t("content.planBoard.snachalaProbnayaNedelyaOstalnye")}</span></label>}
        <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.celNedeliNeobyazatelno")}</span>
          <input className="input" maxLength={400} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={t("content.planBoard.naprimerZapolnitBudni")} /></label>
      </div>
    </Dialog>
  );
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

function IdeaDialog({ it, businesses, canWrite, busy, onClose, onAct }: { it: IdeaView; businesses: Biz[]; canWrite: boolean; busy: string | null; onClose: () => void; onAct: (body: Record<string, unknown>, ok?: string) => Promise<unknown> }) {
  const [title, setTitle] = useState(it.title), [hook, setHook] = useState(it.hook), [date, setDate] = useState(it.date ?? ""), [request, setRequest] = useState("");
  const [biz, setBiz] = useState<Biz | "">(it.business ?? "");
  const used = it.status === "in_work" || it.status === "done";
  const dirty = title !== it.title || hook !== it.hook || date !== (it.date ?? "") || biz !== (it.business ?? "");
  return (
    <Dialog open onClose={onClose} title={`${FORMAT_LABEL[it.format]} · ${IDEA_STATUS_LABEL[it.status]}`} size="lg"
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
        <label className="block"><span className="mb-1 block font-semibold">{t("content.planBoard.den")}</span><input type="date" className="input" value={date} disabled={!canWrite || used} onChange={(e) => setDate(e.target.value)} /></label>
        {it.reason && <p className="text-xs text-muted">{t("content.planBoard.pochemu", { reason: it.reason })}</p>}
        {canWrite && (
          <div className="space-y-2 border-t border-line pt-3">
            <div className="flex flex-wrap gap-2">
              {it.postId ? <Link className="btn-ghost px-3" href={`/content/posts/${it.postId}`}>{t("content.planBoard.otkrytChernovik")}</Link> : <button className="btn-primary px-3" disabled={!!busy || !it.business || dirty} title={!it.business ? t("content.planBoard.vyberiteBiznes") : undefined} onClick={() => onAct({ action: "draft" }, t("content.planBoard.chernovikSozdan"))}>{!it.business ? t("content.planBoard.vyberiteBiznes") : t("content.planBoard.vChernovik")}</button>}
              <button className="btn-ghost px-3" disabled={!!busy} onClick={() => onAct({ action: "lab" }, it.labItemId ? t("content.planBoard.uzheVChtoPoprobovat") : t("content.planBoard.ideyaPeredanaVChto"))}>{it.labItemId ? t("content.planBoard.vChtoPoprobovat") : t("content.planBoard.proveritIdeyu")}</button>
              {it.status === "dropped" ? <button className="btn-ghost px-3" onClick={() => onAct({ action: "restore" }, t("content.planBoard.ideyaVernulas"))}>{t("content.planBoard.vernut")}</button> : !used && <button className="btn-danger px-3" onClick={() => onAct({ action: "drop" }, t("content.planBoard.ideyaUbrana"))}>{t("content.planBoard.ubrat")}</button>}
            </div>
            {!used && (
              <div className="flex gap-2">
                <input className="input" placeholder={t("content.planBoard.chtoHotiteVmestoEtogo")} maxLength={300} value={request} onChange={(e) => setRequest(e.target.value)} />
                <button className="btn-ghost shrink-0 px-3" disabled={!!busy} onClick={() => onAct({ action: "replace", request }, t("content.planBoard.ideyaZamenena"))}>{t("content.planBoard.zamenit")}</button>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
