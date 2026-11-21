"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { InlineEdit } from "@/components/ui/inline-edit";
import { PropertyList, PropertyRow } from "@/components/ui/property";
import { StatusMenu } from "@/components/ui/status-menu";
import { useToast } from "@/components/ui/toast";
import { NextStep, EntityChip, EntityHeader } from "@/components/entity";
import { EntityActivity, EntityFiles, focusComposer, openCamera } from "@/components/activity";
import { errorMessage } from "@/lib/api-client";
import { HumanStep } from "@/components/ai";
import type { AiStepData } from "@/lib/ai/manual";
import { taskApi, TaskApiError } from "./api";
import { Checklist, type ChecklistItemV } from "./checklist";
import { QuickAdd } from "./quick-add";
import { OutboxCard } from "./outbox";
import { dueText } from "./due";
import { BIZ_LABEL, PRIORITY_OPTIONS, STATUS_OPTIONS, statusLabel, type Person, type TaskStatusV } from "./types";
import { t as tl, intlLocale } from "@/i18n";

export type TaskCardData = {
  task: {
    id: string; number: number; title: string; description: string | null; status: TaskStatusV; priority: string; business: "polar" | "homestory" | null;
    dueAt: string | null; remindAt: string | null; assigneeId: string | null; createdBy: string | null; createdAt: string; labels: string[];
    needsReview: boolean; reviewState: string | null; blockedReason: string | null; kind: string; draft: string | null; channel: string | null;
    contactId: string | null; parentId: string | null; templateKey: string | null; doneAt?: string | null;
  };
  checklist: ChecklistItemV[];
  subtasks: { id: string; number: number; title: string; status: TaskStatusV; assigneeId: string | null; dueAt: string | null }[];
  parent: { id: string; number: number; title: string } | null;
  links: { type: string; id: string; label: string; href: string; gone?: boolean }[];
  watchers: string[];
  source: { kind: string; text: string; href?: string };
  outbox: { name: string | null; phone: string | null; email: string | null } | null;
  canWrite: boolean;
  isReviewer: boolean;
  /** `kind='ai_step'`: the manual step of an AI process (3A). */
  aiStep?: { step: AiStepData; assigneeName: string | null; aiAvailable: boolean } | null;
};

const closed = (s: string) => s === "done" || s === "cancelled";
const fmtDay = (iso: string) => new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short" }).format(new Date(iso));

/** Load the card (`GET /api/tasks/:id`) and keep it fresh after every change. */
export function useTaskCard(id: string | null) {
  const [data, setData] = useState<TaskCardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!id) return;
    try { setData(await taskApi<TaskCardData>(`/api/tasks/${encodeURIComponent(id)}`, "GET")); setError(null); }
    catch (e) { setError(errorMessage(e, tl("tasks.taskCard.neUdalosOtkrytZadachu"))); }
  }, [id]);
  useEffect(() => { setData(null); void load(); }, [load]);
  return { data, error, reload: load };
}

/**
 * Карточка задачи (SPEC §3.5): everything editable in place, no «Редактировать» mode. Used in the Sheet and on /tasks/[id].
 */
