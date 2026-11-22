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
export const PAY_LABEL = { onsite: "оплата на месте", paid: "оплачено", pass: "абонемент" } as const;

type Res = { ok?: boolean; notes?: string[] };

/** Действия над записью (пришёл / не пришёл / перенести / отменить / вернуть) и их диалоги. Общие для карточки дня и Sheet записи. */
export function useBookingActions(b: BookingCardData) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [dlg, setDlg] = useState<null | "attend" | "cancel" | "move" | "health">(null);
  const [pending, setPending] = useState<{ body: Record<string, unknown>; okText: string } | null>(null);
  const [amount, setAmount] = useState(b.expectCents ? String(b.expectCents / 100).replace(".", ",") : "");
  const [method, setMethod] = useState<"cash" | "card" | "transfer">("cash");
  const [reason, setReason] = useState("");
  const [when, setWhen] = useState<string | null>(b.startsAt);
  const [err, setErr] = useState<string | null>(null);
  const [force, setForce] = useState(false);

  const manual = b.origin === "manual";
  const done = b.status !== "booked";

  async function run(body: Record<string, unknown>, okText: string, undo = false) {
    if (busy) return;
    setBusy(true); setErr(null);
    try {
      const r = await api<Res>(`/api/bookings/${b.id}`, { method: "POST", body });
      const text = [okText, ...(r.notes ?? [])].join(". ");
      if (undo) toast.show({ text, tone: "info", action: { label: "Отменить", onClick: async () => { try { await api(`/api/bookings/${b.id}`, { method: "POST", body: { action: "restore" } }); toast.ok("Статус возвращён: записан"); router.refresh(); } catch (x) { toast.error(x); } } } });
      else toast.ok(text);
      setDlg(null); setForce(false);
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
    if (b.payMode === "onsite" && b.paidCents === 0) { setDlg("attend"); return; }
    void run({ action: "attend" }, "Отмечено: пришёл");
  }
  function attendPaid(withPayment: boolean) {
    const cents = parseMoney(amount);
    if (withPayment && (cents === null || cents <= 0)) { setErr("Введите сумму оплаты, например 25 или 25,50"); return; }
    void run(withPayment ? { action: "attend", amountCents: cents, method } : { action: "attend" }, withPayment ? "Пришёл, оплата записана" : "Отмечено: пришёл, без оплаты");
  }

  const dialogs = (
    <>
      <Dialog open={dlg === "health"} onClose={() => setDlg(null)} title="Анкета гостя: допуск не подтверждён" description={err ?? "По анкете гостя допуск не подтверждён."}
        footer={<>
          <button type="button" className="btn-ghost" onClick={() => setDlg(null)}>Не отмечать</button>
          {b.contactId && <Link href={`/crm/contacts/${b.contactId}`} className="btn-ghost">Карточка клиента</Link>}
          <button type="button" className="btn-danger" disabled={busy || !pending} onClick={() => pending && void run({ ...pending.body, confirmHealth: true }, pending.okText)}>Подтвердить и отметить</button>
        </>}>
        <div className="space-y-1 text-sm text-muted">
          <p>Подтверждение запишется в историю: кто и когда.</p>
          <p>Подтвердить может владелец или менеджер с правом «Здоровье».</p>
          <p>Остальным: попросить владельца в карточке клиента.</p>
        </div>
      </Dialog>

      <Dialog open={dlg === "attend"} onClose={() => setDlg(null)} title="Гость пришёл" description={`${b.name ?? "Клиент"}, ${b.serviceTitle}. ${b.expectCents > 0 ? "Оплата на месте: запишем платёж одним действием." : t("bookings.card.attendNoPrice")}`}
        footer={<>
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => attendPaid(false)}>Пришёл, без оплаты</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => attendPaid(true)}>Пришёл и оплачено</button>
        </>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label" htmlFor={`a-${b.id}`}>Сумма, €</label><input id={`a-${b.id}`} inputMode="decimal" className="input num" value={amount} onChange={(e) => setAmount(e.target.value)} data-autofocus /></div>
          <div><label className="label" htmlFor={`m-${b.id}`}>Способ</label>
            <select id={`m-${b.id}`} className="input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}><option value="cash">Наличные</option><option value="card">Карта</option><option value="transfer">Перевод</option></select></div>
        </div>
        {err && <p role="alert" className="mt-3 text-sm font-semibold text-bad-text">{err}</p>}
      </Dialog>

      <Dialog open={dlg === "cancel"} onClose={() => setDlg(null)} title="Отменить запись?" description={`${b.name ?? "Клиент"}, ${b.serviceTitle}, ${hm(b.startsAt)}. Если запись была с абонемента, сеанс вернётся.`}
        footer={<><button type="button" className="btn-ghost" onClick={() => setDlg(null)}>Не отменять</button><button type="button" className="btn-danger" disabled={busy} onClick={() => void run({ action: "cancel", reason }, "Запись отменена")}>Отменить запись</button></>}>
        <label className="label" htmlFor={`r-${b.id}`}>Причина (по желанию)</label>
        <textarea id={`r-${b.id}`} rows={2} maxLength={300} className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: заболел, перенёс на другую неделю" data-autofocus />
        {err && <p role="alert" className="mt-3 text-sm font-semibold text-bad-text">{err}</p>}
      </Dialog>

      <Dialog open={dlg === "move"} onClose={() => setDlg(null)} title="Перенести запись" description="Новое время по Риге. Перенос попадёт в историю клиента."
        footer={<><button type="button" className="btn-ghost" onClick={() => setDlg(null)}>Закрыть</button>
          <button type="button" className="btn-primary" disabled={busy || !when} onClick={() => void run({ action: "reschedule", startsAt: when, acknowledge: force ? ["capacity", "hours", "past", "unconfirmed_hours"] : [] }, "Запись перенесена")}>{force ? "Перенести всё равно" : "Перенести"}</button></>}>
        <DateTimeField label="Новые дата и время" value={when} onChange={(v) => { setWhen(v); setForce(false); setErr(null); }} />
        {err && <p role="alert" className="mt-3 text-sm font-semibold text-bad-text">{err}</p>}
      </Dialog>
    </>
  );
  return { busy, manual, done, run, attend, setDlg, setErr, dialogs };
}

