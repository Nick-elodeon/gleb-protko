"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import clsx from "clsx";
import { Sheet, useSheetParam } from "@/components/ui/sheet";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { Pill } from "@/components/ui";
import { NextStep, type NextStepAction } from "@/components/entity";
import { EntityActivity, EntityFiles } from "@/components/activity";
import { fmtMoney } from "@/lib/money";
import { useBookingActions, hm, PAY_LABEL } from "./booking-card";
import { HealthBadgePill } from "@/components/consent/health-badge";
import { HowFoundChips } from "@/components/crm/how-found-chips";
import type { BookingCardData } from "./types";
import { ALTEGIO_APP_URL } from "@/lib/team/altegio";
import { t } from "@/i18n";

const STATUS: Record<string, { label: string; tone: StatusTone }> = {
  booked: { get label() { return t("bookings.card.stBooked"); }, tone: "progress" }, attended: { get label() { return t("bookings.card.stAttended"); }, tone: "done" },
  no_show: { get label() { return t("bookings.card.stNoShow"); }, tone: "problem" }, cancelled: { get label() { return t("bookings.card.stCancelled"); }, tone: "muted" },
};
const day = (iso: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));

/**
 * Запись Polar в Sheet (SPEC §3.11): шапка (имя, время, ресурс, статус) → «Что дальше» («Пришёл» через существующий bookingAction)
 * → анкета → оплата → заметки → Файлы → Активность. Открывается по `?booking=<id>` (ссылка реестра сущностей).
 */
export function BookingSheet({ items, resources = {} }: { items: BookingCardData[]; resources?: Record<string, string> }) {
  const [id, openId, close] = useSheetParam("booking");
  const list = items;
  const i = id ? list.findIndex((b) => b.id === id) : -1;
  const b = i >= 0 ? list[i] : null;
  return (
    <Sheet open={!!b} onClose={close} size="md" title={b ? b.name || t("bookings.card.noClient") : ""}
      expandHref={b?.contactId ? `/crm/contacts/${b.contactId}?tab=polar` : undefined}
      onPrev={i > 0 ? () => openId(list[i - 1].id) : undefined} onNext={i >= 0 && i < list.length - 1 ? () => openId(list[i + 1].id) : undefined}
      meta={b && <>
        <span className="num">{day(b.startsAt)}, {hm(b.startsAt)}–{hm(b.endsAt)}</span><span aria-hidden>·</span><span>{resources[b.resourceKey] ?? b.serviceTitle}</span>
        <StatusPill tone={STATUS[b.status]?.tone ?? "neutral"}>{STATUS[b.status]?.label ?? b.status}</StatusPill>
        {b.origin === "altegio" && <Pill>{t("team.altegio.pill")}</Pill>}
      </>}>
      {b && <BookingBody key={b.id} b={b} />}
    </Sheet>
  );
}