export function TaskCardBody({ data, people, reload, page, isManager = false }: { data: TaskCardData; people: Person[]; reload: () => Promise<void> | void; page?: boolean; isManager?: boolean }) {
  const t = data.task;
  const router = useRouter();
  const toast = useToast();
  const [focusItem, setFocusItem] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [comment, setComment] = useState("");
  const ro = !data.canWrite;
  const userOpts = people.map((p) => ({ value: p.id, label: p.name }));
  const blocker = data.checklist.find((i) => i.required && !i.done) ?? null;
  const due = dueText(t.dueAt);

  const after = async () => { await reload(); router.refresh(); };
  const onError = (e: unknown, fallback: string) => {
    if (e instanceof TaskApiError && typeof e.data.checklistItemId === "string") {
      const itemId = e.data.checklistItemId;
      setFocusItem(itemId);
      requestAnimationFrame(() => document.getElementById(`ci-${itemId}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
      setTimeout(() => setFocusItem(null), 4000);
    }
    toast.show({ text: errorMessage(e, fallback), tone: "bad" });
  };
  const patch = async (body: Record<string, unknown>) => {
    try { await taskApi(`/api/tasks/${t.id}`, "PATCH", body); await after(); }
    catch (e) { onError(e, tl("common.common.neUdalosSohranit")); throw e; }
  };
  const act = async (url: string, body: unknown, ok?: string, undo?: () => Promise<unknown>) => {
    try {
      await taskApi(url, "POST", body); await after();
      if (ok && undo) toast.undo(ok, async () => { await undo(); await after(); });
      else if (ok) toast.ok(ok);
    } catch (e) { onError(e, tl("tasks.taskCard.neUdalosVypolnitDeystvie")); }
  };
  const setStatus = async (status: TaskStatusV) => {
    const prev = t.status;
    await act(`/api/tasks/${t.id}/status`, { status }, tl("tasks.taskCard.status", { status: statusLabel(status) }), () => taskApi(`/api/tasks/${t.id}/status`, "POST", { status: prev }));
  };
  const done = () => setStatus("done");
  const postpone = (preset: "tomorrow" | "week") => {
    const prev = t.dueAt;
    return act(`/api/tasks/${t.id}/postpone`, { preset }, preset === "tomorrow" ? tl("tasks.taskCard.otlozhenoNaZavtra") : tl("tasks.taskCard.otlozhenoNaNedelyu"), () => taskApi(`/api/tasks/${t.id}`, "PATCH", { dueAt: prev }));
  };
  const review = (action: "request" | "accept" | "return", c?: string) => act(`/api/tasks/${t.id}/review`, { action, comment: c },
    action === "request" ? tl("tasks.taskCard.otpravlenoNaProverku") : action === "accept" ? tl("tasks.taskCard.prinyato") : tl("tasks.taskCard.vernuliNaDorabotku"));

  // ---- «Что дальше»
  let next: { situation: string; primary?: { label: string; onClick: () => void }; others?: { label: string; onClick: () => void }[]; why?: string };
  if (closed(t.status)) next = { situation: t.status === "done" ? tl("tasks.taskCard.zadachaZakryta", { closedOn: t.doneAt ? ` ${fmtDay(t.doneAt)}` : "" }) : tl("tasks.taskCard.zadachaOtmenena"), primary: ro ? undefined : { label: tl("common.common.vernutVRabotu"), onClick: () => setStatus("in_progress") } };
  else if (t.reviewState === "requested" && data.isReviewer) next = {
    situation: tl("tasks.taskCard.ispolnitelOtpravilZadachuNa"), primary: { label: tl("common.common.prinyat"), onClick: () => review("accept") },
    others: [{ label: tl("tasks.taskCard.vernutSKommentariem"), onClick: () => setReturning(true) }],
  };
  else if (t.reviewState === "requested") next = { situation: tl("tasks.taskCard.zadachaNaProverkeU") };
  else if (blocker) next = {
    situation: tl("tasks.taskCard.ostalos", { text: blocker.text, valueType: blocker.valueType === "photo" ? tl("tasks.taskCard.nuzhnoFoto") : "" }),
    primary: { label: tl("tasks.taskCard.pereytiKPunktu"), onClick: () => { setFocusItem(blocker.id); document.getElementById(`ci-${blocker.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); } },
    why: tl("tasks.taskCard.obyazatelnyePunktyChekLista"),
  };
  else if (t.kind === "ai_step" && data.aiStep) next = { situation: tl("tasks.taskCard.etoShagProcessaZapolnite") };
  else if (t.kind === "outbox") next = { situation: tl("tasks.taskCard.tekstDlyaKlientaGotov") };
  else if (t.needsReview) next = {
    situation: t.reviewState === "returned" ? tl("tasks.taskCard.zadachuVernuliNaDorabotku") : tl("tasks.taskCard.nuzhnaProverkaPostanovschikom"),
    primary: ro ? undefined : { label: tl("tasks.taskCard.otpravitNaProverku"), onClick: () => review("request") },
    others: ro ? undefined : [{ label: tl("tasks.common.otlozhitNaZavtra"), onClick: () => postpone("tomorrow") }],
  };
  else next = {
    situation: due.overdue ? tl("tasks.taskCard.srokProshel", { text: due.text }) : tl("tasks.taskCard.otmetteKogdaBudetSdelano"),
    primary: ro ? undefined : { label: tl("common.common.gotovo"), onClick: done },
    others: ro ? undefined : [{ label: tl("tasks.common.otlozhitNaZavtra"), onClick: () => postpone("tomorrow") }, { label: tl("tasks.taskCard.otlozhitNaNedelyu"), onClick: () => postpone("week") }],
  };

  const titleNode = (
    <div className="flex items-start gap-2">
      <button type="button" role="checkbox" aria-checked={t.status === "done"} disabled={ro} aria-label={tl("common.common.gotovo")} onClick={() => setStatus(t.status === "done" ? "todo" : "done")}
        className={clsx("mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded border", t.status === "done" ? "border-ok bg-ok text-white" : "border-stone-3 hover:border-ok")}>
        {t.status === "done" && <Icon name="check" className="h-3.5 w-3.5" />}
      </button>
      <InlineEdit label={tl("tasks.taskCard.nazvanieZadachi")} value={t.title} required locked={ro} className="min-w-0 flex-1 text-lg font-semibold"
        onSave={(v) => patch({ title: v })} />
    </div>
  );
  const statusNode = <StatusMenu value={t.status} options={STATUS_OPTIONS} disabled={ro} onSelect={(v) => setStatus(v)} />;
  const chipsNode = (
    <>
      {t.business && <span className={clsx("chip", t.business === "polar" ? "bg-polar-soft text-polar" : "bg-home-soft text-home")}>{BIZ_LABEL[t.business]}</span>}
      {t.dueAt && <span suppressHydrationWarning className={clsx("chip", due.overdue ? "bg-bad/10 text-bad-text" : "bg-surface-sunken text-ink-2")}>{tl("tasks.taskCard.srok", { text: due.text })}{due.overdue ? " ⚠" : ""}</span>}
      {t.assigneeId && <span className="chip bg-surface-sunken text-ink-2">@{people.find((p) => p.id === t.assigneeId)?.name ?? "—"}</span>}
      {t.priority !== "normal" && <span className={clsx("chip", t.priority === "urgent" ? "bg-bad/10 text-bad-text" : "bg-warn/15 text-ink")}>{PRIORITY_OPTIONS.find((o) => o.value === t.priority)?.label}</span>}
      {t.reviewState === "requested" && <span className="chip bg-warn/15 text-ink">{tl("tasks.common.zhdetProverki")}</span>}
    </>
  );

  return (
    <div className="space-y-5 pb-20 sm:pb-4">
      {page ? (
        <EntityHeader back={{ href: "/tasks", label: tl("common.common.zadachi") }} number={`T-${t.number}`} title={titleNode} status={statusNode} meta={chipsNode}
          actions={<TaskMenu data={data} reload={() => void reload()} isManager={isManager} />} />
      ) : (
        <div>
          {titleNode}
          <div className="mt-2 flex flex-wrap items-center gap-2 pl-7">{statusNode}{chipsNode}</div>
        </div>
      )}

      <div data-next-step>
        <NextStep situation={next.situation} primary={next.primary} others={next.others} why={next.why} />
        {returning && (
          <form className="mt-2 space-y-2" onSubmit={async (e) => { e.preventDefault(); await review("return", comment); setReturning(false); setComment(""); }}>
            <textarea autoFocus className="input w-full text-sm" rows={3} placeholder={tl("tasks.taskCard.chtoIspravit")} value={comment} onChange={(e) => setComment(e.target.value)} aria-label={tl("tasks.taskCard.kommentariyKVozvratu")} />
            <div className="flex gap-2"><button className="btn-primary min-h-[40px]" disabled={!comment.trim()}>{tl("common.common.vernut")}</button><button type="button" className="btn-quiet" onClick={() => setReturning(false)}>{tl("common.common.otmena")}</button></div>
          </form>
        )}
      </div>

      {t.kind === "outbox" && data.outbox && !closed(t.status) && (
        <section aria-label={tl("tasks.taskCard.kOtpravke")}>
          <h3 className="mb-1 text-sm font-semibold">{tl("tasks.taskCard.kOtpravke")}</h3>
          <ul><OutboxCard it={{ id: t.id, title: t.title, draft: t.draft ?? "", channel: t.channel, contactId: t.contactId, name: data.outbox.name, phone: data.outbox.phone, email: data.outbox.email, dueLabel: t.dueAt ? due.text : null, overdue: due.overdue, highlight: false }} onDone={after} /></ul>
        </section>
      )}

      {t.kind === "ai_step" && data.aiStep ? (
        <section aria-label={tl("tasks.taskCard.shagProcessa")}>
          <HumanStep
            taskId={t.id}
            step={{ title: data.aiStep.step.title, form: data.aiStep.step.form, prefill: data.aiStep.step.prefill, hint: data.aiStep.step.hint, reason: data.aiStep.step.reason, reasonText: data.aiStep.step.reasonText, step: data.aiStep.step.step, aiDraft: data.aiStep.step.aiDraft }}
            assigneeName={data.aiStep.assigneeName}
            dueAt={t.dueAt}
            done={closed(t.status) || ro}
            aiAvailable={data.aiStep.aiAvailable}
            onDone={() => void after()}
          />
        </section>
      ) : (
        <section aria-label={tl("tasks.taskCard.opisanie")}>
          <h3 className="mb-1 text-sm font-semibold">{tl("tasks.taskCard.opisanie")}</h3>
          <InlineEdit label={tl("tasks.taskCard.opisanie")} type="textarea" value={t.description ?? ""} placeholder={tl("tasks.taskCard.dobavitOpisanie")} locked={ro} className="text-sm whitespace-pre-wrap"
            onSave={(v) => patch({ description: v || null })} />
        </section>
      )}

      <Checklist taskId={t.id} items={data.checklist} people={people} canWrite={!ro} onChanged={after} focusId={focusItem} />

      <section aria-label={tl("tasks.common.podzadachi")}>
        <h3 className="mb-1 text-sm font-semibold">{tl("tasks.taskCard.podzadachi")}<span className="num font-normal text-muted">{data.subtasks.filter((s) => closed(s.status)).length}/{data.subtasks.length}</span></h3>
        {data.parent && <p className="mb-1 text-sm text-muted">{tl("tasks.taskCard.etoPodzadacha")}<Link className="text-primary" href={`?open=${data.parent.number}`} scroll={false}>T-{data.parent.number} {data.parent.title}</Link></p>}
        <ul className="mb-1 space-y-0.5">
          {data.subtasks.map((s) => (
            <li key={s.id} className="flex min-h-[32px] items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4" checked={s.status === "done"} disabled={ro} aria-label={tl("tasks.taskCard.gotovo", { title: s.title })}
                onChange={(e) => act(`/api/tasks/${s.id}/status`, { status: e.target.checked ? "done" : "todo" })} />
              <Link href={page ? `/tasks/${s.number}` : `?open=${s.number}`} scroll={false} className={clsx("min-w-0 flex-1 truncate hover:text-primary", closed(s.status) && "text-muted line-through")}>
                <span className="num text-muted">T-{s.number}</span> {s.title}
              </Link>
              {s.assigneeId && <span className="text-xs text-muted">@{people.find((p) => p.id === s.assigneeId)?.name}</span>}
              {s.dueAt && <span className={clsx("text-xs", dueText(s.dueAt).overdue ? "text-bad-text" : "text-muted")}>{dueText(s.dueAt).text}</span>}
            </li>
          ))}
        </ul>
        {!ro && !data.parent && <QuickAdd compact defaults={{ parentId: t.id, business: t.business }} onCreated={() => void reload()} />}
      </section>

      <section aria-label={tl("common.common.fayly")}>
        <EntityFiles type="task" id={t.id} tags={[tl("common.common.foto"), tl("tasks.taskCard.dokument")]} preset="task" />
      </section>

      <PropertyList title={tl("common.common.svoystva")}>
        <PropertyRow kind="select" label={tl("tasks.common.status")} value={t.status} options={STATUS_OPTIONS} locked={ro} onSave={(v) => { if (v) return setStatus(v as TaskStatusV); }} />
        <PropertyRow kind="user" label={tl("common.common.ispolnitel")} value={t.assigneeId} options={userOpts} clearable locked={ro} onSave={(v) => patch({ assigneeId: v })} />
        <PropertyRow kind="users" label={tl("tasks.taskCard.nablyudateli")} value={data.watchers} options={userOpts} locked={ro}
          onSave={async (v) => { try { await taskApi(`/api/tasks/${t.id}/watchers`, "POST", { userIds: v }); await reload(); } catch (e) { onError(e, tl("tasks.taskCard.neUdalosSohranitNablyudateley")); throw e; } }} />
        <PropertyRow kind="datetime" label={tl("common.common.srok")} value={t.dueAt} locked={ro} onSave={(v) => patch({ dueAt: v })} />
        <PropertyRow kind="datetime" label={tl("common.common.napomnit")} value={t.remindAt} locked={ro} placeholder={tl("tasks.taskCard.kogdaNapomnit")} onSave={(v) => patch({ remindAt: v })} />
        <PropertyRow kind="select" label={tl("tasks.common.prioritet")} value={t.priority} options={PRIORITY_OPTIONS} locked={ro} onSave={(v) => { if (v) return patch({ priority: v }); }} />
        <PropertyRow kind="select" label={tl("common.more.biznes")} value={t.business} options={[{ value: "polar", label: "Polar" }, { value: "homestory", label: "HomeStory" }]} clearable locked={ro} placeholder={tl("tasks.common.obschaya")} onSave={(v) => patch({ business: v })} />
        <PropertyRow kind="tags" label={tl("tasks.taskCard.metki")} value={t.labels} locked={ro} onSave={(v) => patch({ labels: v })} />
        <PropertyRow kind="bool" label={tl("tasks.taskCard.nuzhnaProverka")} value={t.needsReview} locked={ro} onSave={(v) => patch({ needsReview: v })} />
        <PropertyRow label={tl("tasks.taskCard.blokiruet")} value={t.blockedReason} locked={ro} placeholder={tl("tasks.taskCard.chtoMeshaet")} onSave={(v) => patch({ blockedReason: v })} />
      </PropertyList>

      <section aria-label={tl("common.common.svyazano")} className="text-sm">
        <h3 className="mb-1 text-label font-semibold tracking-wide text-muted">{tl("common.common.svyazano")}</h3>
        {data.links.length ? (
          <div className="flex flex-wrap gap-2">
            {data.links.map((l) => l.gone
              ? <span key={l.type + l.id} className="chip bg-surface-sunken text-muted line-through" title={tl("tasks.taskCard.obektUdalen2")}>{tl("tasks.taskCard.obektUdalen", { label: l.label })}</span>
              : ["contact", "order", "deal"].includes(l.type) ? <EntityChip key={l.type + l.id} type={l.type} id={l.id} label={l.label} />
              : <Link key={l.type + l.id} href={l.href} className="chip border border-line bg-white text-ink-2 hover:text-primary">{l.label}</Link>)}
          </div>
        ) : <p className="text-muted">—</p>}
        <p className="mt-2 text-caption text-muted">
          {tl("tasks.taskCard.sozdano")}{data.source.kind === "user" ? (people.find((p) => p.id === t.createdBy)?.name ?? tl("tasks.taskCard.sotrudnikom")) : data.source.text} · {fmtDay(t.createdAt)}
          {data.source.href && <> · <Link href={data.source.href} className="text-primary">{data.source.kind === "rule" ? tl("tasks.taskCard.nastroit") : tl("tasks.taskCard.otkrytIstochnik")}</Link></>}
        </p>
      </section>

      <section aria-label={tl("common.common.aktivnost")}>
        <EntityActivity type="task" id={t.id} />
      </section>

      {/* phone: bottom bar [Готово ✓] [💬] [📷] [⋯] */}
      {!page && !ro && !closed(t.status) && t.kind !== "outbox" && t.kind !== "ai_step" && (
        <div className="fixed inset-x-0 bottom-0 z-sheet-phone flex gap-2 border-t border-line bg-white px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:hidden">
          <button type="button" className="btn-primary min-h-[48px] flex-1" onClick={next.primary?.onClick ?? done}>{next.primary?.label ?? tl("tasks.taskCard.gotovo2")}</button>
          <button type="button" className="btn-ghost min-h-[48px] w-12" aria-label={tl("common.common.kommentariy")} onClick={() => focusComposer({ type: "task", id: t.id })}>💬</button>
          <button type="button" className="btn-ghost min-h-[48px] w-12" aria-label={tl("common.common.foto")} onClick={() => openCamera({ type: "task", id: t.id })}>📷</button>
          <button type="button" className="btn-ghost min-h-[48px] w-12" aria-label={tl("tasks.common.otlozhitNaZavtra")} onClick={() => postpone("tomorrow")}>⋯</button>
        </div>
      )}
    </div>
  );
}

/** «⋯» of the card: duplicate, from template, make a template, copy link, delete. */
export function TaskMenu({ data, reload, isManager }: { data: TaskCardData; reload: () => void; isManager: boolean }) {
  const t = data.task;
  const router = useRouter();
  const toast = useToast();
  const [tpls, setTpls] = useState<{ key: string; title: string }[] | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); toast.ok(ok); reload(); router.refresh(); } catch (e) { toast.show({ text: errorMessage(e, tl("tasks.common.neUdalos")), tone: "bad" }); }
  };
  const item = "flex min-h-[40px] w-full items-center px-3 text-left text-sm hover:bg-stone disabled:opacity-50";
  return (
    <details className="relative" onToggle={async (e) => { if ((e.target as HTMLDetailsElement).open && !tpls) { try { setTpls((await taskApi<{ templates: { key: string; title: string; active: boolean }[] }>("/api/task-templates", "GET")).templates.filter((x) => x.active)); } catch { setTpls([]); } } }}>
      <summary className="btn-quiet flex min-h-[40px] min-w-[40px] cursor-pointer list-none items-center justify-center" aria-label={tl("tasks.common.escheDeystviya")}><Icon name="more" className="h-4 w-4" /></summary>
      <div className="absolute right-0 z-menu mt-1 w-64 rounded-xl border border-line bg-white py-1 shadow-pop">
        <button type="button" className={item} disabled={!data.canWrite} onClick={() => run(async () => { const r = await taskApi<{ task: { number: number } }>(`/api/tasks/${t.id}/duplicate`); router.push(`?open=${r.task.number}`, { scroll: false }); }, tl("tasks.taskCard.sozdanaKopiya"))}>{tl("tasks.taskCard.dublirovat")}</button>
        <button type="button" className={item} onClick={async () => { await navigator.clipboard?.writeText(`${location.origin}/tasks/${t.number}`); toast.ok(tl("tasks.taskCard.ssylkaSkopirovana")); }}>{tl("tasks.taskCard.skopirovatSsylku")}</button>
        {data.canWrite && (
          <div className="border-t border-line py-1">
            <p className="px-3 py-1 text-caption text-muted">{tl("tasks.taskCard.sozdatIzShablonaPunkty")}</p>
            {tpls === null ? <p className="px-3 text-caption text-muted">{tl("common.common.zagruzka")}</p> : tpls.map((x) => (
              <button key={x.key} type="button" className={item} onClick={() => run(() => taskApi(`/api/tasks/${t.id}/template`, "POST", { key: x.key, action: "apply" }), tl("tasks.taskCard.shablonPrimenen", { title: x.title }))}>{x.title}</button>
            ))}
          </div>
        )}
        {isManager && (
          <button type="button" className={clsx(item, "border-t border-line")} onClick={() => {
            const key = prompt(tl("tasks.taskCard.klyuchShablonaLatinicaNaprimer"), `my.t${t.number}`);
            if (key) void run(() => taskApi(`/api/tasks/${t.id}/template`, "POST", { key, action: "save" }), tl("tasks.taskCard.shablonSohranenNastroykiShablony"));
          }}>{tl("tasks.taskCard.sdelatShablonom")}</button>
        )}
        {isManager && (
          <button type="button" className={clsx(item, "border-t border-line text-bad-text")} onClick={() => {
            const snapshot = { ids: [t.id] };
            void run(async () => {
              const r = await taskApi<{ before: unknown[] }>("/api/tasks/bulk", "POST", { ...snapshot, op: { archive: true } });
              toast.undo(tl("tasks.taskCard.zadachaVArhive"), async () => { await taskApi("/api/tasks/bulk", "POST", { restore: r.before }); router.refresh(); });
              router.push("/tasks", { scroll: false });
            }, tl("tasks.common.vArhive"));
          }}>{tl("tasks.common.vArhiv")}</button>
        )}
      </div>
    </details>
  );
}