export function BookingCard({ b, policyPrepay, showResource }: { b: BookingCardData; policyPrepay: boolean; showResource?: string }) {
  const { busy, manual, done, run, attend, setDlg, setErr, dialogs } = useBookingActions(b);
  // Визит уже прошёл, а статус «Записан» остался: подсвечиваем, чтобы его отметили (иначе он искажает «Последние 7 дней» и число визитов клиента).
  const unmarked = manual && b.status === "booked" && Date.parse(b.endsAt) < Date.now();
  return (
    <div className={clsx("rounded-xl border p-3 rail rail-polar", b.status === "cancelled" ? "border-dashed border-line bg-white text-muted" : unmarked ? "border-warn/50 bg-warn/[0.06]" : "border-polar/20 bg-polar-soft/50")} data-testid="booking-card" data-unmarked={unmarked || undefined}>
      <div className="flex items-start gap-2">
        <Link href={`?booking=${encodeURIComponent(b.id)}`} scroll={false} aria-label={`Открыть запись ${hm(b.startsAt)}`} className="num shrink-0 rounded text-body font-bold leading-6 hover:text-primary">{hm(b.startsAt)}<span className="text-xs font-medium text-muted">–{hm(b.endsAt)}</span></Link>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {b.contactId ? <Link href={`/crm/contacts/${b.contactId}`} className={clsx("truncate text-body font-semibold hover:underline", b.status === "cancelled" && "line-through")}>{b.name || "Клиент без имени"}</Link> : <span className="text-body font-semibold">Клиент не указан</span>}
            {b.phone && (telHref(b.phone) ? <a href={telHref(b.phone)!} className="num inline-flex min-h-[44px] items-center text-sm font-medium text-primary hover:underline sm:min-h-0 sm:text-xs">{b.phone}</a> : <span className="num text-xs text-muted" title="В номере меньше 9 цифр: проверьте его в карточке клиента">{b.phone}</span>)}
          </div>
          <div className="mt-0.5 text-xs text-muted">{b.serviceTitle}{showResource ? ` · ${showResource}` : ""}{b.guests > 1 ? ` · гостей: ${b.guests}` : ""}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {b.status === "attended" && <Pill tone="ok">Пришёл</Pill>}
            {b.status === "no_show" && <Pill tone="bad">Не пришёл</Pill>}
            {b.status === "cancelled" && <Pill>Отменена</Pill>}
            {b.status === "booked" && (unmarked ? <Pill tone="warn">{t("bookings.card.unmarked")}</Pill> : <Pill tone="neutral">Записан</Pill>)}
            {b.isFirstVisit && <Pill tone="neutral">первый раз</Pill>}
            {b.health && b.status !== "cancelled" && <HealthBadgePill badge={b.health} expired={b.healthExpired} needed={b.status === "booked"} />}
            {policyPrepay && b.priorNoShows > 0 && b.status === "booked" && <Pill tone="warn">Предоплата: были неявки ({b.priorNoShows})</Pill>}
            {b.payMode && <Pill tone={b.payMode === "paid" || b.paidCents > 0 ? "ok" : "neutral"}>{b.paidCents > 0 ? `оплачено ${fmtMoney(b.paidCents)}` : PAY_LABEL[b.payMode]}</Pill>}
            {b.hasPass && <Pill tone={b.passLeft === 0 ? "warn" : "neutral"}>{b.passLeft === null ? "абонемент" : `абонемент, осталось ${b.passLeft}`}</Pill>}
            {b.origin === "altegio" && <a href={ALTEGIO_APP_URL} target="_blank" rel="noreferrer" title={t("team.altegio.pillTip")} className="inline-flex min-h-[44px] items-center sm:min-h-0"><Pill>{t("team.altegio.pill")}</Pill></a>}
          </div>
          {b.note && <p className="mt-1.5 text-xs text-ink-2">{b.note}</p>}
          {b.cancelReason && <p className="mt-1 text-xs text-muted">Причина отмены: {b.cancelReason}</p>}
        </div>
      </div>

      {manual && !done && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <button type="button" disabled={busy} onClick={attend} className="btn-primary min-h-[44px] text-body"><Icon name="check" className="h-4 w-4" />Пришёл</button>
          <button type="button" disabled={busy} onClick={() => void run({ action: "no_show" }, "Отмечено: не пришёл", true)} className="btn-ghost min-h-[44px] text-body text-bad-text">Не пришёл</button>
          <button type="button" disabled={busy} onClick={() => { setErr(null); setDlg("move"); }} className="btn-quiet min-h-[44px]">Перенести</button>
          <button type="button" disabled={busy} onClick={() => { setErr(null); setDlg("cancel"); }} className="btn-quiet min-h-[44px]">Отменить</button>
        </div>
      )}
      {manual && done && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => void run({ action: "restore" }, "Статус возвращён: записан")} className="btn-quiet min-h-[44px] text-xs">Вернуть в «Записан»</button>
          {b.status !== "attended" && <button type="button" disabled={busy} onClick={() => { setErr(null); setDlg("move"); }} className="btn-quiet min-h-[44px] text-xs">Перенести</button>}
        </div>
      )}

      {dialogs}
    </div>
  );
}
