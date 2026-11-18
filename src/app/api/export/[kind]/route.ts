import { desc, eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { stepUpSatisfied } from "@/lib/auth/totp";
import { route , panelUrl } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { toCsv, type CsvCell } from "@/lib/csv";
import { ymd, TZ } from "@/lib/time";
import { formatInTimeZone } from "date-fns-tz";
import { ORDER_KIND_LABEL, ORDER_STAGE_LABEL, CHANNEL_LABEL } from "@/lib/crm/constants";

type Ctx = { params: Promise<{ kind: string }> };
const dt = (d: Date | null | undefined) => (d ? formatInTimeZone(d, TZ, "yyyy-MM-dd HH:mm") : "");
const day = (d: Date | null | undefined) => (d ? ymd(d) : "");

/** CSV export (owner only: personal data). UTF-8 with BOM and `;` so that Excel in LV/RU locale opens it correctly. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("owner");
  const { kind } = await params;
  // Wave 4: with 2FA on, a data export needs a fresh code (step-up, 5 min) — the link goes through the code page.
  if (!(await stepUpSatisfied(s))) {
    return Response.redirect(panelUrl(`/settings/step-up?next=${encodeURIComponent(`/api/export/${kind}`)}`, req), 303);
  }
  let headers: string[], rows: CsvCell[][];
  if (kind === "contacts") {
    const list = await db().select().from(schema.contacts).orderBy(desc(schema.contacts.createdAt));
    headers = ["Имя", "Телефон", "Почта", "Instagram", "Telegram", "Язык", "Направления", "Теги", "Источник", "Адрес", "Заметка", "Согласие WhatsApp", "Согласие почта", "Согласие SMS", "Согласие Telegram", "Визитов", "Сумма оплат, €", "Создан"];
    rows = list.map((c) => [c.name, c.phone, c.email, c.igUsername ? `@${c.igUsername}` : "", c.telegramUsername ? `@${c.telegramUsername}` : "", c.language, c.businesses.join(", "), c.tags.join(", "),
      c.source ? CHANNEL_LABEL[c.source] : "", c.address, c.note, day(c.consent.whatsapp ? new Date(c.consent.whatsapp) : null), day(c.consent.email ? new Date(c.consent.email) : null),
      day(c.consent.sms ? new Date(c.consent.sms) : null), day(c.consent.telegram ? new Date(c.consent.telegram) : null), c.visits, Number(c.ltv), dt(c.createdAt)]);
  } else if (kind === "orders") {
    const list = await db().select({ o: schema.orders, name: schema.contacts.name, phone: schema.contacts.phone }).from(schema.orders).leftJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId)).orderBy(desc(schema.orders.number));
    headers = ["Номер", "Вид", "Этап", "Клиент", "Телефон", "Адрес", "Сумма, €", "Оплачено, €", "Замер", "Доставка", "Создан"];
    rows = list.map(({ o, name, phone }) => [o.number, ORDER_KIND_LABEL[o.kind], ORDER_STAGE_LABEL[o.stage], name, phone, o.address, Number(o.total), Number(o.paid), dt(o.measureAt), dt(o.deliveryAt), dt(o.createdAt)]);
  } else if (kind === "payments") {
    const list = await db().select({ p: schema.payments, name: schema.contacts.name, number: schema.orders.number }).from(schema.payments)
      .leftJoin(schema.contacts, eq(schema.contacts.id, schema.payments.contactId)).leftJoin(schema.orders, eq(schema.orders.id, schema.payments.orderId)).orderBy(desc(schema.payments.paidAt));
    headers = ["Дата", "Клиент", "Заказ №", "Сумма, €", "Способ", "Вид", "Примечание", "Аннулирован"];
    rows = list.map(({ p, name, number }) => [dt(p.paidAt), name, number, Number(p.amount), p.method, p.kind, p.note, p.voidedAt ? `${dt(p.voidedAt)} ${p.voidReason ?? ""}`.trim() : ""]);
  } else if (kind === "bookings") {
    const list = await db().select({ b: schema.bookings, name: schema.contacts.name }).from(schema.bookings).leftJoin(schema.contacts, eq(schema.contacts.id, schema.bookings.contactId)).orderBy(desc(schema.bookings.startsAt)).limit(20000);
    headers = ["Начало", "Клиент", "Услуга", "Статус", "Гостей", "Сумма, €", "Происхождение"];
    rows = list.map(({ b, name }) => [dt(b.startsAt), name, b.serviceTitle, b.status, b.guests, Number(b.amount), b.origin]);
  } else throw new HttpError(404, "Такого экспорта нет. Доступно: контакты, заказы, платежи, записи.");
  return new Response(toCsv(rows, { headers }), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="gleb-${kind}-${ymd(new Date())}.csv"`, "Cache-Control": "no-store" },
  });
});
