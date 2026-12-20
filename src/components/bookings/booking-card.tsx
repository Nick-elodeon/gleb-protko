"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon, Pill } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { telHref } from "@/components/ui/contact-link";
import { api, errorMessage, ApiError } from "@/lib/api-client";
import { fmtMoney, parseMoney } from "@/lib/money";
import { HealthBadgePill } from "@/components/consent/health-badge";
import type { BookingCardData } from "./types";
import { ALTEGIO_APP_URL } from "@/lib/team/altegio";
import { t } from "@/i18n";

export const hm = (iso: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
export const PAY_LABEL = { get onsite() { return t("bookings.card.payOnsite"); }, get paid() { return t("bookings.card.payPaid"); }, get pass() { return t("bookings.card.payPass"); } } as const;

type Res = { ok?: boolean; notes?: string[] };
const ACK_ALL = ["capacity", "hours", "past", "unconfirmed_hours"];

/**
 * Действия над записью (пришёл / не пришёл / перенести / отменить / вернуть). Общие для карточки дня и Sheet записи.
 * Перенос и «пришёл с оплатой» — встроенные панели (`panels`), без окон; анкета и отмена — окна (`dialogs`).
 */
export function useBookingActions(b: BookingCardData) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [dlg, setDlg] = useState<null | "attend" | "cancel" | "health">(null);
  const [moving, setMoving] = useState(false);
  const [pending, setPending] = useState<{ body: Record<string, unknown>; okText: string } | null>(null);
  const [amount, setAmount] = useState(b.expectCents ? String(b.expectCents / 100).replace(".", ",") : "");
  const [method, setMethod] = useState<"cash" | "card" | "transfer">("cash");
  const [reason, setReason] = useState("");
  const [when, setWhen] = useState<string | null>(b.startsAt);
  const [err, setErr] = useState<string | null>(null);
  const [force, setForce] = useState(false);

  const manual = b.origin === "manual";
  const done = b.status !== "booked";
  const canMove = manual && b.status !== "attended";
  const who = b.name ?? t("bookings.card.client");

  async function run(body: Record<string, unknown>, okText: string, undo = false) {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<Res>(`/api/bookings/${b.id}`, { method: "POST", body });
      const text = [okText, ...(r.notes ?? [])].join(". ");
      if (undo) toast.show({ text, tone: "info", action: { label: t("bookings.card.undo"), onClick: async () => { try { await api(`/api/bookings/${b.id}`, { method: "POST", body: { action: "restore" } }); toast.ok(t("bookings.card.restored")); router.refresh(); } catch (x) { toast.error(x); } } } });
      else toast.ok(text);
      setDlg(null); setMoving(false); setForce(false);
      router.refresh();
    } catch (e) {
      const msg = errorMessage(e);
      // Red questionnaire: not an error to show in a toast, a question to answer in a dialog (the text has no health details).
      if (e instanceof ApiError && e.code === "health_blocked") { setPending({ body, okText }); setDlg("health"); setErr(msg); return; }
      if (body.action === "reschedule" && (e as { status?: number }).status === 409) setForce(true);
      setErr(msg);
    } finally { setBusy(false); }
  }

  function attend() {
    setMoving(false);
    if (b.payMode === "onsite" && b.paidCents === 0) { setErr(null); setDlg("attend"); return; }
    void run({ action: "attend" }, t("bookings.card.okAttended"));
  }
  function attendPaid(withPayment: boolean) {
    const cents = parseMoney(amount);
    if (withPayment && (cents === null || cents <= 0)) { setErr(t("bookings.card.amountError")); return; }
    void run(withPayment ? { action: "attend", amountCents: cents, method } : { action: "attend" }, withPayment ? t("bookings.card.okAttendedPaid") : t("bookings.card.okAttendedNoPay"));
  }
  function startMove() { setDlg(null); setErr(null); setForce(false); setWhen(b.startsAt); setMoving(true); }
  /** Enter / уход из поля: сохраняем только изменённое время и только без подтверждения конфликтов; «Перенести всё равно» — отдельная кнопка. */
  function saveMove(acknowledge = false) {
    if (busy) return;
    if (!when || when === new Date(b.startsAt).toISOString() || Date.parse(when) === Date.parse(b.startsAt)) { setMoving(false); return; }
    void run({ action: "reschedule", startsAt: when, acknowledge: acknowledge ? ACK_ALL : [] }, t("bookings.card.okMoved"));
  }

  const panels = (
    <>
      {moving && (
        <div className="mt-3 rounded-lg border border-line bg-white p-3" data-testid="move-inline"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); saveMove(); } else if (e.key === "Escape") { e.stopPropagation(); setMoving(false); } }}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) saveMove(); }}>
          <DateTimeField label={t("bookings.card.moveLabel")} value={when} hint={false} onChange={(v) => { setWhen(v); setForce(false); setErr(null); }} />
          <p className="mt-1 text-small text-muted">{t("bookings.card.moveHint")}</p>
          {err && <p role="alert" className="mt-2 text-sm font-semibold text-bad-text">{err}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {force && <button type="button" className="btn-primary min-h-[44px]" disabled={busy || !when} onClick={() => saveMove(true)}>{t("bookings.card.moveForce")}</button>}
            <button type="button" className="btn-quiet min-h-[44px]" onClick={() => setMoving(false)}>{t("common.common.otmena")}</button>
          </div>
        </div>
      )}
      {dlg === "attend" && (
        <div className="mt-3 rounded-lg border border-line bg-white p-3" data-testid="attend-inline">
          <p className="text-sm font-semibold text-ink">{t("bookings.card.attendTitle")}</p>
          <p className="mt-0.5 text-sm text-muted">{b.expectCents > 0 ? t("bookings.card.attendWithPrice") : t("bookings.card.attendNoPrice")}</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor={`a-${b.id}`}>{t("bookings.card.amount")}</label><input id={`a-${b.id}`} inputMode="decimal" className="input num" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></div>
            <div><label className="label" htmlFor={`m-${b.id}`}>{t("bookings.card.method")}</label>
              <select id={`m-${b.id}`} className="input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}><option value="cash">{t("bookings.card.cash")}</option><option value="card">{t("bookings.card.card")}</option><option value="transfer">{t("bookings.card.transfer")}</option></select></div>
          </div>
          {err && <p role="alert" className="mt-2 text-sm font-semibold text-bad-text">{err}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={() => attendPaid(true)}>{t("bookings.card.attendPaid")}</button>
            <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => attendPaid(false)}>{t("bookings.card.attendNoPay")}</button>
            <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => { setDlg(null); setErr(null); }}>{t("common.common.otmena")}</button>
          </div>
        </div>
      )}
    </>
  );

  const dialogs = (
    <>
      <Dialog open={dlg === "health"} onClose={() => setDlg(null)} title={t("bookings.card.healthTitle")} description={err ?? t("bookings.card.healthDesc")}
        footer={<>
          <button type="button" className="btn-ghost" onClick={() => setDlg(null)}>{t("bookings.card.healthSkip")}</button>
          {b.contactId && <Link href={`/crm/contacts/${b.contactId}`} className="btn-ghost">{t("bookings.card.clientCard")}</Link>}
          <button type="button" className="btn-danger" disabled={busy || !pending} onClick={() => pending && void run({ ...pending.body, confirmHealth: true }, pending.okText)}>{t("bookings.card.healthConfirm")}</button>
        </>}>
        <div className="space-y-1 text-sm text-muted">
          <p>{t("bookings.card.healthNote1")}</p>
          <p>{t("bookings.card.healthNote2")}</p>
          <p>{t("bookings.card.healthNote3")}</p>
        </div>
      </Dialog>

      <Dialog open={dlg === "cancel"} onClose={() => setDlg(null)} title={t("bookings.card.cancelTitle")} description={t("bookings.card.cancelDesc", { who, service: b.serviceTitle, time: hm(b.startsAt) })}
        footer={<><button type="button" className="btn-ghost" onClick={() => setDlg(null)}>{t("bookings.card.cancelKeep")}</button><button type="button" className="btn-danger" disabled={busy} onClick={() => void run({ action: "cancel", reason }, t("bookings.card.okCancelled"))}>{t("bookings.card.cancelDo")}</button></>}>
        <label className="label" htmlFor={`r-${b.id}`}>{t("bookings.card.reasonLabel")}</label>
        <textarea id={`r-${b.id}`} rows={2} maxLength={300} className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("bookings.card.reasonPlaceholder")} data-autofocus />
        {err && <p role="alert" className="mt-3 text-sm font-semibold text-bad-text">{err}</p>}
      </Dialog>
    </>
  );
  return { busy, manual, done, canMove, run, attend, startMove, setDlg, setErr, panels, dialogs };
}

