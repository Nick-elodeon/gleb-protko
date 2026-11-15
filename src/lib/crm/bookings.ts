import { assertVisitAllowed, type HealthOverride } from "../health/guard";
import { and, asc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { randomUUID } from "node:crypto";
import { db, schema } from "../db";
import type { Booking } from "../db/schema";
import { getSetting, setSetting } from "../settings";
import type { PolarResource, PolarService } from "../settings-defaults";
import { TZ, addRigaDays, parseRigaLocal, ymd } from "../time";
import { fmtMoney, centsToDecimal, toCents } from "../money";
import { emit } from "./events";
import { withTx, SYSTEM, type Actor, type Tx, type DomainEvents } from "../mutate";
import { kickEngine } from "../engine/kick";
import { recordPayment, type PaymentMethod } from "./payments";
import { recomputeContactStats, type Exec } from "./stats";
import { assertPassUsable, listPasses, PassError, withPassLock } from "./passes";
import { findOrCreateContact, normalizePhone } from "./service";

type BookingEventName = "booking.created" | "booking.moved" | "booking.cancelled" | "booking.attended" | "booking.no_show";
const bookingActor = (a?: { id?: string | null } | null): Actor => (a?.id ? { kind: "user", id: a.id } : SYSTEM);

/** Write a booking event in the caller's transaction (wave 2A: transactional outbox for the engine rules). */
async function emitBooking<N extends BookingEventName>(tx: Tx, name: N, b: Pick<Booking, "id" | "startsAt">, data: DomainEvents[N], actor?: { id?: string | null } | null, dedupeKey?: string) {
  await emit(tx, name, { data, entity: { type: "booking", id: b.id }, business: "polar", actor: bookingActor(actor), dedupeKey } as never);
}


export class BookingError extends Error {
  status: number;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

export type PayMode = "onsite" | "paid" | "pass";
export const PAY_MODE_LABEL: Record<PayMode, string> = { onsite: "Оплатит на месте", paid: "Оплачено", pass: "С абонемента" };
export const DEFAULT_DURATION_MIN = 60;

export const DEFAULT_CONFIRM_TEXT =
  "{имя}, здравствуйте! Подтверждаем вашу запись в Polar Recovery Club: {услуга}, {дата} в {время}. Адрес: {адрес}. Возьмите с собой: полотенце, сменное бельё, шлёпанцы. Пожалуйста, приходите без алкоголя. Если планы изменились, напишите нам заранее.";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type WeekdayKey = (typeof WEEKDAYS)[number];

/** Raw (jsonb) data kept on manual bookings. */
export type BookingMeta = {
  payMode?: PayMode;
  note?: string;
  cancelReason?: string;
  rescheduledFrom?: string[];
  /** amount (cents) expected to be paid on site */
  expectCents?: number;
};
const meta = (b: Pick<Booking, "raw">): BookingMeta => (b.raw ?? {}) as BookingMeta;

// ------------------------------------------------------------------ settings

/** Confirmation text template. The key is not in SettingsMap yet (see docs/audit/requests.md), so it is read untyped. */
export async function getConfirmText(): Promise<string> {
  const v = (await getSetting("polar.confirmText" as never)) as unknown;
  return typeof v === "string" && v.trim() ? v : DEFAULT_CONFIRM_TEXT;
}
export async function setConfirmText(text: string) {
  await setSetting("polar.confirmText" as never, text as never);
}

export async function polarConfig() {
  const [resources, hours, services, hoursConfirmed, policy] = await Promise.all([
    getSetting("polar.resources"), getSetting("polar.hours"), getSetting("polar.services"), getSetting("polar.hoursConfirmed"), getSetting("polar.noShowPolicy"),
  ]);
  return { resources, hours, services, hoursConfirmed, policy };
}
export type PolarConfig = Awaited<ReturnType<typeof polarConfig>>;

/** Resource of an Altegio booking: by substring of the service title (fallback), mapped to a key from settings. */
export function resourceKeyFromTitle(title: string, resources: PolarResource[]): string {
  const t = title.toLowerCase();
  const want = /elpo|breath|дыхан/.test(t) ? "breath" : /saun|саун|pirt/.test(t) ? "sauna" : "cold";
  return resources.find((r) => r.key === want)?.key ?? resources[0]?.key ?? want;
}

export function bookingResourceKey(b: Pick<Booking, "resourceKey" | "serviceTitle">, resources: PolarResource[]): string {
  return b.resourceKey ?? resourceKeyFromTitle(b.serviceTitle, resources);
}

export function durationFor(b: Pick<Booking, "resourceKey" | "serviceKey" | "serviceTitle">, services: PolarService[], resources: PolarResource[]): number {
  const svc = services.find((s) => s.key === b.serviceKey) ?? services.find((s) => s.resourceKey === bookingResourceKey(b, resources));
  return svc?.durationMin ?? DEFAULT_DURATION_MIN;
}

/** End of a booking: stored endsAt, else start + duration of the matching service. */
export function bookingEnd(b: Pick<Booking, "startsAt" | "endsAt" | "resourceKey" | "serviceKey" | "serviceTitle">, cfg: Pick<PolarConfig, "services" | "resources">): Date {
  return b.endsAt ?? new Date(b.startsAt.getTime() + durationFor(b, cfg.services, cfg.resources) * 60_000);
}

// ------------------------------------------------------------------ time helpers

export function dayRange(day: string): { from: Date; to: Date } {
  const from = parseRigaLocal(day);
  return { from, to: addRigaDays(from, 1) };
}
const hhmmToMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const minOfDay = (d: Date) => Number(formatInTimeZone(d, TZ, "H")) * 60 + Number(formatInTimeZone(d, TZ, "m"));
export const weekdayKey = (d: Date): WeekdayKey => WEEKDAYS[Number(formatInTimeZone(d, TZ, "i")) - 1];
const fmtWhen = (d: Date) => formatInTimeZone(d, TZ, "dd.MM.yyyy HH:mm");

// ------------------------------------------------------------------ checks

export type Warning = { code: "capacity" | "hours" | "past" | "unconfirmed_hours"; text: string };

export type CheckInput = { resourceKey: string; startsAt: Date; endsAt: Date; guests: number; excludeId?: string };

/** Warnings (never errors): capacity of the resource over overlapping bookings, working hours, a date in the past. */
export async function checkSlot(input: CheckInput, cfg?: PolarConfig): Promise<Warning[]> {
  const c = cfg ?? (await polarConfig());
  const out: Warning[] = [];
  const res = c.resources.find((r) => r.key === input.resourceKey);
  if (input.startsAt.getTime() < Date.now() - 5 * 60_000) out.push({ code: "past", text: "Время записи уже прошло. Проверьте дату." });

  const wd = c.hours[weekdayKey(input.startsAt)];
  if (!wd) out.push({ code: "hours", text: "В этот день недели по расписанию выходной." });
  else {
    const s = minOfDay(input.startsAt);
    const sameDay = ymd(input.startsAt) === ymd(new Date(input.endsAt.getTime() - 1));
    const e = sameDay ? minOfDay(input.endsAt) || 24 * 60 : 24 * 60 + 1;
    if (s < hhmmToMin(wd[0]) || e > hhmmToMin(wd[1])) out.push({ code: "hours", text: `Вне рабочих часов: по расписанию ${wd[0]}–${wd[1]}.` });
  }

  if (res) {
    const b = schema.bookings;
    const near = await db().select().from(b).where(and(
      gte(b.startsAt, new Date(input.startsAt.getTime() - 12 * 3600_000)), lt(b.startsAt, input.endsAt),
      inArray(b.status, ["booked", "attended"]), input.excludeId ? ne(b.id, input.excludeId) : undefined,
    ));
    let guests = input.guests;
    for (const o of near) {
      if (bookingResourceKey(o, c.resources) !== input.resourceKey) continue;
      const oe = bookingEnd(o, c);
      if (o.startsAt < input.endsAt && oe > input.startsAt) guests += o.guests;
    }
    if (guests > res.capacity) {
      out.push({ code: "capacity", text: `Превышена вместимость «${res.name}»: в это время будет ${guests} из ${res.capacity}. Можно записать, но проверьте, что места хватит.` });
    }
  }
  return out;
}

// ------------------------------------------------------------------ create

export type CreateBookingInput = {
  /** idempotency: id of the form; a double click creates one booking */
  clientId?: string;
  contactId?: string;
  newContact?: { name: string; phone?: string };
  serviceKey: string;
  resourceKey?: string;
  startsAt: Date;
  guests?: number;
  payMode: PayMode;
  passId?: string | null;
  /** cents, for payMode = paid (taken now) */
  amountCents?: number;
  method?: PaymentMethod;
  note?: string;
  /** codes of warnings the user has seen and accepted */
  acknowledge?: string[];
  dryRun?: boolean;
  actor?: { id?: string | null; name?: string };
};

export type CreateResult = { booking: Booking | null; warnings: Warning[]; duplicate: boolean };

const GUESTS_MAX = 30;

export async function createManualBooking(input: CreateBookingInput): Promise<CreateResult> {
  const cfg = await polarConfig();
  const svc = cfg.services.find((s) => s.key === input.serviceKey);
  if (!svc) throw new BookingError("Выберите услугу из списка (список задаётся в Настройки → Расписание Polar)");
  const resourceKey = input.resourceKey ?? svc.resourceKey;
  if (!cfg.resources.some((r) => r.key === resourceKey)) throw new BookingError("Выберите ресурс из списка: такого ресурса нет в настройках расписания");
  if (Number.isNaN(input.startsAt.getTime())) throw new BookingError("Укажите дату и время начала");
  const guests = input.guests ?? 1;
  if (!Number.isInteger(guests) || guests < 1 || guests > GUESTS_MAX) throw new BookingError(`Число гостей — от 1 до ${GUESTS_MAX}`);
  const endsAt = new Date(input.startsAt.getTime() + svc.durationMin * 60_000);
  const id = `m_${input.clientId && /^[0-9a-f-]{36}$/i.test(input.clientId) ? input.clientId : randomUUID()}`;
  if (input.clientId && !input.dryRun) {
    const [existing] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, id));
    if (existing) return { booking: existing, warnings: [], duplicate: true };
  }
  const warnings = await checkSlot({ resourceKey, startsAt: input.startsAt, endsAt, guests }, cfg);

  // contact
  let contactId = input.contactId;
  if (contactId) {
    const [c] = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
    if (!c) throw new BookingError("Клиент не найден: выберите клиента заново", 404);
  } else if (!input.newContact?.name?.trim() && !input.newContact?.phone?.trim()) {
    throw new BookingError("Выберите клиента или введите имя и телефон нового");
  }
  if (input.newContact && !contactId) {
    const phone = normalizePhone(input.newContact.phone);
    if (input.newContact.phone?.trim() && (!phone || phone.replace(/\D/g, "").length < 8)) throw new BookingError("Телефон выглядит неверно: введите номер с кодом страны, например +371 20000000");
  }

  // payment / pass rules (errors)
  const amountCents = input.payMode === "paid" ? (input.amountCents ?? (svc.price ? Math.round(svc.price * 100) * guests : 0)) : 0;
  if (input.payMode === "paid" && amountCents <= 0) throw new BookingError("Для статуса «Оплачено» укажите сумму больше нуля");
  if (input.payMode === "pass") {
    if (!input.passId) throw new BookingError("Выберите абонемент клиента");
    if (!contactId) throw new BookingError("Абонемент можно списать только у существующего клиента: сначала выберите клиента из списка");
    try { await assertPassUsable(input.passId, contactId, input.startsAt); } catch (e) { if (e instanceof PassError) throw new BookingError(e.message); throw e; }
  }

  if (input.dryRun) return { booking: null, warnings, duplicate: false };
  const unack = warnings.filter((w) => !(input.acknowledge ?? []).includes(w.code));
  if (unack.length) throw new BookingError(`${unack.map((w) => w.text).join(" ")} Подтвердите запись ещё раз, если всё верно.`, 409);

  if (!contactId) {
    const c = await findOrCreateContact("polar", "phone", { name: input.newContact!.name?.trim() || undefined, phone: input.newContact!.phone?.trim() || undefined });
    contactId = c.id;
  }
  const [prior] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.bookings)
    .where(and(eq(schema.bookings.contactId, contactId), inArray(schema.bookings.status, ["attended"])));
  const price = svc.price ? Math.round(svc.price * 100) : 0;
  const m: BookingMeta = { payMode: input.payMode, note: input.note?.trim() || undefined, expectCents: input.payMode === "onsite" ? price * guests : undefined }; // за всех гостей, как и bookings.amount
  const insertBooking = async (ex: Exec) => {
    const row = await insertRow(ex);
    if (row) await emitBooking(ex as Tx, "booking.created", row, { origin: "manual" }, input.actor, `booking.created:${row.id}`);
    return row;
  };
  const insertRow = async (ex: Exec) => (await ex.insert(schema.bookings).values({
    id, startsAt: input.startsAt, endsAt, serviceTitle: svc.name, serviceKey: svc.key, resourceKey, guests, status: "booked",
    amount: centsToDecimal(input.payMode === "pass" ? 0 : price * guests), source: "manual", contactId, passId: input.payMode === "pass" ? input.passId! : null,
    origin: "manual", createdBy: input.actor?.id ?? null, isFirstVisit: prior.n === 0, raw: m as Record<string, unknown>,
  }).onConflictDoNothing({ target: schema.bookings.id }).returning())[0];
  // a pass is locked for the check + insert, so two simultaneous bookings cannot both take the last session
  const booking = input.payMode === "pass"
    ? await withPassLock(input.passId!, async (tx) => {
      await assertPassUsable(input.passId!, contactId, input.startsAt, undefined, tx).catch((e) => { if (e instanceof PassError) throw new BookingError(e.message); throw e; });
      return insertBooking(tx);
    })
    : await withTx((tx) => insertBooking(tx));
  if (!booking) return { booking: (await db().select().from(schema.bookings).where(eq(schema.bookings.id, id)))[0], warnings: [], duplicate: true };

  await db().insert(schema.activities).values({
    contactId, business: "polar", kind: "visit", ref: `booking:${id}`, actor: input.actor?.name ?? "system",
    text: `Запись: ${svc.name}, ${fmtWhen(input.startsAt)}${guests > 1 ? `, гостей: ${guests}` : ""} (${PAY_MODE_LABEL[input.payMode].toLowerCase()})`,
  });
  await db().update(schema.contacts).set({ lastActivityAt: new Date() }).where(eq(schema.contacts.id, contactId));
  if (input.payMode === "paid") {
    await recordPayment({
      contactId, business: "polar", bookingId: id, amountCents, method: input.method ?? "cash", kind: "payment",
      note: `${svc.name}, ${fmtWhen(input.startsAt)}`, clientKey: `booking:${id}:prepay`, actor: input.actor,
    });
  }
  await emit("booking_created", { bookingId: id, contactId, origin: "manual", actor: input.actor?.name });
  await kickEngine();
  return { booking, warnings, duplicate: false };
}

