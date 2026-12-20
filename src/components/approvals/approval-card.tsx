"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { BizChip } from "@/components/ui";
import { rigaLocalToIso } from "@/components/ui/datetime";
import type { ApprovalView } from "@/lib/approvals/views";
import { useStepUp } from "@/components/security/step-up";
import { decisionNeeds2fa as kindNeeds2fa } from "@/lib/auth/danger";
import { Drop, MenuItem } from "./menu";
import { RISK_BAR, RISK_TEXT, RISK_WORD, eur, fmtWhen, leftLabel, resultLine } from "./format";
import { t } from "@/i18n";
import { ConfirmDialog } from "@/components/ui/confirm";

export type CardProps = {
  a: ApprovalView;
  /** Called after any action that changed the approval (the page refreshes / the next card shows). */
  onDone: (what: "approved" | "rejected" | "snoozed" | "handed" | "redone" | "cancelled" | "retried") => void;
  /** Big buttons for «Разобрать по одной». */
  big?: boolean;
  owner?: boolean;
  /** The caller draws its own action bar («Разобрать по одной»). */
  hideActions?: boolean;
};

type Cand = { id: string; name: string };

/**
 * ApprovalCard (SPEC §2.4, debate-design Р3.4): what will happen → checks → why → risk, term, reversibility → actions.
 * A 3 px bar on the left carries the risk; the business is a chip (never a second bar).
 */
