import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope } from "@/lib/scope";
import { PageHeader } from "@/components/ui";
import { polarConfig } from "@/lib/crm/bookings";
import { usablePasses } from "@/lib/crm/passes";
import { rigaLocalToIso } from "@/components/ui/datetime";
import { BookingForm } from "@/components/bookings/booking-form";
import { t } from "@/i18n";
import { getSession } from "@/lib/auth";
import { SwitchToPolar } from "./switch-to-polar";

export const dynamic = "force-dynamic";

export default async function NewBooking({ searchParams }: { searchParams: Promise<{ d?: string; time?: string; contact?: string; resource?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  if (scope === "homestory") {
    const session = await getSession();
    return (
      <div className="mx-auto max-w-xl py-16 text-center"><h1 className="h1">{t("bookings.common.zapisiEstTolkoV")}</h1><p className="sub mt-2">{t("bookings.common.pereklyuchiteNapravlenieNaPolar")}</p>
        {session?.businesses.includes("polar") && <SwitchToPolar />}
      </div>
    );
  }
  const cfg = await polarConfig();
  let contact = null;
  if (sp.contact && /^[0-9a-f-]{36}$/i.test(sp.contact)) {
    const [c] = await db().select({ id: schema.contacts.id, name: schema.contacts.name, phone: schema.contacts.phone, igUsername: schema.contacts.igUsername, visits: schema.contacts.visits }).from(schema.contacts).where(eq(schema.contacts.id, sp.contact));
    if (c) contact = { ...c, passes: (await usablePasses(c.id)).map((p) => ({ id: p.id, title: p.title, remaining: p.remaining, validUntil: p.validUntil, status: p.status })) };
  }
  const startsAt = sp.d && /^\d{4}-\d{2}-\d{2}$/.test(sp.d) ? rigaLocalToIso(`${sp.d}T${sp.time && /^\d{2}:\d{2}$/.test(sp.time) ? sp.time : "12:00"}`) : null;
  return (
    <div className="page-form">
      <PageHeader title={t("bookings.new.novayaZapis")} back={{ href: "/bookings", label: t("common.common.zapisi") }} />
      <div className="card p-4 sm:p-5">
        <BookingForm aboveNav services={cfg.services} resources={cfg.resources} hoursConfirmed={cfg.hoursConfirmed} initial={{ contact, startsAt, resourceKey: sp.resource ?? null }} />
      </div>
    </div>
  );
}