// ------------------------------------------------------------------ transitions

export type BookingAction =
  | { action: "attend"; payment?: { amountCents: number; method?: PaymentMethod }; healthOverride?: HealthOverride | null }
  | { action: "no_show" }
  | { action: "cancel"; reason?: string }
  | { action: "reschedule"; startsAt: Date; acknowledge?: string[] }
  | { action: "restore" };

export type ActionResult = { booking: Booking; warnings: Warning[]; notes: string[] };

async function load(id: string): Promise<Booking> {
  const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, id));
  if (!b) throw new BookingError("Запись не найдена: возможно, её уже удалили. Обновите страницу.", 404);
  return b;
}

/** Visit/status actions on a manual booking. Altegio bookings are owned by the sync and are read-only here. */
export async function bookingAction(id: string, act: BookingAction, actor?: { id?: string | null; name?: string }): Promise<ActionResult> {
  const r = await bookingActionTx(id, act, actor);
  await kickEngine(); // after every transaction of the action committed
  return r;
}

async function bookingActionTx(id: string, act: BookingAction, actor?: { id?: string | null; name?: string }): Promise<ActionResult> {
  const b = await load(id);
  if (b.origin !== "manual") throw new BookingError("Эта запись пришла из Altegio: статус меняется там и подтянется при синхронизации.", 409);
  const notes: string[] = [];
  const who = actor?.name ?? "system";
  const cid = b.contactId;
  const log = async (text: string) => {
    if (!cid) return;
    await db().insert(schema.activities).values({ contactId: cid, business: "polar", kind: "visit", ref: `booking:${id}`, actor: who, text });
    await db().update(schema.contacts).set({ lastActivityAt: new Date() }).where(eq(schema.contacts.id, cid));
  };
  const label = `${b.serviceTitle}, ${fmtWhen(b.startsAt)}`;
  const m = meta(b);
  /** Status change + its event in one transaction (`ex` = the pass-lock transaction when there is one). */
  const setStatus = async (status: string, extra: Partial<Booking> = {}, ex?: Exec) => {
    const run = async (tx: Tx) => {
      const [u] = await tx.update(schema.bookings).set({ status, ...extra }).where(eq(schema.bookings.id, id)).returning();
      if (u) {
        if (status === "attended") await emitBooking(tx, "booking.attended", u, { passId: u.passId }, actor);
        else if (status === "no_show") await emitBooking(tx, "booking.no_show", u, {}, actor);
        else if (status === "cancelled") await emitBooking(tx, "booking.cancelled", u, { origin: "manual" }, actor);
        else if (status === "booked" && extra.startsAt && extra.startsAt.getTime() !== b.startsAt.getTime()) {
          await emitBooking(tx, "booking.moved", u, { origin: "manual" }, actor, `booking.moved:${id}:${u.startsAt.toISOString()}`);
        }
      }
      return u;
    };
    return ex ? run(ex as Tx) : withTx(run);
  };

  switch (act.action) {
    case "attend": {
      if (b.status === "attended") throw new BookingError("Визит уже отмечен как состоявшийся", 409);
      if (b.status === "cancelled") throw new BookingError("Запись отменена: сначала верните её в «Записан»", 409);
      // Red questionnaire (D-46): the visit is not marked without a deliberate, logged confirmation.
      await withTx((tx) => assertVisitAllowed(tx, { contactId: cid, bookingId: id, visitAt: b.startsAt, override: act.healthOverride, actor: { kind: "user", id: actor?.id ?? null } }));
      let first = false;
      if (cid) {
        const [prior] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.bookings)
          .where(and(eq(schema.bookings.contactId, cid), eq(schema.bookings.status, "attended"), ne(schema.bookings.id, id)));
        first = prior.n === 0;
      }
      const u = b.passId && b.status !== "booked"
        ? await withPassLock(b.passId, async (tx) => {
          await assertPassUsable(b.passId!, cid, b.startsAt, id, tx).catch((e) => { throw new BookingError(e.message); });
          return setStatus("attended", { isFirstVisit: first }, tx);
        })
        : await setStatus("attended", { isFirstVisit: first });
      if (act.payment && act.payment.amountCents > 0) {
        if (!cid) throw new BookingError("У записи нет клиента: оплату некуда записать");
        // The key is stable for double clicks, but after the earlier payment was voided («Вернуть в Записан» → отмена платежа) the next attempt gets a new key.
        const base = `booking:${id}:attend`;
        const earlier = await db().select({ key: schema.payments.clientKey, voidedAt: schema.payments.voidedAt }).from(schema.payments)
          .where(and(eq(schema.payments.bookingId, id), sql`left(${schema.payments.clientKey}, ${base.length}) = ${base}`));
        const live = earlier.find((e) => !e.voidedAt);
        const clientKey = live?.key ?? (earlier.length ? `${base}:${earlier.length + 1}` : base);
        const r = await recordPayment({
          contactId: cid, business: "polar", bookingId: id, amountCents: act.payment.amountCents, method: act.payment.method ?? "cash", kind: "payment",
          note: label, clientKey, actor,
        });
        notes.push(r.duplicate ? "Оплата по этому визиту уже записана, второй платёж не создан" : `Оплата ${fmtMoney(act.payment.amountCents, { decimals: "always" })} записана`);
      } else if (cid) await recomputeContactStats(cid);
      await log(`Пришёл: ${label}`);
      return { booking: u, warnings: [], notes };
    }
    case "no_show": {
      if (b.status === "attended") throw new BookingError("Визит уже отмечен как состоявшийся. Сначала верните запись в «Записан».", 409);
      const u = await setStatus("no_show");
      if (cid) await recomputeContactStats(cid);
      await log(`Не пришёл: ${label}`);
      await emit("booking_no_show", { bookingId: id, contactId: cid, actor: who });
      return { booking: u, warnings: [], notes };
    }
    case "cancel": {
      if (b.status === "attended") throw new BookingError("Визит уже состоялся: отменить нельзя. Верните запись в «Записан», если отметили по ошибке.", 409);
      const reason = act.reason?.trim();
      const u = await setStatus("cancelled", { raw: { ...b.raw, cancelReason: reason ?? "" } });
      if (cid) await recomputeContactStats(cid);
      await log(`Запись отменена: ${label}${reason ? `. Причина: ${reason}` : ""}`);
      const [paid] = await db().select({ s: sql<string>`coalesce(sum(amount),0)::text` }).from(schema.payments).where(and(eq(schema.payments.bookingId, id), sql`voided_at is null`));
      if (toCents(paid.s) > 0) notes.push(`По записи есть оплата ${fmtMoney(toCents(paid.s))}: верните деньги вручную и отметьте возврат в платежах.`);
      if (b.passId) notes.push("Сеанс вернулся на абонемент.");
      return { booking: u, warnings: [], notes };
    }
    case "reschedule": {
      if (b.status === "attended") throw new BookingError("Визит уже состоялся: перенести нельзя", 409);
      if (Number.isNaN(act.startsAt.getTime())) throw new BookingError("Укажите новую дату и время");
      const cfg = await polarConfig();
      const dur = b.endsAt ? b.endsAt.getTime() - b.startsAt.getTime() : DEFAULT_DURATION_MIN * 60_000;
      const endsAt = new Date(act.startsAt.getTime() + dur);
      const rk = bookingResourceKey(b, cfg.resources);
      const warnings = await checkSlot({ resourceKey: rk, startsAt: act.startsAt, endsAt, guests: b.guests, excludeId: id }, cfg);
      const unack = warnings.filter((w) => !(act.acknowledge ?? []).includes(w.code));
      if (unack.length) throw new BookingError(`${unack.map((w) => w.text).join(" ")} Подтвердите перенос ещё раз, если всё верно.`, 409);
      const patch = { startsAt: act.startsAt, endsAt, raw: { ...b.raw, rescheduledFrom: [...(m.rescheduledFrom ?? []), b.startsAt.toISOString()] } };
      const u = b.passId
        ? await withPassLock(b.passId, async (tx) => {
          await assertPassUsable(b.passId!, cid, act.startsAt, id, tx).catch((e) => { throw new BookingError(e.message); });
          return setStatus("booked", patch, tx);
        })
        : await setStatus("booked", patch);
      await log(`Запись перенесена: ${b.serviceTitle}, с ${fmtWhen(b.startsAt)} на ${fmtWhen(act.startsAt)}`);
      await emit("booking_created", { bookingId: id, contactId: cid, origin: "manual", actor: who });
      return { booking: u, warnings, notes };
    }
    case "restore": {
      if (b.status === "booked") throw new BookingError("Запись и так в статусе «Записан»", 409);
      const u = b.passId
        ? await withPassLock(b.passId, async (tx) => {
          await assertPassUsable(b.passId!, cid, b.startsAt, id, tx).catch((e) => { throw new BookingError(e.message); });
          return setStatus("booked", {}, tx);
        })
        : await setStatus("booked");
      if (cid) await recomputeContactStats(cid);
      await log(`Статус возвращён в «Записан»: ${label}`);
      if (b.status === "attended") {
        const [paid] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.payments).where(and(eq(schema.payments.bookingId, id), sql`voided_at is null`));
        if (paid.n) notes.push("По этой записи есть оплата. Если отметка «Пришёл» была ошибочной, отмените платёж отдельно.");
      }
      return { booking: u, warnings: [], notes };
    }
  }
}