export function BookingCard({ b, policyPrepay, showResource }: { b: BookingCardData; policyPrepay: boolean; showResource?: string }) {
  const { busy, manual, done, canMove, run, attend, startMove, setDlg, setErr, panels, dialogs } = useBookingActions(b);
  // Визит уже прошёл, а статус «Записан» остался: подсвечиваем, чтобы его отметили (иначе он искажает «Последние 7 дней» и число визитов клиента).
  const unmarked = manual && b.status === "booked" && Date.parse(b.endsAt) < Date.now();
  const timeEl = <>{hm(b.startsAt)}<span className="text-xs font-medium text-muted">–{hm(b.endsAt)}</span></>;
  return (
    <div className={clsx("rounded-xl border p-3 rail rail-polar", b.status === "cancelled" ? "border-dashed border-line bg-white text-muted" : unmarked ? "border-warn/50 bg-warn/[0.06]" : "border-polar/20 bg-polar-soft/50")} data-testid="booking-card" data-unmarked={unmarked || undefined}>
      <div className="flex items-start gap-2">
        {canMove
          ? <button type="button" disabled={busy} onClick={startMove} aria-label={t("bookings.card.editTime", { time: hm(b.startsAt) })} title={t("bookings.card.editTimeTip")} className="num min-h-[44px] shrink-0 rounded text-left text-body font-bold leading-6 hover:text-primary sm:min-h-0">{timeEl}</button>
          : <span className="num shrink-0 text-body font-bold leading-6">{timeEl}</span>}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {b.contactId ? <Link href={`/crm/contacts/${b.contactId}`} className={clsx("truncate text-body font-semibold hover:underline", b.status === "cancelled" && "line-through")}>{b.name || t("bookings.card.noName")}</Link> : <span className="text-body font-semibold">{t("bookings.card.noClient")}</span>}
            {b.phone && (telHref(b.phone) ? <a href={telHref(b.phone)!} className="num inline-flex min-h-[44px] items-center text-sm font-medium text-primary hover:underline sm:min-h-0 sm:text-xs">{b.phone}</a> : <span className="num text-xs text-muted" title={t("bookings.card.phoneTip")}>{b.phone}</span>)}
          </div>
          <div className="mt-0.5 text-xs text-muted"><Link href={`?booking=${encodeURIComponent(b.id)}`} scroll={false} aria-label={t("bookings.card.openBooking", { time: hm(b.startsAt) })} className="hover:text-primary hover:underline">{b.serviceTitle}</Link>{showResource ? ` · ${showResource}` : ""}{b.guests > 1 ? ` · ${t("bookings.card.guests", { n: b.guests })}` : ""}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {b.status === "attended" && <Pill tone="ok">{t("bookings.card.stAttended")}</Pill>}
            {b.status === "no_show" && <Pill tone="bad">{t("bookings.card.stNoShow")}</Pill>}
            {b.status === "cancelled" && <Pill>{t("bookings.card.stCancelled")}</Pill>}
            {b.status === "booked" && (unmarked ? <Pill tone="warn">{t("bookings.card.unmarked")}</Pill> : <Pill tone="neutral">{t("bookings.card.stBooked")}</Pill>)}
            {b.isFirstVisit && <Pill tone="neutral">{t("bookings.card.firstVisit")}</Pill>}
            {b.health && b.status !== "cancelled" && <HealthBadgePill badge={b.health} expired={b.healthExpired} needed={b.status === "booked"} />}
            {policyPrepay && b.priorNoShows > 0 && b.status === "booked" && <Pill tone="warn">{t("bookings.card.prepayNoShows", { n: b.priorNoShows })}</Pill>}
            {b.payMode && <Pill tone={b.payMode === "paid" || b.paidCents > 0 ? "ok" : "neutral"}>{b.paidCents > 0 ? t("bookings.card.paidSum", { sum: fmtMoney(b.paidCents) }) : PAY_LABEL[b.payMode]}</Pill>}
            {b.hasPass && <Pill tone={b.passLeft === 0 ? "warn" : "neutral"}>{b.passLeft === null ? t("bookings.card.payPass") : t("bookings.card.passLeft", { n: b.passLeft })}</Pill>}
            {b.origin === "altegio" && <a href={ALTEGIO_APP_URL} target="_blank" rel="noreferrer" title={t("team.altegio.pillTip")} className="inline-flex min-h-[44px] items-center sm:min-h-0"><Pill>{t("team.altegio.pill")}</Pill></a>}
          </div>
          {b.note && <p className="mt-1.5 text-xs text-ink-2">{b.note}</p>}
          {b.cancelReason && <p className="mt-1 text-xs text-muted">{t("bookings.card.cancelReason", { reason: b.cancelReason })}</p>}
        </div>
      </div>

      {manual && !done && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" disabled={busy} onClick={attend} className="btn-primary min-h-[44px] text-body"><Icon name="check" className="h-4 w-4" />{t("bookings.card.stAttended")}</button>
          <button type="button" disabled={busy} onClick={() => void run({ action: "no_show" }, t("bookings.card.okNoShow"), true)} className="btn-ghost min-h-[44px] text-body text-bad-text">{t("bookings.card.stNoShow")}</button>
          <button type="button" disabled={busy} onClick={startMove} className="btn-quiet min-h-[44px]">{t("bookings.card.move")}</button>
          <button type="button" disabled={busy} onClick={() => { setErr(null); setDlg("cancel"); }} className="btn-quiet min-h-[44px]">{t("bookings.card.cancel")}</button>
        </div>
      )}
      {manual && done && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => void run({ action: "restore" }, t("bookings.card.restored"))} className="btn-quiet min-h-[44px] text-xs">{t("bookings.card.restore")}</button>
          {b.status !== "attended" && <button type="button" disabled={busy} onClick={startMove} className="btn-quiet min-h-[44px] text-xs">{t("bookings.card.move")}</button>}
        </div>
      )}

      {panels}
      {dialogs}
    </div>
  );
}
