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
  booked: { label: "Записан", tone: "progress" }, attended: { label: "Пришёл", tone: "done" }, no_show: { label: "Не пришёл", tone: "problem" }, cancelled: { label: "Отменена", tone: "muted" },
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
    <Sheet open={!!b} onClose={close} size="md" title={b ? b.name || "Клиент не указан" : ""}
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
  const { busy, manual, done, run, attend, setDlg, setErr, dialogs } = useBookingActions(b);
  const paidLine = b.paidCents > 0 ? `оплачено ${fmtMoney(b.paidCents)}` : b.hasPass ? (b.passLeft === null ? "с абонемента" : `с абонемента, осталось ${b.passLeft}`) : b.payMode ? PAY_LABEL[b.payMode] : "не указано";
  const needsPay = b.payMode === "onsite" && b.paidCents === 0;
  const situation = b.status === "booked"
    ? (needsPay ? (b.expectCents > 0 ? `Ждём гостя. Оплата на месте: ${fmtMoney(b.expectCents)}.` : t("bookings.card.waitNoPrice")) : b.hasPass ? "Ждём гостя. Сеанс спишется с абонемента." : b.paidCents > 0 || b.payMode === "paid" ? "Ждём гостя. Оплачено." : "Ждём гостя. Оплата на месте.")
    : b.status === "attended" ? "Гость был." : b.status === "no_show" ? "Гость не пришёл." : "Запись отменена.";
  const primary: NextStepAction | undefined = manual && !done ? { label: "Пришёл", onClick: attend } : manual && done ? { label: "Вернуть в «Записан»", onClick: () => run({ action: "restore" }, "Статус возвращён: записан") } : undefined;
  const others: NextStepAction[] = manual && !done ? [
    { label: "Не пришёл", onClick: () => run({ action: "no_show" }, "Отмечено: не пришёл", true) },
    { label: "Перенести", onClick: () => { setErr(null); setDlg("move"); } },
    { label: "Отменить запись", onClick: () => { setErr(null); setDlg("cancel"); } },
  ] : [];
  if (b.contactId) others.push({ label: "Карточка клиента", href: `/crm/contacts/${b.contactId}` });
  return (
    <div className="space-y-5" aria-busy={busy}>
      <NextStep situation={b.origin === "altegio" ? t("team.altegio.situation", { situation }) : situation} primary={primary} others={others}
        why={needsPay ? "«Пришёл» откроет лист оплаты: сумму можно поправить или вписать." : b.origin === "altegio" ? t("team.altegio.why") : undefined} />
      {b.origin === "altegio" && <p className="text-small"><a href={ALTEGIO_APP_URL} target="_blank" rel="noreferrer" className="link font-semibold">{t("team.altegio.open")}</a></p>}
      <dl className="divide-y divide-line/60 text-sm">
        <Row k="Клиент">{b.contactId ? <Link href={`/crm/contacts/${b.contactId}`} className="font-semibold text-primary hover:underline">{b.name || "Без имени"}</Link> : "—"}{b.phone && <span className="num ml-2 text-muted">{b.phone}</span>}</Row>
        <Row k="Услуга">{b.serviceTitle || "—"}{b.guests > 1 ? ` · гостей: ${b.guests}` : ""}{b.isFirstVisit && <span className="ml-2"><Pill tone="neutral">первый раз</Pill></span>}</Row>
        {b.health && <Row k="Анкета"><HealthBadgePill badge={b.health} expired={b.healthExpired} needed={b.status === "booked"} />{b.health === "none" && b.status === "booked" && b.contactId && <Link href={`/crm/contacts/${b.contactId}`} className="ml-2 text-sm font-semibold text-primary hover:underline">Отправить ссылку</Link>}</Row>}
        <Row k="Оплата"><span className={clsx(b.paidCents > 0 || b.hasPass ? "text-ok-text" : needsPay ? "text-warn-text" : "")}>{paidLine}</span>{needsPay && b.expectCents > 0 && <span className="text-muted"> · к оплате {fmtMoney(b.expectCents)}</span>}</Row>
        {b.priorNoShows > 0 && <Row k="Неявки"><span className="text-warn-text">раньше не приходил: {b.priorNoShows}</span></Row>}
        <Row k="Откуда узнали?"><HowFoundChips entityType="booking" entityId={b.id} /></Row>
        <Row k="Заметки">{b.note || <span className="text-muted">—</span>}</Row>
        {b.cancelReason && <Row k="Причина отмены">{b.cancelReason}</Row>}
      </dl>
      <section aria-label="Файлы"><h3 className="mb-2 text-label font-semibold text-muted">Файлы</h3><EntityFiles type="booking" id={b.id} /></section>
      <section aria-label="Активность"><h3 className="mb-2 text-label font-semibold text-muted">Активность</h3><EntityActivity type="booking" id={b.id} compact /></section>
      {dialogs}
    </div>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 py-1.5"><dt className="text-caption text-muted">{k}</dt><dd className="min-w-0">{children}</dd></div>;
}