function BookingBody({ b }: { b: BookingCardData }) {
  const { busy, manual, done, run, attend, startMove, setDlg, setErr, panels, dialogs } = useBookingActions(b);
  const paidLine = b.paidCents > 0 ? t("bookings.card.paidSum", { sum: fmtMoney(b.paidCents) }) : b.hasPass ? (b.passLeft === null ? t("bookings.sheet.fromPass") : t("bookings.sheet.fromPassLeft", { n: b.passLeft })) : b.payMode ? PAY_LABEL[b.payMode] : t("bookings.sheet.payUnknown");
  const needsPay = b.payMode === "onsite" && b.paidCents === 0;
  const situation = b.status === "booked"
    ? (needsPay ? (b.expectCents > 0 ? t("bookings.sheet.waitPay", { sum: fmtMoney(b.expectCents) }) : t("bookings.card.waitNoPrice")) : b.hasPass ? t("bookings.sheet.waitPass") : b.paidCents > 0 || b.payMode === "paid" ? t("bookings.sheet.waitPaid") : t("bookings.sheet.waitOnsite"))
    : b.status === "attended" ? t("bookings.sheet.wasHere") : b.status === "no_show" ? t("bookings.sheet.wasAbsent") : t("bookings.sheet.cancelled");
  const primary: NextStepAction | undefined = manual && !done ? { label: t("bookings.card.stAttended"), onClick: attend } : manual && done ? { label: t("bookings.card.restore"), onClick: () => run({ action: "restore" }, t("bookings.card.restored")) } : undefined;
  const others: NextStepAction[] = manual && !done ? [
    { label: t("bookings.card.stNoShow"), onClick: () => run({ action: "no_show" }, t("bookings.card.okNoShow"), true) },
    { label: t("bookings.card.move"), onClick: startMove },
    { label: t("bookings.card.cancelDo"), onClick: () => { setErr(null); setDlg("cancel"); } },
  ] : [];
  if (b.contactId) others.push({ label: t("bookings.card.clientCard"), href: `/crm/contacts/${b.contactId}` });
  return (
    <div className="space-y-5" aria-busy={busy}>
      <NextStep situation={b.origin === "altegio" ? t("team.altegio.situation", { situation }) : situation} primary={primary} others={others}
        why={needsPay ? t("bookings.sheet.whyPay") : b.origin === "altegio" ? t("team.altegio.why") : undefined} />
      {panels}
      {b.origin === "altegio" && <p className="text-small"><a href={ALTEGIO_APP_URL} target="_blank" rel="noreferrer" className="link font-semibold">{t("team.altegio.open")}</a></p>}
      <dl className="divide-y divide-line/60 text-sm">
        <Row k={t("bookings.sheet.client")}>{b.contactId ? <Link href={`/crm/contacts/${b.contactId}`} className="font-semibold text-primary hover:underline">{b.name || t("bookings.sheet.noName")}</Link> : "—"}{b.phone && <span className="num ml-2 text-muted">{b.phone}</span>}</Row>
        <Row k={t("bookings.sheet.service")}>{b.serviceTitle || "—"}{b.guests > 1 ? ` · ${t("bookings.card.guests", { n: b.guests })}` : ""}{b.isFirstVisit && <span className="ml-2"><Pill tone="neutral">{t("bookings.card.firstVisit")}</Pill></span>}</Row>
        {b.health && <Row k={t("bookings.sheet.form")}><HealthBadgePill badge={b.health} expired={b.healthExpired} needed={b.status === "booked"} />{b.health === "none" && b.status === "booked" && b.contactId && <Link href={`/crm/contacts/${b.contactId}`} className="ml-2 text-sm font-semibold text-primary hover:underline">{t("bookings.sheet.sendLink")}</Link>}</Row>}
        <Row k={t("bookings.sheet.payment")}><span className={clsx(b.paidCents > 0 || b.hasPass ? "text-ok-text" : needsPay ? "text-warn-text" : "")}>{paidLine}</span>{needsPay && b.expectCents > 0 && <span className="text-muted"> · {t("bookings.sheet.toPay", { sum: fmtMoney(b.expectCents) })}</span>}</Row>
        {b.priorNoShows > 0 && <Row k={t("bookings.sheet.noShows")}><span className="text-warn-text">{t("bookings.sheet.priorNoShows", { n: b.priorNoShows })}</span></Row>}
        <Row k={t("bookings.sheet.howFound")}><HowFoundChips entityType="booking" entityId={b.id} /></Row>
        <Row k={t("bookings.sheet.notes")}>{b.note || <span className="text-muted">—</span>}</Row>
        {b.cancelReason && <Row k={t("bookings.sheet.cancelReasonRow")}>{b.cancelReason}</Row>}
      </dl>
      <section aria-label={t("bookings.sheet.files")}><h3 className="mb-2 text-label font-semibold text-muted">{t("bookings.sheet.files")}</h3><EntityFiles type="booking" id={b.id} /></section>
      <section aria-label={t("bookings.sheet.activity")}><h3 className="mb-2 text-label font-semibold text-muted">{t("bookings.sheet.activity")}</h3><EntityActivity type="booking" id={b.id} compact /></section>
      {dialogs}
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 py-1.5"><dt className="text-caption text-muted">{k}</dt><dd className="min-w-0">{children}</dd></div>;
}