// ------------------------------------------------------------------ confirmation text (used by the auto-task handler of package A)

export function fillConfirmText(tpl: string, v: { name: string; service: string; startsAt: Date; address: string }): string {
  return tpl
    .replaceAll("{имя}", v.name || "добрый день").replaceAll("{услуга}", v.service)
    .replaceAll("{дата}", formatInTimeZone(v.startsAt, TZ, "dd.MM")).replaceAll("{время}", formatInTimeZone(v.startsAt, TZ, "HH:mm"))
    .replaceAll("{адрес}", v.address);
}

/** Ready-to-send confirmation text of a booking (the `draft` of the auto-task); refKey for dedupe is `booking:<id>:<startsAt ISO>`. */
export async function bookingConfirmation(bookingId: string): Promise<{ text: string; refKey: string; contactId: string | null; startsAt: Date } | null> {
  const [r] = await db().select({ b: schema.bookings, name: schema.contacts.name }).from(schema.bookings)
    .leftJoin(schema.contacts, eq(schema.contacts.id, schema.bookings.contactId)).where(eq(schema.bookings.id, bookingId));
  if (!r) return null;
  const [brand] = await db().select({ address: schema.brand.address }).from(schema.brand).where(eq(schema.brand.id, 1));
  const text = fillConfirmText(await getConfirmText(), { name: (r.name ?? "").split(" ")[0], service: r.b.serviceTitle, startsAt: r.b.startsAt, address: brand?.address || "Jaunā iela 12, Piņķi" });
  return { text, refKey: `booking:${r.b.id}:${r.b.startsAt.toISOString()}`, contactId: r.b.contactId, startsAt: r.b.startsAt };
}

