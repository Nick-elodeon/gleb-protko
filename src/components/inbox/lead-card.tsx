"use client";
/**
 * Заявка в диалоге (Main.dc.html, PhoneThread.dc.html): «ИИ · разбор переписки» — услуга, изделия, ответственный и почему он;
 * «Принять» / «Изменить» / «Не заявка» — одно нажатие. «Сделать смету из переписки» (HomeStory) и «Передать другому».
 * Polar: только пометка «упоминает здоровье — проверить противопоказания», никаких медицинских ответов.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Avatar, Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { api as request } from "@/lib/api-client";
import { useSubmit } from "@/components/crm/use-submit";
import type { LeadCardView, Person } from "@/lib/crm/lead-view";
import { t as tl } from "@/i18n";

const KINDS = ["curtains", "roman", "blinds", "cornices", "montage"] as const;
const KIND_LABEL: Record<string, () => string> = {
  curtains: () => tl("inbox.kind.curtains"), roman: () => tl("inbox.kind.roman"), blinds: () => tl("inbox.kind.blinds"),
  cornices: () => tl("inbox.kind.cornices"), montage: () => tl("inbox.kind.montage"),
};
const kindLabel = (k: string) => KIND_LABEL[k]?.() ?? k;

function KindChip({ k, on, onClick }: { k: string; on?: boolean; onClick?: () => void }) {
  const cls = clsx("rounded-full border px-2 py-0.5 text-micro font-semibold", on ? "border-primary bg-primary/10 text-primary" : "border-line text-muted");
  return onClick ? <button type="button" aria-pressed={on} onClick={onClick} className={clsx(cls, "min-h-[32px] px-2.5")}>{kindLabel(k)}</button> : <span className={cls}>{kindLabel(k)}</span>;
}

export function PersonLine({ p }: { p: Person }) {
  return (
    <span className="min-w-0">
      <span className="block truncate font-medium">{p.name}</span>
      <span className={clsx("block truncate text-micro", p.onShift ? "text-ok-text" : "text-muted")}>
        {p.onShift ? (p.shiftEnd ? tl("inbox.person.onShiftUntil", { time: p.shiftEnd }) : tl("inbox.person.onShift")) : tl("inbox.person.offShift")} · {tl("inbox.person.openDeals", { n: p.openDeals })}
      </span>
    </span>
  );
}

export function LeadCard({ conversationId, lead, services, people }: {
  conversationId: string; lead: LeadCardView; services: { key: string; name: string }[]; people: Person[];
}) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [editing, setEditing] = useState(false);
  const [svc, setSvc] = useState(lead.serviceKey ?? services[0]?.key ?? "");
  const [kinds, setKinds] = useState<string[]>(lead.productKinds);
  const [owner, setOwner] = useState<string>(lead.owner?.id ?? "");
  const withKinds = lead.business === "homestory" && svc === "order";
  const post = (body: object, ok: string) => run(async () => {
    try { await request(`/api/inbox/${conversationId}/lead`, { method: "POST", body }); toast.ok(ok); setEditing(false); router.refresh(); }
    catch (e) { toast.error(e, tl("inbox.lead.failed")); }
  });
  const pending = lead.status === "pending";
  const doubt = pending && Boolean(lead.notLeadReason);

  if (lead.status === "not_lead") {
    return <div className="border-b border-line bg-stone/60 px-4 py-2 text-small text-muted" data-lead-status="not_lead">{tl("inbox.lead.closedNotLead", { reason: lead.notLeadReason ?? "" })}</div>;
  }
  return (
    <section className={clsx("border-b border-line px-4 py-3", pending ? "bg-primary/[0.04]" : "bg-white")} aria-label={tl("inbox.lead.aria")} data-lead-status={lead.status}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small">
        <span className="text-micro font-semibold text-muted">{pending ? tl("inbox.lead.aiTitle") : tl("inbox.lead.acceptedTitle")}</span>
        {pending && <span className={clsx("font-semibold", doubt ? "text-warn-text" : "text-ink")}>{doubt ? tl("inbox.lead.maybeNotLead", { reason: lead.notLeadReason ?? "" }) : tl("inbox.lead.looksLikeLead")}</span>}
        {lead.serviceName && <span className="rounded-md bg-stone-2 px-1.5 py-0.5 text-micro font-semibold">{lead.business === "polar" ? "Polar" : "HomeStory"} · {lead.serviceName}</span>}
        {!editing && lead.productKinds.map((k) => <KindChip key={k} k={k} />)}
        {lead.healthFlag && <span className="rounded-md bg-warn/10 px-1.5 py-0.5 text-micro font-semibold text-warn-text" data-health-flag>{tl("inbox.lead.health")}</span>}
      </div>
      {!editing && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="flex min-w-0 items-center gap-2 text-small">
            {lead.owner && <Avatar name={lead.owner.name} size={24} />}
            <span className="min-w-0"><span className="text-muted">{tl("inbox.lead.owner")}</span> <span className="font-semibold">{lead.owner?.name ?? tl("inbox.lead.noOwner")}</span>
              {lead.ownerReason && <span className="block truncate text-micro text-muted">{lead.ownerReason}</span>}</span>
          </span>
          {pending && (
            <span className="ml-auto flex flex-wrap gap-1.5">
              <button disabled={busy || !lead.serviceKey} onClick={() => void post({ action: "accept" }, tl("inbox.lead.accepted"))} className="btn-primary min-h-[40px] px-3 text-small">{tl("inbox.lead.accept")}</button>
              <button disabled={busy} onClick={() => setEditing(true)} className="btn-ghost min-h-[40px] px-3 text-small">{tl("inbox.lead.change")}</button>
              <button disabled={busy} onClick={() => void post({ action: "not_lead" }, tl("inbox.lead.closedToast"))} className={clsx("min-h-[40px] px-3 text-small", doubt ? "btn-primary" : "btn-ghost")}>{tl("inbox.lead.notLead")}</button>
            </span>
          )}
          {!pending && <button disabled={busy} onClick={() => setEditing(true)} className="btn-quiet ml-auto min-h-[40px] px-2 text-small">{tl("inbox.lead.change")}</button>}
        </div>
      )}
      {editing && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={tl("inbox.lead.service")}>
            {services.map((s) => <button key={s.key} type="button" role="radio" aria-checked={svc === s.key} onClick={() => setSvc(s.key)}
              className={clsx("min-h-[36px] rounded-full border px-3 text-small font-semibold", svc === s.key ? "border-ink bg-ink text-white" : "border-line text-ink hover:bg-stone")}>{s.name}</button>)}
          </div>
          {withKinds && <div className="flex flex-wrap gap-1.5" aria-label={tl("inbox.lead.kinds")}>{KINDS.map((k) => <KindChip key={k} k={k} on={kinds.includes(k)} onClick={() => setKinds((c) => c.includes(k) ? c.filter((x) => x !== k) : [...c, k])} />)}</div>}
          <label className="block text-small"><span className="mb-1 block text-muted">{tl("inbox.lead.owner")}</span>
            <select value={owner} onChange={(e) => setOwner(e.target.value)} className="input min-h-[40px] w-full">
              <option value="">{tl("inbox.lead.noOwner")}</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.onShift ? (p.shiftEnd ? tl("inbox.person.onShiftUntil", { time: p.shiftEnd }) : tl("inbox.person.onShift")) : tl("inbox.person.offShift")} · {tl("inbox.person.openDeals", { n: p.openDeals })}</option>)}
            </select>
          </label>
          <div className="flex gap-1.5">
            <button disabled={busy || !svc} onClick={() => void post({ action: "change", serviceKey: svc, productKinds: withKinds ? kinds : [], ownerId: owner || null }, tl("inbox.lead.accepted"))} className="btn-primary min-h-[40px] px-3 text-small">{tl("inbox.lead.saveAccept")}</button>
            <button disabled={busy} onClick={() => setEditing(false)} className="btn-ghost min-h-[40px] px-3 text-small">{tl("inbox.common.cancel")}</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** «Передать другому»: люди бизнеса, сначала на смене. Новому ответственному — уведомление. */
