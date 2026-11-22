"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { PropertyList, PropertyRow } from "@/components/ui/property";
import { DateTimeField } from "@/components/ui/date-time-field";
import { NextStep, type NextStepAction } from "@/components/entity";
import type { OrderStep } from "@/lib/orders/next-step";
import { applySewingTemplate, createOrderTask, setOrderTaskDone } from "@/app/(app)/orders/[id]/actions";
import { useOrderStage } from "./order-actions";
import { t as tl, intlLocale } from "@/i18n";

type StageRef = { key: string; label: string };

/** «Что дальше» заказа: ключ из next-step.ts → конкретное действие (ссылка, PATCH, смена этапа с диалогом). */
export function OrderNextStep({ orderId, step, stages, current, inboxHref, canEdit, behind = null }: {
  orderId: string; step: OrderStep; stages: StageRef[]; current: string; inboxHref: string; canEdit: boolean;
  /** Этап отстаёт от фактов (КП, оплата): предложить перевести, а не молчать. */
  behind?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const { go, ui } = useOrderStage(orderId, current);
  const stage = (key: string) => stages.find((s) => s.key === key) ?? { key, label: key };
  const patch = async (body: Record<string, unknown>, ok: string) => { try { await api(`/api/orders/${orderId}`, { method: "PATCH", body }); toast.ok(ok); router.refresh(); } catch (e) { toast.error(e); } };
  const pay: NextStepAction = { label: tl("orders.common.prinyatOplatu"), href: "?tab=payment&pay=1" };
  const task: NextStepAction = { label: tl("orders.orderCard.zadachaPoZakazu"), onClick: () => { document.getElementById("order-task")?.scrollIntoView({ behavior: "smooth", block: "center" }); document.querySelector<HTMLInputElement>("#order-task input")?.focus(); } };
  const write: NextStepAction = { label: tl("common.common.napisatKlientu"), href: inboxHref };
  const quote: NextStepAction = { label: tl("orders.common.otkrytKp"), href: `/orders/${orderId}/quote` };
  const map: Record<OrderStep["key"], NextStepAction> = {
    record_measure: { label: step.label, href: "?tab=measure" },
    build_quote: { label: step.label, onClick: async () => { try { await api("/api/quotes", { method: "POST", body: { orderId } }); router.push(`/orders/${orderId}/quote`); } catch (e) { toast.error(e); } } },
    send_quote: { label: step.label, href: `/orders/${orderId}/quote` },
    new_quote_version: { label: step.label, href: `/orders/${orderId}/quote` },
    quote_waiting: { label: step.label, href: inboxHref },
    remind_quote: { label: step.label, href: inboxHref },
    request_prepay: { label: step.label, href: inboxHref },
    mark_fabric_ordered: { label: step.label, onClick: () => patch({ fabricStatus: "ordered" }, tl("orders.orderCard.tkanZakazana")) },
    mark_fabric_arrived: { label: step.label, onClick: () => patch({ fabricStatus: "arrived" }, tl("orders.orderCard.tkanPrishla")) },
    to_sewing: { label: step.label, onClick: () => go(stage("in_work")) },
    mark_ready: { label: step.label, onClick: () => go(stage("ready")) },
    arrange_delivery: { label: step.label, onClick: () => go(stage("delivery")) },
    collect_payment: { label: step.label, href: "?tab=payment&pay=1" },
    close_order: { label: step.label, onClick: () => go(stage("done")) },
    ask_review: { label: step.label, href: inboxHref },
    set_pickup: { label: step.label, onClick: () => document.getElementById("order-fields")?.scrollIntoView({ behavior: "smooth" }) },
    picked_up: { label: step.label, onClick: () => go(stage("in_work")) },
    reopen: { label: step.label, onClick: () => go(stages[0]) },
  };
  const others = [pay, task, write, quote].filter((a) => a.label !== map[step.key].label && !(a.href && a.href === map[step.key].href));
  return (
    <>
      <NextStep situation={step.situation} why={step.why} primary={canEdit ? map[step.key] : undefined} others={canEdit ? others : [write]} />
      {canEdit && behind && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-white px-3 py-2 text-sm" data-stage-behind>
          <span className="min-w-0 flex-1">{tl("orders.dealSync.stageBehind", { current: stage(current).label, stage: stage(behind).label })}</span>
          <button type="button" className="btn-ghost min-h-[40px]" onClick={() => go(stage(behind))}>{tl("orders.dealSync.moveTo", { stage: stage(behind).label })}</button>
        </p>
      )}
      {ui}
    </>
  );
}