// ------------------------------------------------------------------ queries

export type DayBooking = {
  id: string; startsAt: Date; endsAt: Date; status: string; origin: string; serviceTitle: string; resourceKey: string; guests: number; isFirstVisit: boolean;
  contactId: string | null; name: string | null; phone: string | null; payMode: PayMode | null; note: string; passId: string | null; passLeft: number | null;
  paidCents: number; expectCents: number; priorNoShows: number; cancelReason: string;
};

export async function bookingsForDay(day: string): Promise<{ rows: DayBooking[]; cfg: PolarConfig }> {
  const cfg = await polarConfig();
  const { from, to } = dayRange(day);
  const b = schema.bookings;
  const raw = await db().select({ b, name: schema.contacts.name, phone: schema.contacts.phone }).from(b)
    .leftJoin(schema.contacts, eq(schema.contacts.id, b.contactId)).where(and(gte(b.startsAt, from), lt(b.startsAt, to))).orderBy(asc(b.startsAt));
  const ids = raw.map((r) => r.b.id);
  const cids = [...new Set(raw.map((r) => r.b.contactId).filter(Boolean))] as string[];
  const paid = new Map<string, number>();
  if (ids.length) {
    const sums = await db().select({ id: schema.payments.bookingId, s: sql<string>`coalesce(sum(amount),0)::text` }).from(schema.payments)
      .where(and(inArray(schema.payments.bookingId, ids), sql`voided_at is null`)).groupBy(schema.payments.bookingId);
    for (const s of sums) if (s.id) paid.set(s.id, toCents(s.s));
  }
  const noShows = new Map<string, number>();
  if (cids.length) {
    const ns = await db().select({ id: b.contactId, n: sql<number>`count(*)::int` }).from(b).where(and(inArray(b.contactId, cids), eq(b.status, "no_show"), lt(b.startsAt, from))).groupBy(b.contactId);
    for (const n of ns) if (n.id) noShows.set(n.id, n.n);
  }
  const passIds = [...new Set(raw.map((r) => r.b.passId).filter(Boolean))] as string[];
  const passLeft = new Map<string, number | null>();
  if (passIds.length) {
    for (const cid of cids) for (const p of await listPasses({ contactId: cid })) passLeft.set(p.id, p.remaining);
  }
  const rows = raw.map(({ b: x, name, phone }): DayBooking => {
    const m = meta(x);
    return {
      id: x.id, startsAt: x.startsAt, endsAt: bookingEnd(x, cfg), status: x.status, origin: x.origin, serviceTitle: x.serviceTitle, resourceKey: bookingResourceKey(x, cfg.resources),
      guests: x.guests, isFirstVisit: x.isFirstVisit, contactId: x.contactId, name, phone, payMode: m.payMode ?? null, note: m.note ?? "", passId: x.passId,
      passLeft: x.passId ? passLeft.get(x.passId) ?? null : null, paidCents: paid.get(x.id) ?? 0,
      expectCents: m.expectCents ?? (x.origin === "altegio" ? toCents(x.amount) : 0), priorNoShows: x.contactId ? noShows.get(x.contactId) ?? 0 : 0, cancelReason: m.cancelReason ?? "",
    };
  });
  return { rows, cfg };
}

