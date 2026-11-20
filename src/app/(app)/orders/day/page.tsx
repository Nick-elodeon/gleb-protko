import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq, gte, lt, or, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import { TZ, hm, ymd } from "@/lib/time";
import { ORDER_KIND_LABEL } from "@/lib/crm/constants";
import { fmtMoney, toCents } from "@/lib/money";
import { PageHeader } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { scopeQuery, seesMoney } from "@/lib/auth/can";
import { ContactLink, mapHref } from "@/components/ui/contact-link";
import { PrintButton, PrintChrome } from "@/components/orders/print-button";
import { t, intlLocale } from "@/i18n";

export const dynamic = "force-dynamic";

/** Печатный «лист на день» для выезда: замеры, заборы, доставки с адресом, телефоном и остатком. A4, без панели при печати. */
export default async function DaySheet({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const { date } = await searchParams;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) notFound();
  const day = date ?? ymd(new Date());
  const from = fromZonedTime(`${day}T00:00:00`, TZ);
  if (Number.isNaN(from.getTime())) notFound();
  const to = fromZonedTime(`${ymd(new Date(from.getTime() + 30 * 3600_000))}T00:00:00`, TZ);
  const session = await getSession();
  if (!session) notFound();
  const money = seesMoney(session);
  const o = schema.orders;
  const rows = await db().select({ o, name: schema.contacts.name, phone: schema.contacts.phone }).from(o).leftJoin(schema.contacts, eq(schema.contacts.id, o.contactId))
    .where(and(sql`${o.stage} <> 'cancelled'`, or(and(gte(o.measureAt, from), lt(o.measureAt, to)), and(gte(o.pickupAt, from), lt(o.pickupAt, to)), and(gte(o.deliveryAt, from), lt(o.deliveryAt, to))), scopeQuery(session, "order")));
  const stops = rows.flatMap(({ o: x, name, phone }) => ([[x.measureAt, t("common.common.zamer")], [x.pickupAt, t("orders.common.zaborShtor")], [x.deliveryAt, t("orders.common.dostavkaIMontazh")]] as const)
    .filter(([at]) => at && at >= from && at < to).map(([at, label]) => ({ at: at!, label, x, name: name ?? t("orders.common.klientUdalen"), phone })))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const shift = (n: number) => ymd(new Date(from.getTime() + n * 86_400_000 + 12 * 3600_000));
  const pretty = new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(from);
  return (
    <div className="page-form print:max-w-none">
      <PrintChrome />
      <div className="print:hidden">
        <PageHeader back={{ href: "/orders", label: t("common.common.zakazy") }} title={t("common.common.listNaDen")} sub={pretty}
          actions={<><Link href={`?date=${shift(-1)}`} className="btn-ghost">{t("orders.day.vchera")}</Link><Link href={`?date=${shift(1)}`} className="btn-ghost">{t("orders.day.zavtra")}</Link><PrintButton /></>} />
      </div>
      <h1 className="mb-3 hidden text-xl font-bold print:block">{t("orders.day.homestoryListNaDen", { pretty })}</h1>
      {stops.length === 0 ? <p className="card px-5 py-8 text-center text-sm text-muted print:border-0">{t("orders.day.naEtotDenZamerov")}</p> : (
        <ol className="space-y-3">
          {stops.map((s, i) => {
            const debt = toCents(s.x.total) - toCents(s.x.paid);
            return (
              <li key={i} className="card break-inside-avoid p-4 print:rounded-none print:border-x-0 print:border-t-0 print:py-3">
                <div className="flex flex-wrap items-baseline gap-x-3"><span className="num text-lg font-bold">{hm(s.at)}</span><span className="font-semibold">{s.label}</span><span className="text-sm text-muted">№{s.x.number}, {ORDER_KIND_LABEL[s.x.kind]}</span></div>
                <div className="mt-1 text-sm"><span className="font-semibold">{s.name}</span>{s.phone && <span className="num"> · {s.phone}</span>}</div>
                <div className="text-sm">{s.x.address || t("orders.day.adresNeUkazan")}</div>
                {s.x.note && <div className="mt-1 text-sm text-muted">{t("orders.day.zametka", { note: s.x.note })}</div>}
                {money && debt > 0 && <div className="mt-1 text-sm font-semibold text-warn-text">{t("orders.day.kOplate", { debt: fmtMoney(debt, { decimals: "always" }) })}</div>}
                <div className="mt-1 flex flex-wrap gap-x-4 print:hidden">{mapHref(s.x.address) && <ContactLink kind="map" value={s.x.address} label={t("orders.day.naKarte")} />}<ContactLink kind="tel" value={s.phone} /></div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