export function ApprovalCard({ a, onDone, big, owner, hideActions }: CardProps) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const { guard, dialog: stepUpDialog } = useStepUp();
  const [rejecting, setRejecting] = useState(false);
  // round 7: deleting data cannot be undone — a light button and a confirmation that says so, never one dark click
  const destructive = a.kind.startsWith("data.");
  const [sureOpen, setSureOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [when, setWhen] = useState<string>(String((a.payload as { when?: string }).when ?? "slot"));
  const NETS = [["instagram", "Instagram"], ["facebook", "Facebook"], ["threads", "Threads"]] as const;
  const [nets, setNets] = useState<string[]>(() => { const c = (a.payload as { channels?: unknown }).channels; return Array.isArray(c) && c.length ? c.map(String) : ["instagram"]; });
  const [cands, setCands] = useState<Cand[] | null>(null);
  const [custom, setCustom] = useState("");
  const [full, setFull] = useState(false);
  const pending = a.status === "pending";
  const text = typeof a.preview.text === "string" ? a.preview.text : "";
  const rows = (Array.isArray(a.preview.rows) ? a.preview.rows : []) as [string, string][];
  const imageKey = typeof a.preview.imageKey === "string" ? a.preview.imageKey : null;
  const left = pending ? leftLabel(a.expiresAt) : null;
  const anyBad = a.checks.some((c) => !c.ok);
  const isPost = a.kind === "post.publish";
  /** The real planned time of the post (payload.when: an ISO time, «now», or «slot» = the next free slot, taken when it is approved). */
  const whenIsoOf = (w: string) => (w !== "now" && w !== "slot" && !Number.isNaN(Date.parse(w)) ? w : null);
  const whenText = (w: string) => { const iso = whenIsoOf(w); return iso ? fmtWhen(iso) : w === "now" ? t("decisions.approvalCard.srazuPosleOdobreniya") : t("decisions.approvalCard.vBlizhayshieSvobodnoeVremya"); };
  const whenLine = (w: string) => { const iso = whenIsoOf(w); return iso ? t("decisions.approvalCard.vyydetKogda", { when: fmtWhen(iso) }) : w === "now" ? t("decisions.approvalCard.vyydetSrazu") : t("decisions.approvalCard.vyydetVBlizhayshee"); };
  const plannedIso = whenIsoOf(String((a.payload as { when?: string }).when ?? ""));

  const call = (action: string, body: unknown, done: Parameters<CardProps["onDone"]>[0], fail: string) => run(async () => {
    try {
      const r = await api<{ message?: string; ok?: boolean }>(`/api/approvals/${a.id}/${action}`, { method: "POST", body });
      if (r.ok === false) toast.error(new Error(r.message ?? fail), fail); else toast.ok(r.message ?? t("decisions.common.gotovo"));
      onDone(done);
    } catch (e) { toast.error(e, fail); }
  });
  /** Deleting client data (5E): the owner confirms with a code; the 403 {stepUp} answer opens the code dialog and retries. */
  const approveGuarded = () => run(async () => {
    const edited = a.editable.includes("when") ? { when, ...(a.editable.includes("channels") ? { channels: nets } : {}) } : undefined;
    const post = async () => {
      const res = await fetch(`/api/approvals/${a.id}/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "approve", ...(edited ? { editedPayload: edited } : {}) }) });
      return { res, j: (await res.json().catch(() => ({}))) as { message?: string; error?: string; ok?: boolean; stepUp?: boolean; twoFactorRequired?: boolean } };
    };
    try {
      const r = await guard(post, (x) => x.res.status === 403 && x.j.stepUp === true);
      if (!r.res.ok || r.j.ok === false) { toast.error(new Error(r.j.error ?? r.j.message ?? t("decisions.common.neUdalosUtverdit")), t("decisions.common.neUdalosUtverdit")); return; }
      toast.ok(r.j.message ?? t("decisions.common.gotovo"));
      onDone("approved");
    } catch (e) { toast.error(e, t("decisions.common.neUdalosUtverdit")); }
  });
  // Marketing money actions (ads.* / mkt.*): step-up on the site.
  const approve = a.kind.startsWith("data.") || kindNeeds2fa(a.kind) || a.kind === "month.close" ? approveGuarded : () => call("decide", { decision: "approve", editedPayload: a.editable.includes("when") ? { when, ...(a.editable.includes("channels") ? { channels: nets } : {}) } : undefined }, "approved", t("decisions.common.neUdalosUtverdit"));
  const reject = () => call("decide", { decision: "reject", reason: reason.trim() || undefined }, "rejected", t("common.common.neUdalosOtklonit"));

  useEffect(() => { setRejecting(false); setReason(""); }, [a.id]);
  const loadCands = async () => { if (cands) return; try { setCands((await api<{ items: Cand[] }>(`/api/approvals/${a.id}/candidates`, { method: "POST", body: {} })).items); } catch { setCands([]); } };

  return (
    <>
    {stepUpDialog}
    <ConfirmDialog open={sureOpen} onClose={() => setSureOpen(false)} danger focusCancel busy={busy} title={`${a.primary}?`}
      description={<>{a.summary || a.title} <b>{t("decisions.common.vernutNelzya")}</b></>} confirmLabel={a.primary} cancelLabel={t("common.common.otmena")}
      onConfirm={() => { setSureOpen(false); approve(); }} />
    <article className={clsx("relative rounded-xl border border-line bg-white py-4 pl-5 pr-4", "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:rounded-l-xl", RISK_BAR[a.risk])} aria-label={a.title}>
      <header className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <span className="chip bg-stone-2 text-ink-2">{a.kindLabel}</span>
        {a.business && <BizChip biz={a.business} />}
        {left && <span className={clsx("ml-auto text-sm", left === t("decisions.format.srokVyshel") ? "text-bad-text" : "text-muted")} suppressHydrationWarning>⏱ {left}</span>}
      </header>
      <h3 className="mt-2 text-body font-semibold leading-snug">{a.title}</h3>
      {a.requestedByName && <p className="text-sm text-muted">{t("decisions.approvalCard.zaprosilA", { requestedByName: a.requestedByName })}</p>}

      {a.stale && pending && (
        <div role="alert" className="mt-3 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
          <b>{t("decisions.approvalCard.ustarel")}</b>{t("decisions.approvalCard.obektIzmenilsyaPosleZaprosa")}
          <button type="button" className="btn-ghost ml-2 min-h-[44px]" disabled={busy} onClick={() => call("redo", {}, "redone", t("common.common.neUdalosPeredelat"))}>{t("decisions.approvalCard.peredelat")}</button>
        </div>
      )}

      {isPost ? (
        <section className="mt-3" aria-label={t("decisions.approvalCard.predprosmotrPosta")}>
          <div className="flex gap-3">
            {imageKey && <img src={`/api/files/${imageKey}`} alt="" className="h-24 w-24 shrink-0 rounded-lg border border-line object-cover" />}
            {text && <p className={clsx("min-w-0 flex-1 whitespace-pre-wrap text-sm", !full && "line-clamp-4")}>{text}</p>}
          </div>
          {text.length > 160 && <button type="button" className="mt-1 text-xs font-semibold text-primary" aria-expanded={full} onClick={() => setFull((v) => !v)}>{full ? t("decisions.approvalCard.svernut") : t("decisions.approvalCard.pokazatCelikom")}</button>}
          {pending && <p className="mt-2 text-sm font-medium" data-testid="post-when">{whenLine(when)}</p>}
        {pending && a.editable.includes("channels") && (
          <fieldset className="mt-3"><legend className="text-sm font-semibold">{t("decisions.approvalCard.kudaPublikovat")}</legend>
            <div className="mt-1 flex flex-wrap gap-2">{NETS.map(([k, l]) => (
              <label key={k} className={clsx("chip min-h-[44px] cursor-pointer gap-2", nets.includes(k) ? "bg-primary text-white" : "bg-stone-2 text-ink-2")}>
                <input type="checkbox" className="sr-only" checked={nets.includes(k)} onChange={() => setNets((v) => v.includes(k) ? (v.length > 1 ? v.filter((x) => x !== k) : v) : [...v, k])} />{l}</label>))}</div>
            <p className="mt-1 text-xs text-muted">{t("decisions.approvalCard.bezPodklyuchennogoAkkauntaPost")}</p></fieldset>
        )}
        </section>
      ) : (
        <section className="mt-3" aria-label={t("decisions.approvalCard.chtoProizoydet")}>
          <h4 className="text-label font-semibold text-muted">{t("decisions.approvalCard.chtoProizoydet")}</h4>
          <p className="mt-1 text-body">{a.summary || a.title}</p>
            {imageKey && <img src={`/api/files/${imageKey}`} alt="" className="mt-2 max-h-56 rounded-lg border border-line object-cover" />}
            {text && (
              <div className="mt-2 rounded-lg bg-stone px-3 py-2 text-sm">
                <p className={clsx("whitespace-pre-wrap", !full && "line-clamp-3")}>{text}</p>
                {text.length > 160 && <button type="button" className="mt-1 text-xs font-semibold text-primary" aria-expanded={full} onClick={() => setFull((v) => !v)}>{full ? t("decisions.approvalCard.svernut") : t("decisions.approvalCard.pokazatCelikom")}</button>}
              </div>
            )}
            {rows.length > 0 && (
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm">
                {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words font-medium">{v}</dd></div>)}
              </dl>
            )}
            {pending && a.editable.includes("channels") && (
              <fieldset className="mt-3"><legend className="text-sm font-semibold">{t("decisions.approvalCard.kudaPublikovat")}</legend>
                <div className="mt-1 flex flex-wrap gap-2">{NETS.map(([k, l]) => (
                  <label key={k} className={clsx("chip min-h-[44px] cursor-pointer gap-2", nets.includes(k) ? "bg-primary text-white" : "bg-stone-2 text-ink-2")}>
                    <input type="checkbox" className="sr-only" checked={nets.includes(k)} onChange={() => setNets((v) => v.includes(k) ? (v.length > 1 ? v.filter((x) => x !== k) : v) : [...v, k])} />{l}</label>))}</div>
                <p className="mt-1 text-xs text-muted">{t("decisions.approvalCard.bezPodklyuchennogoAkkauntaPost")}</p></fieldset>
            )}
            {a.amountCents != null && <p className="mt-1 text-sm">{t("decisions.approvalCard.summa")}<b className="num">{eur(a.amountCents)}</b></p>}
        </section>
      )}

      {pending && a.checks.some((c) => !c.ok) && (
        <ul className="mt-3 space-y-0.5 text-sm" aria-label={t("common.common.chtoProvereno")}>
          {a.checks.filter((c) => !c.ok).map((c, i) => <li key={i} className="flex gap-2 font-medium text-bad-text"><span aria-hidden>✘</span><span className="sr-only">{t("decisions.approvalCard.neProydena")}</span>{c.label}</li>)}
        </ul>
      )}

      <details className="group mt-3 text-sm">
        <summary className="flex min-h-[44px] cursor-pointer items-center font-semibold text-muted">{t("decisions.decisionCard.podrobnee")}</summary>
        <div className="pb-1">
          {isPost && <section>
            <p>{a.summary || a.title}</p>
            {rows.length > 0 && (
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-sm">
                {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words font-medium">{v}</dd></div>)}
              </dl>
            )}
          </section>}
      {a.checks.length > 0 && (
        <section className="mt-3" aria-label={t("common.common.chtoProvereno")}>
          <h4 className="text-label font-semibold text-muted">{t("common.common.chtoProvereno")}</h4>
          <ul className="mt-1 space-y-0.5 text-sm">
            {a.checks.map((c, i) => <li key={i} className={clsx("flex gap-2", !c.ok && "font-medium text-bad-text")}><span aria-hidden>{c.ok ? "✔" : "✘"}</span><span className="sr-only">{c.ok ? t("decisions.approvalCard.proydena") : t("decisions.approvalCard.neProydena")}</span>{c.label}</li>)}
          </ul>
        </section>
      )}

      {a.why && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold text-ai">{t("decisions.approvalCard.pochemuTakPredlagaet")}</summary>
          <p className="mt-1 rounded-lg bg-ai-soft px-3 py-2">{a.why}</p>
        </details>
      )}

      <p className="mt-3 text-sm">
        <span className="text-muted">{t("decisions.approvalCard.risk")}</span><b className={RISK_TEXT[a.risk]}>{RISK_WORD[a.risk]}</b>
        <span className="text-muted"> · {a.reversible ? t("decisions.approvalCard.mozhnoOtmenitDoVyhoda") : t("decisions.approvalCard.neobratimoPosleVypolneniya")}{a.expiresAt && pending ? t("decisions.approvalCard.do", { expiresAt: fmtWhen(a.expiresAt) }) : ""}</span>
      </p>
        </div>
      </details>

      {pending && a.editable.includes("when") && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <span className="text-muted">{t("decisions.approvalCard.kogdaVyydet")}</span>
          <select className="input w-auto" value={when} onChange={(e) => setWhen(e.target.value)}>
            {plannedIso && <option value={plannedIso}>{fmtWhen(plannedIso)}</option>}<option value="slot">{t("decisions.approvalCard.vBlizhayshiySlot")}</option><option value="now">{t("decisions.approvalCard.srazu")}</option>
          </select>
        </label>
      )}

      {!pending && (
        <div className="mt-3 rounded-lg bg-stone px-3 py-2 text-sm" role="status">
          <p className="font-medium">{resultLine(a)}</p>
          {a.comment && <p className="text-muted">{t("decisions.approvalCard.kommentariy", { comment: a.comment })}</p>}
          {a.status === "approved" && a.undoUntil && !a.executedAt && (isPost
            ? <p className="font-medium" data-testid="post-approved">{t("decisions.approvalCard.odobrenoVyydet", { when: whenText(String((a.payload as { when?: string }).when ?? "slot")) })}</p>
            : <p className="text-muted">{t("decisions.approvalCard.vypolnitsyaPoslePokaMozhno", { undoUntil: fmtWhen(a.undoUntil) })}</p>)}
          {a.execError && (
            <p className="mt-1 text-bad-text">{t("decisions.approvalCard.neVypolneno", { execError: a.execError })}
              {owner && <button type="button" className="btn-ghost ml-2 min-h-[44px]" disabled={busy} onClick={() => call("retry", {}, "retried", t("decisions.approvalCard.neUdalosPovtorit"))}>{t("common.common.povtorit")}</button>}
            </p>
          )}
        </div>
      )}

      {pending && !hideActions && (
        a.mine && !a.canDecide ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted">{t("decisions.approvalCard.etoVashZaprosEgo")}</p>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => call("cancel", {}, "cancelled", t("decisions.approvalCard.neUdalosOtozvat"))}>{t("decisions.approvalCard.otozvatZapros")}</button>
          </div>
        ) : !a.canDecide && !a.stale ? (
          <p className="mt-4 text-sm text-muted">{t("decisions.approvalCard.uVasNetPrava")}</p>
        ) : (
          <>
            {rejecting && (
              <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); reject(); }}>
                <label className="label" htmlFor={`rej-${a.id}`}>{t("decisions.approvalCard.prichinaOtkazaUviditAvtor")}</label>
                <textarea id={`rej-${a.id}`} autoFocus rows={2} className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("decisions.approvalCard.naprimerCenaNeSoglasovana")} />
                <div className="flex gap-2"><button className="btn-danger min-h-[44px]" disabled={busy}>{t("decisions.common.otklonit")}</button><button type="button" className="btn-quiet min-h-[44px]" onClick={() => setRejecting(false)}>{t("common.common.nazad")}</button></div>
              </form>
            )}
            {!rejecting && (
              <div className={clsx("mt-4 flex flex-wrap items-center gap-2", big && "flex-col items-stretch")}>
                {a.canDecide && <button type="button" className={clsx(destructive ? "btn-ghost text-bad-text" : "btn-primary", big ? "min-h-[56px] text-base" : "min-h-[44px]")} disabled={busy || a.stale} onClick={destructive ? () => setSureOpen(true) : approve} data-testid={destructive ? "approve-destructive" : undefined}>{anyBad ? t("decisions.approvalCard.vseRavno", { primary: a.primary }) : isPost ? t("decisions.approvalCard.odobritIZaplanirovat") : a.primary}</button>}
                {a.entity && <Link href={a.entity.href} className={clsx("btn-ghost", big ? "min-h-[56px] text-base" : "min-h-[44px]")}>{t("decisions.approvalCard.otkrytIPravit")}</Link>}
                <button type="button" className={clsx("btn-quiet", big ? "min-h-[52px]" : "min-h-[44px]")} disabled={busy} onClick={() => setRejecting(true)}>{t("decisions.common.otklonit")}</button>
                <Drop label={t("decisions.approvalCard.napomnitPozzhe")} big={big}>{(close) => (
                  <>
                    <MenuItem onClick={() => { close(); call("snooze", { preset: "tomorrow" }, "snoozed", t("common.common.neUdalosOtlozhit")); }}>{t("decisions.common.doZavtra")}</MenuItem>
                    <MenuItem onClick={() => { close(); call("snooze", { preset: "monday" }, "snoozed", t("common.common.neUdalosOtlozhit")); }}>{t("decisions.common.doPonedelnika")}</MenuItem>
                    <div className="space-y-1 px-3 py-2"><label className="text-xs text-muted" htmlFor={`sn-${a.id}`}>{t("decisions.approvalCard.vybratDatu")}</label>
                      <input id={`sn-${a.id}`} type="datetime-local" className="input" value={custom} onChange={(e) => setCustom(e.target.value)} />
                      <button type="button" className="btn-ghost min-h-[44px] w-full" disabled={!custom} onClick={() => { const iso = rigaLocalToIso(custom); close(); if (iso) call("snooze", { until: iso }, "snoozed", t("common.common.neUdalosOtlozhit")); }}>{t("decisions.approvalCard.otlozhitDoDaty")}</button></div>
                  </>
                )}</Drop>
                <Drop label={t("decisions.approvalCard.peredat")} big={big} onOpen={loadCands}>{(close) => (
                    cands === null ? <p className="px-3 py-2 text-sm text-muted">{t("decisions.approvalCard.zagruzka")}</p>
                      : cands.length === 0 ? <p className="max-w-[240px] px-3 py-2 text-sm text-muted">{t("decisions.approvalCard.bolsheNekomuNuzhenSotrudnik")}</p>
                        : cands.map((c) => <MenuItem key={c.id} onClick={() => { close(); call("handover", { userId: c.id }, "handed", t("common.common.neUdalosPeredat")); }}>{c.name}</MenuItem>)
                  )}</Drop>
              </div>
            )}
          </>
        )
      )}
    </article>
    </>
  );
}