export function HandOver({ conversationId, people, currentId }: { conversationId: string; people: Person[]; currentId: string | null }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const give = (p: Person) => run(async () => {
    try { await request(`/api/inbox/${conversationId}/assign`, { method: "POST", body: { userId: p.id } }); toast.ok(tl("inbox.handover.done", { name: p.name })); router.refresh(); }
    catch (e) { toast.error(e, tl("inbox.handover.failed")); }
  });
  return (
    <details className="relative">
      <summary className="btn-ghost flex min-h-[40px] cursor-pointer list-none items-center gap-1 px-3 text-small">{tl("inbox.handover.button")}</summary>
      <div className="absolute right-0 z-30 mt-1 w-72 rounded-xl border border-line bg-white py-1 shadow-pop">
        {people.length === 0 && <p className="px-3 py-2 text-small text-muted">{tl("inbox.handover.nobody")}</p>}
        {people.map((p) => (
          <button key={p.id} type="button" disabled={busy || p.id === currentId} onClick={() => void give(p)}
            className={clsx("flex min-h-[48px] w-full items-center gap-2.5 px-3 text-left text-sm hover:bg-stone disabled:opacity-60")}>
            <Avatar name={p.name} size={28} /><PersonLine p={p} />{p.id === currentId && <Icon name="check" className="ml-auto h-4 w-4 text-ok-text" />}
          </button>
        ))}
      </div>
    </details>
  );
}

/** «Сделать смету из переписки»: черновик в калькуляторе (тексты и фото клиента), открывается сразу. */
export function EstimateFromChat({ conversationId, compact }: { conversationId: string; compact?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const make = () => run(async () => {
    try {
      const r = await request<{ href: string; positions: number; photos: number }>(`/api/inbox/${conversationId}/estimate`, { method: "POST" });
      toast.ok(tl("inbox.estimate.done", { positions: r.positions, photos: r.photos }));
      router.push(r.href);
    } catch (e) { toast.error(e, tl("inbox.estimate.failed")); }
  });
  return (
    <button disabled={busy} onClick={() => void make()} className={clsx("btn-ghost min-h-[40px] px-3 text-small", compact && "max-sm:px-2")} data-estimate-from-chat>
      <Icon name="order" className="h-4 w-4" /><span className={clsx(compact && "max-sm:sr-only")}>{busy ? tl("inbox.estimate.busy") : tl("inbox.estimate.button")}</span>
    </button>
  );
}