type U = { id: string; name: string };

/** Свойства заказа на «Обзоре»: правка на месте, каждое поле сохраняется сразу (PATCH /api/orders/:id). */
export function OrderProps({ orderId, kind, users, fabric, canEdit, o }: {
  orderId: string; kind: "sewing" | "cleaning"; users: U[]; fabric: { key: string; label: string }[]; canEdit: boolean;
  o: { assigneeId: string | null; dueAt: string | null; measureAt: string | null; pickupAt: string | null; deliveryAt: string | null; address: string; fabricStatus: string | null };
}) {
  const router = useRouter();
  const save = async (body: Record<string, unknown>) => { await api(`/api/orders/${orderId}`, { method: "PATCH", body }); router.refresh(); };
  const opts = users.map((u) => ({ value: u.id, label: u.name }));
  const lock = !canEdit;
  const why = tl("orders.orderCard.pravitMozhetMenedzherIli");
  return (
    <PropertyList title={tl("common.common.svoystva")}>
      <PropertyRow kind="user" label={tl("common.common.otvetstvennyy")} value={o.assigneeId} options={opts} clearable locked={lock} lockedReason={why} onSave={(v) => save({ assigneeId: v })} />
      <PropertyRow kind="datetime" label={tl("orders.common.srokGotovnosti")} value={o.dueAt} locked={lock} lockedReason={why} onSave={(v) => save({ dueAt: v })} />
      {kind === "sewing"
        ? <PropertyRow kind="datetime" label={tl("common.common.zamer")} value={o.measureAt} locked={lock} lockedReason={why} onSave={(v) => save({ measureAt: v })} />
        : <PropertyRow kind="datetime" label={tl("orders.common.zabor")} value={o.pickupAt} locked={lock} lockedReason={why} onSave={(v) => save({ pickupAt: v })} />}
      <PropertyRow kind="datetime" label={tl("orders.orderCard.dostavkaMontazh")} value={o.deliveryAt} locked={lock} lockedReason={why} onSave={(v) => save({ deliveryAt: v })} />
      {kind === "sewing" && <PropertyRow kind="select" label={tl("orders.common.tkan")} value={o.fabricStatus} options={fabric.map((f) => ({ value: f.key, label: f.label, tone: f.key === "arrived" || f.key === "cut" ? "done" : f.key === "ordered" ? "waiting" : "neutral" }))} clearable locked={lock} lockedReason={why} onSave={(v) => save({ fabricStatus: v })} />}
      <PropertyRow label={tl("common.common.adres")} value={o.address || null} locked={lock} lockedReason={why} onSave={(v) => save({ address: v ?? "" })} />
    </PropertyList>
  );
}

export type OrderTaskRow = { id: string; title: string; done: boolean; dueAt: string | null; assignee: string | null; parentId: string | null; overdue: boolean };