/** Regulars (2+ visits) who have not been back for `days` days — counted from bookings, not from contacts.visits. */
export async function lapsedGuests(limit = 8, days = 30) {
  const b = schema.bookings;
  const rows = await db().select({
    id: schema.contacts.id, name: schema.contacts.name,
    visits: sql<number>`count(*) filter (where ${b.status} = 'attended')::int`,
    last: sql<Date>`max(${b.startsAt}) filter (where ${b.status} = 'attended')`,
  }).from(b).innerJoin(schema.contacts, eq(schema.contacts.id, b.contactId)).groupBy(schema.contacts.id, schema.contacts.name)
    .having(sql`count(*) filter (where ${b.status} = 'attended') >= 2 and max(${b.startsAt}) filter (where ${b.status} = 'attended') < ${new Date(Date.now() - days * 86_400_000).toISOString()}::timestamptz
      and not exists (select 1 from bookings f where f.contact_id = ${schema.contacts.id} and f.status = 'booked' and f.starts_at > now())`)
    .orderBy(sql`count(*) filter (where ${b.status} = 'attended') desc`).limit(limit);
  return rows.map((r) => ({ ...r, last: new Date(r.last) }));
}

export async function weekStats(now = new Date()) {
  const b = schema.bookings;
  const [w] = await db().select({
    visits: sql<number>`count(*) filter (where ${b.status}='attended')::int`,
    first: sql<number>`count(*) filter (where ${b.status}='attended' and ${b.isFirstVisit})::int`,
    noShow: sql<number>`count(*) filter (where ${b.status}='no_show')::int`,
  }).from(b).where(and(gte(b.startsAt, new Date(now.getTime() - 7 * 86_400_000)), lt(b.startsAt, now)));
  const [s] = await db().select({ sum: sql<string>`coalesce(sum(${schema.payments.amount}),0)::text` }).from(schema.payments)
    .where(and(eq(schema.payments.business, "polar"), sql`${schema.payments.voidedAt} is null`, gte(schema.payments.paidAt, new Date(now.getTime() - 7 * 86_400_000)), lt(schema.payments.paidAt, now)));
  return { ...w, sumCents: toCents(s.sum) };
}

/** Slot load over 7 days starting at `from`: booked guest-hours / capacity-hours open by the schedule (C7). */
export async function slotLoad(from: Date, days = 7) {
  const cfg = await polarConfig();
  const to = addRigaDays(from, days);
  const b = schema.bookings;
  const rows = await db().select().from(b).where(and(gte(b.startsAt, from), lt(b.startsAt, to), inArray(b.status, ["booked", "attended"])));
  const perDay: { day: string; booked: number; capacity: number }[] = [];
  for (let i = 0; i < days; i++) {
    const d0 = addRigaDays(from, i);
    const d1 = addRigaDays(from, i + 1);
    const wd = cfg.hours[weekdayKey(d0)];
    const open = wd ? (hhmmToMin(wd[1]) - hhmmToMin(wd[0])) / 60 : 0;
    const capacity = open * cfg.resources.reduce((s, r) => s + r.capacity, 0);
    let booked = 0;
    for (const r of rows) if (r.startsAt >= d0 && r.startsAt < d1) booked += ((bookingEnd(r, cfg).getTime() - r.startsAt.getTime()) / 3600_000) * r.guests;
    perDay.push({ day: ymd(d0), booked: Math.round(booked * 10) / 10, capacity });
  }
  const booked = perDay.reduce((s, x) => s + x.booked, 0), capacity = perDay.reduce((s, x) => s + x.capacity, 0);
  return { perDay, booked: Math.round(booked * 10) / 10, capacity, pct: capacity ? Math.round((booked / capacity) * 100) : 0 };
}