const dueText = (iso: string | null) => (iso ? new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short" }).format(new Date(iso)) : null);

/** Строка задачи: чекбокс «готово», срок, исполнитель. */
function TaskLine({ orderId, t, sub }: { orderId: string; t: OrderTaskRow; sub?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(t.done); // оптимистично: галочка сразу, при ошибке возвращается
  return (
    <li className={clsx("flex min-h-[44px] items-center gap-3 px-3 py-1.5 text-sm", sub && "pl-8")}>
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary" checked={done} disabled={busy} aria-label={tl("orders.orderCard.gotovo", { title: t.title })}
        onChange={async (e) => {
          const v = e.target.checked; setDone(v); setBusy(true);
          const r = await setOrderTaskDone(orderId, t.id, v); setBusy(false);
          if (!r.ok) { setDone(!v); toast.show({ text: r.error, tone: "bad" }); } else router.refresh();
        }} />
      <a href={`/tasks?task=${t.id}`} className={clsx("min-w-0 flex-1 truncate hover:text-primary", done && "text-muted line-through")}>{t.title}</a>
      {t.assignee && <span className="max-w-[40%] truncate text-xs text-muted">{t.assignee}</span>}
      {t.dueAt && <span className={clsx("num shrink-0 text-xs", t.overdue && !t.done ? "font-semibold text-bad-text" : "text-muted")}>{dueText(t.dueAt)}</span>}
    </li>
  );
}

/** Вкладка «Производство»: этапы пошива как подзадачи шаблона `hs.sewing`, остальные задачи заказа. */
export function ProductionTasks({ orderId, tasks, canEdit, sewing }: { orderId: string; tasks: OrderTaskRow[]; canEdit: boolean; sewing: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const roots = tasks.filter((t) => !t.parentId || !tasks.some((p) => p.id === t.parentId));
  const kids = (id: string) => tasks.filter((t) => t.parentId === id);
  const hasSewing = tasks.some((t) => t.title.startsWith("Пошив: полный цикл"));
  return (
    <div>
      {roots.length === 0 ? <p className="px-3 py-3 text-sm text-muted">{tl("orders.orderCard.zadachPoZakazuPoka")}</p> : (
        <ul className="divide-y divide-line">
          {roots.map((r) => (
            <li key={r.id}>
              <ul><TaskLine orderId={orderId} t={r} />{kids(r.id).map((k) => <TaskLine key={k.id} orderId={orderId} t={k} sub />)}</ul>
            </li>
          ))}
        </ul>
      )}
      {sewing && canEdit && !hasSewing && (
        <div className="border-t border-line p-3">
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={async () => {
            setBusy(true); const r = await applySewingTemplate(orderId); setBusy(false);
            if (!r.ok) toast.show({ text: r.error, tone: "bad" }); else { toast.ok(r.message ?? tl("common.common.gotovo")); router.refresh(); }
          }}>{busy ? tl("common.common.sozdayu") : tl("orders.orderCard.sozdatEtapyPoshivaRaskroy")}</button>
        </div>
      )}
    </div>
  );
}

/** «Задача по заказу»: одна строка + исполнитель + срок. Связи с заказом, клиентом и сделкой проставляются сами. */
export function OrderTaskForm({ orderId, users, me }: { orderId: string; users: U[]; me: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [who, setWho] = useState(me ?? "");
  const [due, setDue] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const lock = useRef(false);
  return (
    <form id="order-task" className="space-y-2" onSubmit={async (e) => {
      e.preventDefault();
      if (lock.current) return;
      lock.current = true; setErr(null);
      const r = await createOrderTask(orderId, { title, assigneeId: who || null, dueAt: due });
      lock.current = false;
      if (!r.ok) { setErr(r.error); return; }
      toast.ok(r.message ?? tl("common.common.zadachaSozdana")); setTitle(""); setDue(null); setOpen(false); router.refresh();
    }}>
      <div className="flex gap-2">
        <input className="input min-h-[44px] flex-1" aria-label={tl("orders.orderCard.zadachaPoZakazu")} placeholder={tl("orders.orderCard.zadachaPoZakazu2")} maxLength={300} value={title} onFocus={() => setOpen(true)} onChange={(e) => setTitle(e.target.value)} />
        <button className="btn-ghost min-h-[44px]" disabled={!title.trim()}>{tl("common.common.sozdat")}</button>
      </div>
      {open && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label><span className="label">{tl("common.common.ispolnitel")}</span><select className="input" value={who} onChange={(e) => setWho(e.target.value)}><option value="">{tl("common.common.ya")}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>
          <DateTimeField label={tl("common.common.srok")} value={due} onChange={setDue} />
        </div>
      )}
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
    </form>
  );
}
